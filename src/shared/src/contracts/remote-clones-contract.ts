import { DaemonAutostartStatusSchema } from "../community/daemon-autostart";
import { MEETING_BOT_STATES } from "../community/meeting";
import { PhoneLookupRequestSchema } from "../community/call-phone";
import { z } from "zod";

export const REMOTE_CLONES_CAPABILITY = "remote-clones-v1";
export const PHONE_CONTROL_CAPABILITY = "phone-control-v1";
export const TERMINAL_PREVIEW_CAPABILITY = "terminal-preview-v1";
export const MEETING_CAPABILITY = "meetings-v1";
export const LOOKUP_CAPABILITY = "lookup-v1";
export const LOCAL_CLONES_MAX_TEXT_BYTES = 256 * 1024;
export const REMOTE_TUNNEL_MAX_BYTES = 768 * 1024;
export const REMOTE_TUNNEL_INTERNAL_MAX_BYTES = REMOTE_TUNNEL_MAX_BYTES + 4 * 1024;
export const REMOTE_TUNNEL_TIMEOUT_MS = 30_000;
export const PHONE_TOOL_TUNNEL_TIMEOUT_MS = 105_000;
export const LOOKUP_TIMEOUT_MS = 100_000;
export const E2EE_PUBKEY_RE = /^[A-Za-z0-9_-]{43}$/;
export const E2EE_IV_RE = /^[A-Za-z0-9_-]{16}$/;
export const E2EE_TAG_RE = /^[A-Za-z0-9_-]{22}$/;
export const E2EE_CT_RE = /^[A-Za-z0-9_-]+$/;
export const REMOTE_REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const HOST_FINGERPRINT_RE = /^[0-9a-f]{64}$/;
export const REMOTE_CLONE_ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_REMOTE_CLONE_ATTACHMENTS = 10;
export const SAME_HOST_FORBIDDEN_CODE = "SAME_HOST_FORBIDDEN";
export const SAME_HOST_FORBIDDEN_ERROR =
  "cannot run remote clones on another daemon on the same physical machine";
export const SAME_HOST_FORBIDDEN_HINT =
  "This machine is on the same physical computer as you — it's the same as your local clones. Use your local group chat (/.local/clones without --machine) instead.";

export function sameHostForbiddenBody(): { error: string; code: string; hint: string } {
  return {
    error: SAME_HOST_FORBIDDEN_ERROR,
    code: SAME_HOST_FORBIDDEN_CODE,
    hint: SAME_HOST_FORBIDDEN_HINT,
  };
}

export function parseMachineMetadataObject(metadata: string | null | undefined): Record<string, unknown> {
  if (!metadata) return {};
  try {
    const parsed = JSON.parse(metadata) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function mergeMachineMetadata(
  existing: string | null | undefined,
  patch: string | null | undefined,
): string | null {
  if (patch === undefined) return existing ?? null;
  if (patch === null) return null;
  const base = parseMachineMetadataObject(existing);
  const delta = parseMachineMetadataObject(patch);
  if (Object.keys(delta).length === 0) return existing ?? patch;
  return JSON.stringify({ ...base, ...delta });
}

export function extractMachineE2eePubKey(metadata: string | null | undefined): string | undefined {
  const raw = parseMachineMetadataObject(metadata).e2eePubKey;
  return typeof raw === "string" && E2EE_PUBKEY_RE.test(raw) ? raw : undefined;
}

export function extractMachineHostFingerprint(
  metadata: string | null | undefined,
  deviceFingerprint?: string | null,
): string | undefined {
  const raw = parseMachineMetadataObject(metadata).hostFingerprint;
  if (typeof raw === "string" && HOST_FINGERPRINT_RE.test(raw)) return raw;
  if (typeof deviceFingerprint === "string" && HOST_FINGERPRINT_RE.test(deviceFingerprint)) {
    return deviceFingerprint;
  }
  return undefined;
}

export function isSamePhysicalHost(
  a: { metadata?: string | null; deviceFingerprint?: string | null; hostFingerprint?: string | null } | null | undefined,
  b: { metadata?: string | null; deviceFingerprint?: string | null; hostFingerprint?: string | null } | null | undefined,
): boolean {
  const fpA =
    (typeof a?.hostFingerprint === "string" && HOST_FINGERPRINT_RE.test(a.hostFingerprint)
      ? a.hostFingerprint
      : undefined)
    ?? extractMachineHostFingerprint(a?.metadata, a?.deviceFingerprint);
  const fpB =
    (typeof b?.hostFingerprint === "string" && HOST_FINGERPRINT_RE.test(b.hostFingerprint)
      ? b.hostFingerprint
      : undefined)
    ?? extractMachineHostFingerprint(b?.metadata, b?.deviceFingerprint);
  return Boolean(fpA && fpB && fpA === fpB);
}

export const E2eeEnvelopeSchema = z.object({
  epk: z.string().regex(E2EE_PUBKEY_RE),
  iv: z.string().regex(E2EE_IV_RE),
  tag: z.string().regex(E2EE_TAG_RE),
  ct: z.string().max(REMOTE_TUNNEL_MAX_BYTES).regex(E2EE_CT_RE),
});
export type E2eeEnvelope = z.infer<typeof E2eeEnvelopeSchema>;

export const RemoteLocalClonesMainBotSchema = z.object({
  botId: z.string().min(1).max(128),
  handle: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  ownerHandle: z.string().min(1).max(128).optional(),
  authorizedAt: z.number().int().nonnegative(),
});
export type RemoteLocalClonesMainBot = z.infer<typeof RemoteLocalClonesMainBotSchema>;

export const RemoteLocalCloneWireAttachmentSchema = z.object({
  id: z.string().regex(REMOTE_CLONE_ATTACHMENT_ID_RE),
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(128).nullable(),
  size: z.number().int().nonnegative().nullable(),
});

export const RemoteLocalCloneWireMessageSchema = z.object({
  seq: z.string().regex(/^#[1-9]\d*$/),
  channel: z.string().min(1).max(128),
  sender: z.string().min(2).max(160),
  content: z.object({
    text: z
      .string()
      .max(LOCAL_CLONES_MAX_TEXT_BYTES)
      .refine(
        (value) => new TextEncoder().encode(value).byteLength <= LOCAL_CLONES_MAX_TEXT_BYTES,
        "message text exceeds 256 KiB UTF-8 limit",
      ),
    attachments: z.array(RemoteLocalCloneWireAttachmentSchema).max(MAX_REMOTE_CLONE_ATTACHMENTS).optional(),
    replyTo: z.object({
      seq: z.string().regex(/^#[1-9]\d*$/),
      sender: z.string().min(2).max(160),
    }).optional(),
  }),
  time: z.string().min(1).max(64),
});
export type RemoteLocalCloneWireMessage = z.infer<typeof RemoteLocalCloneWireMessageSchema>;

export const MachineTunnelReqFrameSchema = z.object({
  type: z.literal("machine:tunnel_req"),
  requestId: z.string().regex(REMOTE_REQUEST_ID_RE),
  kind: z.enum(["rpc", "wake"]),
  agentId: z.string().min(1).max(128),
  sourceMachineId: z.string().min(1).max(128),
  sourcePubKey: z.string().regex(E2EE_PUBKEY_RE),
  envelope: E2eeEnvelopeSchema,
  mainBot: RemoteLocalClonesMainBotSchema.optional(),
});
export type MachineTunnelReqFrame = z.infer<typeof MachineTunnelReqFrameSchema>;

export const PhonePreviewRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  /** Taking over pauses bots and moves the app to the phone's main screen. */
  action: z.enum(["status", "frame", "takeover", "give_back"]),
});
export type PhonePreviewAction = z.infer<typeof PhonePreviewRequestSchema>["action"];

export const PhonePreviewCommandSchema = PhonePreviewRequestSchema.extend({
  type: z.literal("machine:phone_preview"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
});
export type PhonePreviewCommand = z.infer<typeof PhonePreviewCommandSchema>;

export const PhoneScreenStepSchema = z.object({
  text: z.string().max(200),
  state: z.enum(["running", "asking", "done", "failed"]),
});
export type PhoneScreenStep = z.infer<typeof PhoneScreenStepSchema>;

/** Why the phone shows no picture, although it is shared. */
export const PhonePreviewNoticeSchema = z.enum(["manual", "moving", "owner_required", "idle", "starting", "locked", "lost", "waiting"]);
export type PhonePreviewNotice = z.infer<typeof PhonePreviewNoticeSchema>;

export const PhonePreviewResponseSchema = z.strictObject({
  available: z.boolean(),
  jpeg: z.base64().max(699052).startsWith("/9j/").optional(),
  notice: PhonePreviewNoticeSchema.optional(),
  /** What the owner can do with the screen now. */
  handoff: z.enum(["takeover", "give_back"]).optional(),
  steps: z.array(PhoneScreenStepSchema).max(20).optional(),
});
export type PhonePreviewResponse = z.infer<typeof PhonePreviewResponseSchema>;

export const TerminalPreviewRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  /** The chat whose terminal to show. */
  channelId: z.string().min(1).max(128),
});

export const TerminalPreviewCommandSchema = z.object({
  type: z.literal("machine:terminal_preview"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  botUserId: z.string().min(1).max(128),
  /** The chat as the bot knows it, for example `/server/channel`. */
  channel: z.string().min(1).max(512),
});
export type TerminalPreviewCommand = z.infer<typeof TerminalPreviewCommandSchema>;

export const TERMINAL_PREVIEW_MAX_CHARS = 200_000;

export const TerminalPreviewResponseSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("live"), screen: z.string().max(TERMINAL_PREVIEW_MAX_CHARS) }),
  /** idle: no session for this chat now. unreachable: SSH failed. not_configured: no SSH entry for this bot. */
  z.object({ state: z.enum(["idle", "unreachable", "not_configured"]) }),
]);
export type TerminalPreviewResponse = z.infer<typeof TerminalPreviewResponseSchema>;

export const TERMINAL_INPUT_MAX_CHARS = 8_000;

export const TerminalInputKeySchema = z.enum([
  "Enter",
  "Escape",
  "C-c",
  "C-d",
  "C-l",
  "Tab",
  "BTab",
  "Up",
  "Down",
  "Left",
  "Right",
  "BSpace",
  "Space",
]);
export type TerminalInputKey = z.infer<typeof TerminalInputKeySchema>;

export const TerminalInputRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  channelId: z.string().min(1).max(128),
  text: z.string().min(1).max(TERMINAL_INPUT_MAX_CHARS).optional(),
  key: TerminalInputKeySchema.optional(),
  submit: z.boolean().optional(),
}).refine((v) => v.text !== undefined || v.key !== undefined, "text or key is required");

export const TerminalInputCommandSchema = z.object({
  type: z.literal("machine:terminal_input"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  botUserId: z.string().min(1).max(128),
  channel: z.string().min(1).max(512),
  text: z.string().min(1).max(TERMINAL_INPUT_MAX_CHARS).optional(),
  key: TerminalInputKeySchema.optional(),
  submit: z.boolean().optional(),
}).refine((v) => v.text !== undefined || v.key !== undefined, "text or key is required");
export type TerminalInputCommand = z.infer<typeof TerminalInputCommandSchema>;

export const TerminalInputResponseSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok"), screen: z.string().max(TERMINAL_PREVIEW_MAX_CHARS).optional() }),
  z.object({ state: z.enum(["idle", "unreachable", "not_configured"]) }),
]);
export type TerminalInputResponse = z.infer<typeof TerminalInputResponseSchema>;

export const TERMINAL_FILE_INLINE_MAX_BYTES = 512 * 1024;
export const TERMINAL_FILE_CHUNK_MAX_BYTES = 512 * 1024;
export const TERMINAL_FILE_LIST_MAX_ENTRIES = 200;

export const TerminalFilesRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  channelId: z.string().min(1).max(128),
  action: z.enum(["list", "read", "stat", "read_chunk"]),
  path: z.string().max(1024).optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().positive().max(TERMINAL_FILE_CHUNK_MAX_BYTES).optional(),
});

export const TerminalFilesCommandSchema = z.object({
  type: z.literal("machine:terminal_files"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  botUserId: z.string().min(1).max(128),
  channel: z.string().min(1).max(512),
  action: z.enum(["list", "read", "stat", "read_chunk"]),
  path: z.string().max(1024).optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().positive().max(TERMINAL_FILE_CHUNK_MAX_BYTES).optional(),
});
export type TerminalFilesCommand = z.infer<typeof TerminalFilesCommandSchema>;

export const TerminalFileEntrySchema = z.object({
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(1024),
  kind: z.enum(["file", "dir"]),
  size: z.number().int().nonnegative(),
  mtimeMs: z.number().int().nonnegative(),
});
export type TerminalFileEntry = z.infer<typeof TerminalFileEntrySchema>;

export const TerminalFilesResponseSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("list"),
    rootPath: z.string().min(1).max(1024),
    currentPath: z.string().min(1).max(1024),
    entries: z.array(TerminalFileEntrySchema).max(TERMINAL_FILE_LIST_MAX_ENTRIES),
  }),
  z.object({
    state: z.literal("stat"),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(128),
    size: z.number().int().nonnegative(),
    mtimeMs: z.number().int().nonnegative(),
    etag: z.string().min(1).max(128),
  }),
  z.object({
    state: z.literal("chunk"),
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
    totalSize: z.number().int().nonnegative(),
    mtimeMs: z.number().int().nonnegative(),
    dataBase64: z.string().max(Math.ceil((TERMINAL_FILE_CHUNK_MAX_BYTES * 4) / 3) + 16),
  }),
  z.object({
    state: z.literal("file"),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(128),
    size: z.number().int().nonnegative(),
    dataBase64: z.string().max(Math.ceil((TERMINAL_FILE_INLINE_MAX_BYTES * 4) / 3) + 16),
  }),
  z.object({
    state: z.literal("device_file"),
    fileId: z.string().min(1).max(128),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(128),
    size: z.number().int().nonnegative(),
  }),
  z.object({
    state: z.enum(["not_found", "outside_workspace", "too_large", "unreachable", "not_configured"]),
  }),
]);
export type TerminalFilesResponse = z.infer<typeof TerminalFilesResponseSchema>;

/** Something happened in a meeting that this bot takes part in. The daemon asks the server what it is. */
export const MeetingCommandSchema = z.object({
  type: z.literal("machine:meeting"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  botUserId: z.string().min(1).max(128),
  meetingId: z.string().min(1).max(128),
  projectPath: z.string().max(1_000),
});
export type MeetingCommand = z.infer<typeof MeetingCommandSchema>;

/** A bot looks something up for a phone call of its owner. It can look at everything and change nothing. */
export const LookupCommandSchema = PhoneLookupRequestSchema.extend({
  type: z.literal("machine:lookup"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  /** The end of the owner's chat with this bot. */
  chat: z.array(z.string().max(1_000)).max(50),
});
export type LookupCommand = z.infer<typeof LookupCommandSchema>;

const LookupResultSchema = z.object({ state: z.enum(["done", "failed", "unsupported"]), text: z.string().max(4_000) });
export type LookupResult = z.infer<typeof LookupResultSchema>;

export const PhoneToolRequestSchema = z.object({
  callId: z.string().min(1).max(128).optional(),
  tool: z.string().min(1).max(64),
  arguments: z.record(z.string(), z.unknown()).optional(),
  unattended: z.boolean().optional(),
});
export type PhoneToolRequest = z.infer<typeof PhoneToolRequestSchema>;

export const PhoneToolCommandSchema = z.object({
  type: z.literal("machine:phone_tool"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  botUserId: z.string().min(1).max(128),
  callId: z.string().min(1).max(128),
  tool: z.string().min(1).max(64),
  arguments: z.record(z.string(), z.unknown()).optional(),
  unattended: z.boolean().optional(),
});
export type PhoneToolCommand = z.infer<typeof PhoneToolCommandSchema>;

export const PhoneToolResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()),
});
export type PhoneToolResponse = z.infer<typeof PhoneToolResponseSchema>;

export const MachineTunnelResFrameSchema = z.object({
  type: z.literal("machine:tunnel_res"),
  startup: DaemonAutostartStatusSchema.optional(),
  phonePreview: PhonePreviewResponseSchema.optional(),
  phoneTool: PhoneToolResponseSchema.optional(),
  terminalPreview: TerminalPreviewResponseSchema.optional(),
  terminalInput: TerminalInputResponseSchema.optional(),
  terminalFiles: TerminalFilesResponseSchema.optional(),
  meeting: z.object({ state: z.enum(MEETING_BOT_STATES) }).optional(),
  lookup: LookupResultSchema.optional(),
  requestId: z.string().regex(REMOTE_REQUEST_ID_RE),
  status: z.number().int().refine((s) => s === 200 || (s >= 400 && s <= 599), "invalid tunnel status"),
  envelope: E2eeEnvelopeSchema.optional(),
  targetPubKey: z.string().regex(E2EE_PUBKEY_RE).optional(),
  error: z.string().max(512).optional(),
  code: z.string().max(64).optional(),
  hint: z.string().max(512).optional(),
});
export type MachineTunnelResFrame = z.infer<typeof MachineTunnelResFrameSchema>;

export const LocalClonesTeardownRemoteCommandSchema = z.object({
  type: z.literal("local_clones:teardown_remote"),
  agentId: z.string().min(1).max(128),
  issuedAt: z.number().int().nonnegative().optional(),
});
export type LocalClonesTeardownRemoteCommand = z.infer<typeof LocalClonesTeardownRemoteCommandSchema>;

export const RemoteClonesHostCommandSchema = z.discriminatedUnion("type", [
  MachineTunnelReqFrameSchema,
  LocalClonesTeardownRemoteCommandSchema,
  PhoneToolCommandSchema,
  TerminalPreviewCommandSchema,
  TerminalInputCommandSchema,
  TerminalFilesCommandSchema,
  MeetingCommandSchema,
  LookupCommandSchema,
]);
export type RemoteClonesHostCommand = z.infer<typeof RemoteClonesHostCommandSchema>;
