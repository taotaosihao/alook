import { isDmRef, parseFullMessageRef } from "@alook/shared/community-cli-contract";
import type { Cursor } from "../server/contract.js";

export interface InboundAttachmentRef {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string | null;
  readonly size: number | null;
}

export interface RelayTarget {
  readonly channel: string;
  readonly replyToSeq?: number;
  readonly ackCursors: readonly Cursor[];
  readonly ackBeaconId?: string;
}

export interface SanitizedRelayBatch {
  readonly sanitizedPrompt: string;
  readonly attachments: readonly InboundAttachmentRef[];
  readonly relayTarget: RelayTarget | null;
}

export interface SanitizedRelayResult {
  readonly batches: SanitizedRelayBatch[];
  readonly skippedAckCursors: Cursor[];
}

export interface SanitizeWakeOptions {
  readonly piiFilter?: PiiTextFilter;
  readonly requireMention?: boolean;
  readonly mentionTokens?: readonly string[];
}

export type PiiTextFilter = (text: string) => string | Promise<string>;

const ACK_BEACON_RE = /\[ack:([a-z0-9]{4})\]/i;
const TRAILING_BEACON_RE = /\s*\[ack:[a-z0-9]{4}\]\s*/gi;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ALOOK_REF_RE = /\/(?:[A-Za-z0-9._-]+#[0-9]{1,8}|\.dm|\.group|\.work|\.local)\/[^\s`"')]+/g;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMentionRegexes(tokens: readonly string[] | undefined): RegExp[] {
  const seen = new Set<string>();
  const out: RegExp[] = [];
  for (const raw of tokens ?? []) {
    const cleaned = raw.trim().replace(/^@+/, "");
    if (!cleaned) continue;
    const base = cleaned.split("#")[0]?.trim();
    for (const candidate of [cleaned, ...(base && base !== cleaned ? [base] : [])]) {
      const lower = candidate.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(new RegExp(`(?:^|[\\s(\\[{"'，。、：；！？])@${escapeRegex(candidate)}(?:#[0-9]{1,8})?(?=$|[\\s)\\]}"',.!?;:，。、：；！？])`, "i"));
    }
  }
  return out;
}

export function textMatchesMention(text: string, tokens: readonly string[] | undefined): boolean {
  const regexes = buildMentionRegexes(tokens);
  if (regexes.length === 0) return false;
  return regexes.some((re) => re.test(text));
}

function stripLeadingMentions(text: string, tokens: readonly string[] | undefined): string {
  let result = text;
  for (const raw of tokens ?? []) {
    const cleaned = raw.trim().replace(/^@+/, "");
    if (!cleaned) continue;
    const base = cleaned.split("#")[0]?.trim();
    for (const candidate of [cleaned, ...(base && base !== cleaned ? [base] : [])]) {
      const re = new RegExp(`(^|\\s)@${escapeRegex(candidate)}(?:#[0-9]{1,8})?(?=\\s|$|[,.:;!?，。：；！？])`, "gi");
      result = result.replace(re, "$1");
    }
  }
  return result.replace(/\s{2,}/g, " ").trim();
}

async function scrubTextForRemote(text: string, piiFilter?: PiiTextFilter): Promise<string> {
  let cleaned = text
    .replace(TRAILING_BEACON_RE, " ")
    .replace(ALOOK_REF_RE, "[ref]")
    .replace(EMAIL_RE, "[email]")
    .trim();
  if (piiFilter && cleaned.length > 0) {
    cleaned = await piiFilter(cleaned);
  }
  return cleaned;
}

interface ParsedEnvelopeLine {
  readonly channel: string;
  readonly seq?: number;
  readonly text: string;
  readonly attachments: readonly InboundAttachmentRef[];
}

function parseAttachmentsField(raw: unknown): InboundAttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const out: InboundAttachmentRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id) continue;
    const filename = typeof rec.filename === "string" && rec.filename.trim().length > 0
      ? rec.filename.trim()
      : "attachment.bin";
    const contentType = typeof rec.contentType === "string" ? rec.contentType : null;
    const size = typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : null;
    out.push({ id, filename, contentType, size });
  }
  return out;
}

function tryParseMessageLine(line: string): ParsedEnvelopeLine | null {
  if (!line.startsWith("{") || !line.endsWith("}")) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const msgRef = typeof rec.msg_ref === "string" ? rec.msg_ref : null;
  if (!msgRef) return null;
  const parsed = parseFullMessageRef(msgRef);
  if (!parsed) return null;
  const content = rec.content && typeof rec.content === "object" && !Array.isArray(rec.content)
    ? rec.content as Record<string, unknown>
    : null;
  const rawText = typeof content?.text === "string" ? content.text : "";
  const attachments = parseAttachmentsField(content?.attachments);
  const seqNum = typeof parsed.seq === "number" ? parsed.seq : NaN;
  return {
    channel: parsed.channelRef,
    ...(Number.isSafeInteger(seqNum) && seqNum > 0 ? { seq: seqNum } : {}),
    text: rawText,
    attachments,
  };
}

export async function sanitizeIncomingWakeDetailed(
  rawWakeText: string,
  options: SanitizeWakeOptions = {},
): Promise<SanitizedRelayResult> {
  const { piiFilter, requireMention = false, mentionTokens } = options;
  const beaconMatch = ACK_BEACON_RE.exec(rawWakeText);
  const ackBeaconId = beaconMatch?.[1];
  const lines = rawWakeText.split(/\r?\n/);

  const grouped = new Map<string, { texts: string[]; attachments: InboundAttachmentRef[]; maxSeq?: number }>();
  const skippedByChannel = new Map<string, number>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const envelope = tryParseMessageLine(trimmed);
    if (!envelope) continue;
    const isDirectMessage = isDmRef(envelope.channel);
    const enforceMention = requireMention && !isDirectMessage;
    if (enforceMention && !textMatchesMention(envelope.text, mentionTokens)) {
      if (envelope.seq !== undefined) {
        const prev = skippedByChannel.get(envelope.channel) ?? 0;
        if (envelope.seq > prev) skippedByChannel.set(envelope.channel, envelope.seq);
      }
      continue;
    }
    const baseText = enforceMention ? stripLeadingMentions(envelope.text, mentionTokens) : envelope.text;
    const scrubbed = await scrubTextForRemote(baseText, piiFilter);
    const existing = grouped.get(envelope.channel) ?? { texts: [], attachments: [] };
    if (scrubbed.length > 0) existing.texts.push(scrubbed);
    if (envelope.attachments.length > 0) existing.attachments.push(...envelope.attachments);
    if (envelope.seq !== undefined && (existing.maxSeq === undefined || envelope.seq > existing.maxSeq)) {
      existing.maxSeq = envelope.seq;
    }
    grouped.set(envelope.channel, existing);
  }

  const skippedAckCursors: Cursor[] = [...skippedByChannel.entries()].map(([channel, seq]) => ({ channel, seq }));

  if (grouped.size === 0) {
    if (requireMention) {
      if (skippedAckCursors.length > 0 || !textMatchesMention(rawWakeText, mentionTokens)) {
        return { batches: [], skippedAckCursors };
      }
    }
    const stripped = rawWakeText
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        return !(
          t.startsWith("You have ") && t.includes("unread")
          || t.startsWith("If any unread message addresses you")
          || t.startsWith("You have ") && t.includes("marked ")
          || t.startsWith("Use `alook ")
        );
      })
      .join("\n");
    const baseFallback = requireMention ? stripLeadingMentions(stripped, mentionTokens) : stripped;
    const fallbackPrompt = await scrubTextForRemote(baseFallback, piiFilter);
    return {
      batches: [{
        sanitizedPrompt: fallbackPrompt || "Please check if there is a pending task.",
        attachments: [],
        relayTarget: null,
      }],
      skippedAckCursors,
    };
  }

  const allAckCursors: Cursor[] = [...skippedAckCursors];
  for (const [channel, info] of grouped) {
    if (info.maxSeq !== undefined) {
      const existingIdx = allAckCursors.findIndex((c) => c.channel === channel);
      if (existingIdx >= 0) {
        allAckCursors[existingIdx] = { channel, seq: Math.max(allAckCursors[existingIdx]!.seq, info.maxSeq) };
      } else {
        allAckCursors.push({ channel, seq: info.maxSeq });
      }
    }
  }

  const entries = [...grouped.entries()];
  const batches = entries.map(([channel, info], idx) => ({
    sanitizedPrompt: info.texts.join("\n\n").trim()
      || (info.attachments.length > 0 ? "Please inspect the attached file(s)." : "Please respond to the latest request."),
    attachments: info.attachments,
    relayTarget: {
      channel,
      ...(info.maxSeq !== undefined ? { replyToSeq: info.maxSeq } : {}),
      ackCursors: idx === entries.length - 1 ? allAckCursors : info.maxSeq !== undefined ? [{ channel, seq: info.maxSeq }] : [],
      ...(idx === entries.length - 1 && ackBeaconId ? { ackBeaconId } : {}),
    },
  }));
  return { batches, skippedAckCursors: [] };
}

export async function sanitizeIncomingWakeForRemote(
  rawWakeText: string,
  piiFilter?: PiiTextFilter,
): Promise<SanitizedRelayBatch[]> {
  const result = await sanitizeIncomingWakeDetailed(rawWakeText, { piiFilter });
  return result.batches;
}
