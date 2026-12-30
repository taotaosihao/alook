import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  assertSafeRemotePath,
  createSshTransport,
  shellQuotePosix,
  type SshTransport,
} from "./index.js";

export const MAX_SSH_ATTACHMENT_BYTES = 16 * 1024 * 1024;
export const MAX_SSH_CHUNK_BYTES = 512 * 1024;
export const MAX_SSH_ATTACHMENTS_PER_TURN = 5;
const SSH_INBOX_DIR_NAME = ".inbox";

interface PulledRemoteFile {
  readonly filename: string;
  readonly contentType: string;
  readonly data: Buffer;
  readonly isText: boolean;
}

export interface WorkspaceFileEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "dir";
  readonly size: number;
  readonly mtimeMs: number;
}

export interface WorkspaceListResult {
  readonly rootPath: string;
  readonly currentPath: string;
  readonly entries: readonly WorkspaceFileEntry[];
}

export interface WorkspaceFileStat {
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly etag: string;
}

export interface WorkspaceFileChunk {
  readonly offset: number;
  readonly length: number;
  readonly totalSize: number;
  readonly mtimeMs: number;
  readonly data: Buffer;
}

export interface SshFileBridge {
  pushToInbox(filename: string, data: Buffer, idHint?: string): Promise<string>;
  pullFromWorkspace(requestedPath: string): Promise<PulledRemoteFile>;
  listWorkspace?(subPath?: string): Promise<WorkspaceListResult>;
  statWorkspaceFile?(requestedPath: string): Promise<WorkspaceFileStat>;
  readWorkspaceChunk?(requestedPath: string, offset: number, length: number): Promise<WorkspaceFileChunk>;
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
        `printf 'SIZE:%s\\n' "$SIZE"`,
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
      let expectedSize: number | null = null;
      let rawBody = res.stdout;
      const sizeHeader = /^SIZE:(\d+)\r?\n/.exec(rawBody);
      if (sizeHeader) {
        expectedSize = Number(sizeHeader[1]);
        rawBody = rawBody.slice(sizeHeader[0].length);
      }
      const b64 = rawBody.replace(/\s+/g, "");
      const data = Buffer.from(b64, "base64");
      if (expectedSize !== null && data.byteLength !== expectedSize) {
        throw new Error(`SSH attachment pull truncated: expected ${expectedSize} bytes, got ${data.byteLength}`);
      }
      if (data.byteLength > MAX_SSH_ATTACHMENT_BYTES) {
        throw new Error(`Attachment exceeds ${MAX_SSH_ATTACHMENT_BYTES} bytes: ${requestedPath}`);
      }
      const filename = path.posix.basename(resolved);
      const { contentType, isText } = inferMimeType(filename);
      return { filename, contentType, data, isText };
    },

    async listWorkspace(subPath?: string): Promise<WorkspaceListResult> {
      const normalizedRoot = path.posix.normalize(safeRoot).replace(/\/+$/, "") || "/";
      const trimmed = subPath?.trim() ?? "";
      const targetDir = !trimmed || trimmed === "." || trimmed === normalizedRoot
        ? normalizedRoot
        : resolveWorkspaceRelativePath(safeRoot, trimmed);
      if (!targetDir) {
        throw new Error(`Directory path outside remoteCwd: ${subPath ?? ""}`);
      }
      const py = [
        "import json, os, sys",
        "root = os.path.realpath(sys.argv[1])",
        "target = os.path.realpath(sys.argv[2])",
        "prefix = '/' if root == '/' else root + '/'",
        "if target != root and not target.startswith(prefix): sys.exit(42)",
        "if not os.path.isdir(target): sys.exit(41)",
        "items = []",
        "for e in os.scandir(target):",
        "  try:",
        "    rp = os.path.realpath(e.path)",
        "    if rp != root and not rp.startswith(prefix): continue",
        "    st = os.stat(rp)",
        "    is_dir = os.path.isdir(rp)",
        "    if not is_dir and not os.path.isfile(rp): continue",
        "    items.append({'name': e.name, 'path': e.path, 'kind': 'dir' if is_dir else 'file', 'size': 0 if is_dir else int(st.st_size), 'mtimeMs': int(st.st_mtime * 1000)})",
        "  except OSError:",
        "    continue",
        "items.sort(key=lambda x: (0 if x['kind'] == 'dir' else 1, -x['mtimeMs'], x['name'].lower()))",
        "print(json.dumps({'rootPath': root, 'currentPath': target, 'entries': items[:200]}, ensure_ascii=False))",
      ].join("\n");
      const cmd = `python3 -c ${shellQuotePosix(py)} ${shellQuotePosix(normalizedRoot)} ${shellQuotePosix(targetDir)}`;
      const res = await transport.exec(cmd, { timeoutMs: 20_000 });
      if (res.code === 42) {
        throw new Error(`Directory path escapes remoteCwd: ${subPath ?? ""}`);
      }
      if (res.code === 41) {
        throw new Error(`Directory not found: ${subPath ?? ""}`);
      }
      if (res.code !== 0) {
        throw new Error(`SSH directory list failed (${res.code}): ${res.stderr.trim() || "unknown error"}`);
      }
      return JSON.parse(res.stdout.trim()) as WorkspaceListResult;
    },

    async statWorkspaceFile(requestedPath: string): Promise<WorkspaceFileStat> {
      const resolved = resolveWorkspaceRelativePath(safeRoot, requestedPath);
      if (!resolved) {
        throw new Error(`File path outside remoteCwd: ${requestedPath}`);
      }
      const py = [
        "import json, os, sys",
        "root = os.path.realpath(sys.argv[1])",
        "target = os.path.realpath(sys.argv[2])",
        "prefix = '/' if root == '/' else root + '/'",
        "if not target.startswith(prefix): sys.exit(42)",
        "if not os.path.isfile(target): sys.exit(41)",
        "st = os.stat(target)",
        "print(json.dumps({'size': int(st.st_size), 'mtimeMs': int(st.st_mtime * 1000), 'ino': int(getattr(st, 'st_ino', 0))}))",
      ].join("\n");
      const cmd = `python3 -c ${shellQuotePosix(py)} ${shellQuotePosix(safeRoot)} ${shellQuotePosix(resolved)}`;
      const res = await transport.exec(cmd, { timeoutMs: 20_000 });
      if (res.code === 42) {
        throw new Error(`File path escapes remoteCwd: ${requestedPath}`);
      }
      if (res.code === 41) {
        throw new Error(`File not found: ${requestedPath}`);
      }
      if (res.code !== 0) {
        throw new Error(`SSH file stat failed (${res.code}): ${res.stderr.trim() || "file unavailable"}`);
      }
      const meta = JSON.parse(res.stdout.trim()) as { size: number; mtimeMs: number; ino?: number };
      const filename = path.posix.basename(resolved);
      const { contentType } = inferMimeType(filename);
      const etag = `${meta.ino ?? 0}-${meta.size}-${meta.mtimeMs}`;
      return { filename, contentType, size: meta.size, mtimeMs: meta.mtimeMs, etag };
    },

    async readWorkspaceChunk(requestedPath: string, offset: number, length: number): Promise<WorkspaceFileChunk> {
      const resolved = resolveWorkspaceRelativePath(safeRoot, requestedPath);
      if (!resolved) {
        throw new Error(`File path outside remoteCwd: ${requestedPath}`);
      }
      const safeOffset = Math.max(0, Math.floor(offset));
      const safeLength = Math.max(1, Math.min(MAX_SSH_CHUNK_BYTES, Math.floor(length)));
      const py = [
        "import base64, json, os, sys",
        "root = os.path.realpath(sys.argv[1])",
        "target = os.path.realpath(sys.argv[2])",
        "off = int(sys.argv[3])",
        "ln = int(sys.argv[4])",
        "prefix = '/' if root == '/' else root + '/'",
        "if not target.startswith(prefix): sys.exit(42)",
        "if not os.path.isfile(target): sys.exit(41)",
        "st = os.stat(target)",
        "with open(target, 'rb') as f:",
        "  f.seek(off)",
        "  chunk = f.read(ln)",
        "print(json.dumps({'totalSize': int(st.st_size), 'mtimeMs': int(st.st_mtime * 1000), 'length': len(chunk)}))",
        "sys.stdout.write(base64.b64encode(chunk).decode('ascii'))",
      ].join("\n");
      const cmd = `python3 -c ${shellQuotePosix(py)} ${shellQuotePosix(safeRoot)} ${shellQuotePosix(resolved)} ${safeOffset} ${safeLength}`;
      const res = await transport.exec(cmd, { timeoutMs: 30_000 });
      if (res.code === 42) {
        throw new Error(`File path escapes remoteCwd: ${requestedPath}`);
      }
      if (res.code === 41) {
        throw new Error(`File not found: ${requestedPath}`);
      }
      if (res.code !== 0) {
        throw new Error(`SSH file chunk read failed (${res.code}): ${res.stderr.trim() || "file unavailable"}`);
      }
      const nl = res.stdout.indexOf("\n");
      if (nl < 0) {
        throw new Error("SSH file chunk response malformed");
      }
      const meta = JSON.parse(res.stdout.slice(0, nl)) as { totalSize: number; mtimeMs: number; length: number };
      const b64 = res.stdout.slice(nl + 1).replace(/\s+/g, "");
      const data = Buffer.from(b64, "base64");
      if (data.byteLength !== meta.length) {
        throw new Error(`SSH file chunk truncated: expected ${meta.length} bytes, got ${data.byteLength}`);
      }
      return {
        offset: safeOffset,
        length: data.byteLength,
        totalSize: meta.totalSize,
        mtimeMs: meta.mtimeMs,
        data,
      };
    },
  };
}
