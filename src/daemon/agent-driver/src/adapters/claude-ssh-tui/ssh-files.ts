import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  assertSafeRemotePath,
  createSshTransport,
  shellQuotePosix,
  type SshTransport,
} from "./index.js";

export const MAX_SSH_ATTACHMENT_BYTES = 16 * 1024 * 1024;
export const MAX_SSH_ATTACHMENTS_PER_TURN = 5;
const SSH_INBOX_DIR_NAME = ".inbox";

interface PulledRemoteFile {
  readonly filename: string;
  readonly contentType: string;
  readonly data: Buffer;
  readonly isText: boolean;
}

export interface SshFileBridge {
  pushToInbox(filename: string, data: Buffer, idHint?: string): Promise<string>;
  pullFromWorkspace(requestedPath: string): Promise<PulledRemoteFile>;
}

const OUTBOUND_FILE_MARKER_RE = /\[(?:file|attach):([^\]\r\n]+)\]/gi;

const MIME_BY_EXT: Readonly<Record<string, { readonly contentType: string; readonly isText: boolean }>> = {
  ".png": { contentType: "image/png", isText: false },
  ".jpg": { contentType: "image/jpeg", isText: false },
  ".jpeg": { contentType: "image/jpeg", isText: false },
  ".gif": { contentType: "image/gif", isText: false },
  ".webp": { contentType: "image/webp", isText: false },
  ".svg": { contentType: "image/svg+xml", isText: true },
  ".pdf": { contentType: "application/pdf", isText: false },
  ".txt": { contentType: "text/plain; charset=utf-8", isText: true },
  ".md": { contentType: "text/markdown; charset=utf-8", isText: true },
  ".markdown": { contentType: "text/markdown; charset=utf-8", isText: true },
  ".json": { contentType: "application/json; charset=utf-8", isText: true },
  ".csv": { contentType: "text/csv; charset=utf-8", isText: true },
  ".tsv": { contentType: "text/tab-separated-values; charset=utf-8", isText: true },
  ".log": { contentType: "text/plain; charset=utf-8", isText: true },
  ".html": { contentType: "text/html; charset=utf-8", isText: true },
  ".htm": { contentType: "text/html; charset=utf-8", isText: true },
  ".xml": { contentType: "application/xml; charset=utf-8", isText: true },
  ".yaml": { contentType: "text/yaml; charset=utf-8", isText: true },
  ".yml": { contentType: "text/yaml; charset=utf-8", isText: true },
  ".zip": { contentType: "application/zip", isText: false },
  ".tar": { contentType: "application/x-tar", isText: false },
  ".gz": { contentType: "application/gzip", isText: false },
  ".tgz": { contentType: "application/gzip", isText: false },
  ".mp3": { contentType: "audio/mpeg", isText: false },
  ".wav": { contentType: "audio/wav", isText: false },
  ".mp4": { contentType: "video/mp4", isText: false },
  ".webm": { contentType: "video/webm", isText: false },
};

function inferMimeType(filename: string): { readonly contentType: string; readonly isText: boolean } {
  const ext = path.posix.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? { contentType: "application/octet-stream", isText: false };
}

export function sanitizeAttachmentFilename(filename: string, idHint?: string): string {
  const normalized = filename.replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  const stripped = base.replace(/^\.+/, "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/_+/g, "_");
  const safeBase = stripped.length > 0 ? stripped : "attachment.bin";
  const ext = path.posix.extname(safeBase).slice(0, 16);
  const stem = safeBase.slice(0, safeBase.length - ext.length).slice(0, 64) || "file";
  const cleanHint = (idHint ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8);
  const prefix = cleanHint.length >= 4 ? cleanHint : randomBytes(4).toString("hex");
  return `${prefix}-${stem}${ext}`;
}

export function resolveWorkspaceRelativePath(remoteCwd: string, requestedPath: string): string | null {
  const trimmed = requestedPath.trim().replace(/^["']|["']$/g, "").trim();
  if (!trimmed || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) return null;
  const safeRoot = assertSafeRemotePath(remoteCwd);
  const normalizedRoot = path.posix.normalize(safeRoot).replace(/\/+$/, "") || "/";
  const resolved = path.posix.resolve(normalizedRoot, trimmed);
  const requiredPrefix = normalizedRoot === "/" ? "/" : `${normalizedRoot}/`;
  if (resolved === normalizedRoot || !resolved.startsWith(requiredPrefix)) return null;
  return resolved;
}

export function extractOutboundFileMarkers(text: string): {
  readonly cleanedText: string;
  readonly paths: readonly string[];
} {
  const paths: string[] = [];
  const seen = new Set<string>();
  const cleanedLines = text.split("\n").map((line) => {
    let touched = false;
    const stripped = line.replace(OUTBOUND_FILE_MARKER_RE, (_match, rawPath: string) => {
      touched = true;
      const candidate = rawPath.trim().replace(/^["']|["']$/g, "").trim();
      if (candidate && !seen.has(candidate) && paths.length < MAX_SSH_ATTACHMENTS_PER_TURN) {
        seen.add(candidate);
        paths.push(candidate);
      }
      return "";
    });
    return touched ? stripped.replace(/[ \t]{2,}/g, " ").trim() : line;
  });
  const cleanedText = cleanedLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanedText, paths };
}

export function createSshFileBridge(config: {
  readonly sshTarget: string;
  readonly remoteCwd: string;
  readonly sshConfigPath?: string;
  readonly controlDir?: string;
  readonly transport?: SshTransport;
}): SshFileBridge {
  const safeRoot = assertSafeRemotePath(config.remoteCwd);
  const transport = config.transport ?? createSshTransport({
    sshTarget: config.sshTarget,
    sshConfigPath: config.sshConfigPath,
    controlDir: config.controlDir,
  });

  return {
    async pushToInbox(filename: string, data: Buffer, idHint?: string): Promise<string> {
      if (data.byteLength > MAX_SSH_ATTACHMENT_BYTES) {
        throw new Error(`Attachment exceeds ${MAX_SSH_ATTACHMENT_BYTES} bytes`);
      }
      const safeName = sanitizeAttachmentFilename(filename, idHint);
      const inboxDir = path.posix.join(safeRoot, SSH_INBOX_DIR_NAME);
      const remotePath = path.posix.join(inboxDir, safeName);
      const cmd = `mkdir -p -m 700 ${shellQuotePosix(inboxDir)} && umask 077 && base64 -d > ${shellQuotePosix(remotePath)}`;
      const res = await transport.exec(cmd, {
        stdin: data.toString("base64"),
        timeoutMs: 60_000,
      });
      if (res.code !== 0) {
        throw new Error(`SSH attachment push failed (${res.code}): ${res.stderr.trim() || "unknown error"}`);
      }
      return remotePath;
    },

    async pullFromWorkspace(requestedPath: string): Promise<PulledRemoteFile> {
      const resolved = resolveWorkspaceRelativePath(safeRoot, requestedPath);
      if (!resolved) {
        throw new Error(`Attachment path outside remoteCwd: ${requestedPath}`);
      }
      const script = [
        `ROOT=$(realpath -e -- ${shellQuotePosix(safeRoot)}) || exit 41`,
        `TARGET=$(realpath -e -- ${shellQuotePosix(resolved)}) || exit 41`,
        `case "$TARGET" in "$ROOT"/*) ;; *) exit 42 ;; esac`,
        `[ -f "$TARGET" ] || exit 41`,
        `SIZE=$(wc -c < "$TARGET" | tr -d '[:space:]')`,
        `[ "$SIZE" -le ${MAX_SSH_ATTACHMENT_BYTES} ] || exit 43`,
        `base64 "$TARGET"`,
      ].join("; ");
      const res = await transport.exec(script, { timeoutMs: 60_000 });
      if (res.code === 42) {
        throw new Error(`Attachment path escapes remoteCwd: ${requestedPath}`);
      }
      if (res.code === 43) {
        throw new Error(`Attachment exceeds ${MAX_SSH_ATTACHMENT_BYTES} bytes: ${requestedPath}`);
      }
      if (res.code !== 0) {
        throw new Error(`SSH attachment pull failed (${res.code}): ${res.stderr.trim() || "file unavailable"}`);
      }
      const b64 = res.stdout.replace(/\s+/g, "");
      const data = Buffer.from(b64, "base64");
      if (data.byteLength > MAX_SSH_ATTACHMENT_BYTES) {
        throw new Error(`Attachment exceeds ${MAX_SSH_ATTACHMENT_BYTES} bytes: ${requestedPath}`);
      }
      const filename = path.posix.basename(resolved);
      const { contentType, isText } = inferMimeType(filename);
      return { filename, contentType, data, isText };
    },
  };
}
