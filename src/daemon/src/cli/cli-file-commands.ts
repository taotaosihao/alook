import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, opendir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DEVICE_FILE_MAX_BYTES as MAX_FILE_BYTES, DEVICE_FILE_MAX_LABEL } from "@alook/shared/device-file";
import { createPageZip, type PageZipInputEntry } from "@alook/shared/page-zip";
import type { Command } from "commander";
import { z } from "zod";
import { CliError, printEnvelope } from "./cli-runtime.js";
import { silentCommand } from "./command-helpers.js";

const ZIP_ENTRY_HEADER_BYTES = 30 + 46;
const ZIP_DIRECTORY_END_BYTES = 22;
const ZIP_UINT16_MAX = 0xffff;
const REQUEST_TIMEOUT_MS = 120_000;
const TRANSFER_TIMEOUT_MS = 30 * 60_000;
const SEND_OUTCOME_HINT = "Check the target inbox before retrying.";
const AGENT_ENV = ["ALOOK_ID", "ALOOK_AGENT_ID", "ALOOK_WORK_THREAD_ID", "ALOOK_PROXY_CONFIG", "ALOOK_PROXY_URL", "ALOOK_PROXY_TOKEN_FILE"];

const Identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const FileSize = z.number().int().min(0).max(MAX_FILE_BYTES);
const FileName = z.string().refine((name) => {
  const trimmed = name.trim();
  return trimmed !== "" && trimmed !== "." && trimmed !== ".."
    && Buffer.byteLength(name) <= 255 && !/[\/\\\p{Cc}]/u.test(name);
});
const FileEntry = z.object({
  id: Identifier,
  name: FileName,
  size: FileSize,
  sha256: Hash,
  targetMachineId: Identifier,
  expiresAtMs: z.number().int().positive(),
  sourceMachineId: Identifier.nullish(),
  downloadedAtMs: z.number().int().positive().nullish(),
});
const Targets = z.object({ targets: z.array(z.object({ id: Identifier, name: z.string() })) });
const Inbox = z.object({ files: z.array(FileEntry) });
const SentFile = z.object({ file: FileEntry });

interface FileCommandOptions {
  machine?: string;
  baseDir?: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function deviceFileRequest(options: FileCommandOptions, agent: unknown) {
  if (agent !== undefined || AGENT_ENV.some((key) => Boolean(process.env[key]))) {
    throw new CliError("Run alook file from a local terminal outside a managed agent session.");
  }

  const { DEFAULT_BASE_DIR, readDaemonLaunchRecord, savedDaemonMachineIds } = await import("./daemon-state.js");
  const baseDir = options.baseDir || process.env.ALOOK_DATA_DIR || DEFAULT_BASE_DIR;
  const saved = options.machine === undefined ? savedDaemonMachineIds({ baseDir }) : [];
  const machine = options.machine ?? (saved.length === 1 ? saved[0] : undefined);
  if (!machine) throw new CliError("Choose a saved pairing with --machine <id> (see alook daemon list).");
  const { serverUrl, credential } = readDaemonLaunchRecord(baseDir, machine);
  const pairedServer = URL.parse(serverUrl);
  if (!pairedServer || !["http:", "https:"].includes(pairedServer.protocol)
    || pairedServer.username || pairedServer.password || pairedServer.search || pairedServer.hash) {
    throw new CliError("The saved pairing has an invalid server URL.");
  }

  return async (endpoint: string, upload?: { query: URLSearchParams; bytes: Uint8Array<ArrayBuffer> }) => {
    const url = new URL(pairedServer);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/device-files/${endpoint}`;
    if (upload) url.search = upload.query.toString();
    let response: Response;
    try {
      response = await fetch(url, {
        method: upload ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${credential}`,
          ...(upload ? { "content-type": "application/octet-stream" } : {}),
        },
        body: upload?.bytes,
        redirect: "error",
        signal: AbortSignal.timeout(upload || endpoint.endsWith("/download") ? TRANSFER_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new CliError("Could not complete the file request to the paired server.", upload ? SEND_OUTCOME_HINT : undefined);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new CliError(`File service returned HTTP ${response.status}.`, upload && response.status >= 500 ? SEND_OUTCOME_HINT : undefined);
    }
    return response;
  };
}

async function readSourceFile(path: string, maxBytes: number) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new CliError("Transfer sources must be regular files or directories.");
    if (info.size > maxBytes) throw new CliError(`Transfer source exceeds ${DEVICE_FILE_MAX_LABEL}.`);
    const chunks: Buffer[] = [];
    for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length > maxBytes) throw new CliError(`Transfer source exceeds ${DEVICE_FILE_MAX_LABEL}.`);
    return bytes;
  } finally {
    await file.close();
  }
}

async function archiveDirectory(root: string, rootName: string) {
  const entries: PageZipInputEntry[] = [];
  let expandedBytes = 0;
  let headerBytes = ZIP_DIRECTORY_END_BYTES;

  function addEntry(path: string, data: Uint8Array) {
    const nameBytes = Buffer.byteLength(path);
    headerBytes += ZIP_ENTRY_HEADER_BYTES + 2 * nameBytes;
    if (nameBytes > ZIP_UINT16_MAX || entries.length >= ZIP_UINT16_MAX || headerBytes > MAX_FILE_BYTES) {
      throw new CliError("Directory exceeds ZIP limits.");
    }
    entries.push({ path, data });
  }

  async function walk(directory: string, prefix: string) {
    addEntry(`${prefix}/`, new Uint8Array());
    const children = await opendir(directory);
    for await (const child of children) {
      const local = join(directory, child.name);
      const path = `${prefix}/${child.name}`;
      if (!FileName.safeParse(child.name).success || child.name.includes(":")) throw new CliError("Directory contains an invalid ZIP entry name.");
      if (child.isDirectory()) {
        await walk(local, path);
      } else if (child.isFile()) {
        const bytes = await readSourceFile(local, MAX_FILE_BYTES - expandedBytes);
        expandedBytes += bytes.length;
        addEntry(path, bytes);
      } else {
        throw new CliError("Directory contains a symbolic link or non-regular entry.");
      }
    }
  }

  await walk(root, rootName);
  const bytes = createPageZip(entries, "");
  if (bytes.byteLength > MAX_FILE_BYTES) throw new CliError(`ZIP archive exceeds ${DEVICE_FILE_MAX_LABEL}.`);
  return Buffer.from(bytes);
}

async function prepareSource(source: string) {
  const path = resolve(source);
  const info = await lstat(path);
  const rootName = basename(path);
  const directory = info.isDirectory();
  if (!directory && !info.isFile()) throw new CliError("Transfer sources must be regular files or directories.");
  const name = directory ? `${rootName}.zip` : rootName;
  if (!FileName.safeParse(name).success || (directory && (!rootName || rootName.includes(":")))) {
    throw new CliError("Invalid transfer filename.");
  }
  return { name, bytes: directory ? await archiveDirectory(path, rootName) : await readSourceFile(path, MAX_FILE_BYTES) };
}

function downloadMetadata(response: Response) {
  const sizeHeader = response.headers.get("x-device-file-size");
  const hash = Hash.safeParse(response.headers.get("x-content-sha256"));
  const size = FileSize.safeParse(sizeHeader && /^\d+$/.test(sizeHeader) ? Number(sizeHeader) : null);
  const encodedName = response.headers.get("content-disposition")?.match(/;\s*filename\*=UTF-8''([^;]+)$/i)?.[1];
  const name = FileName.safeParse(encodedName && decodeURIComponent(encodedName));
  if (!size.success || !hash.success || !name.success) return undefined;
  return { name: name.data, size: size.data, sha256: hash.data };
}

async function readDownload(response: Response, size: number) {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > size) throw new CliError("Downloaded file size does not match the inbox record.");
      chunks.push(value);
    }
  } finally {
    await reader?.cancel().catch(() => undefined);
  }
  if (total !== size) throw new CliError("Downloaded file size does not match the inbox record.");
  return Buffer.concat(chunks, total);
}

async function saveDownload(name: string, out: string | undefined, bytes: Uint8Array) {
  if (out === undefined && process.platform === "win32"
    && (/[<>:"|?*]|[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\.|$)/i.test(name))) {
    throw new CliError("Use --out <path> with a valid Windows filename.");
  }
  const path = resolve(out ?? name);
  const temporary = await mkdtemp(join(dirname(path), ".alook-file-"));
  try {
    const staged = join(temporary, "download");
    await writeFile(staged, bytes, { mode: 0o600, flag: "wx" });
    await link(staged, path);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return path;
}

async function readFileServiceJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await response.json().catch(() => null));
  if (!result.success) throw new CliError("The file service returned an invalid result.");
  return result.data;
}

export function registerFileCommands(program: Command): void {
  const file = silentCommand(program, "file", "transfer files between your paired devices from a local terminal")
    .option("--machine <id>", "saved machine id (optional with one pairing)")
    .option("--base-dir <path>", "daemon data directory (or ALOOK_DATA_DIR env)");
  const openClient = () => deviceFileRequest(file.opts<FileCommandOptions>(), program.opts().agent);

  silentCommand(file, "targets", "list your device file targets").action(async () => {
    const request = await openClient();
    const response = await request("targets");
    printEnvelope({ success: await readFileServiceJson(response, Targets) });
  });

  silentCommand(file, "inbox", "list recent files sent to this pairing").action(async () => {
    const request = await openClient();
    const response = await request("inbox");
    printEnvelope({ success: await readFileServiceJson(response, Inbox) });
  });

  silentCommand(file, "sent", "list files sent from this pairing and whether they were downloaded").action(async () => {
    const request = await openClient();
    printEnvelope({ success: await readFileServiceJson(await request("sent"), Inbox) });
  });

  silentCommand(file, "send <path>", `send a file or ZIP a directory (up to ${DEVICE_FILE_MAX_LABEL})`)
    .requiredOption("--target <id>", "target id from alook file targets")
    .action(async (path: string, { target }: { target: string }) => {
      const send = await openClient();
      if (!Identifier.safeParse(target).success) throw new CliError("Choose a target id from alook file targets.");
      const { name, bytes } = await prepareSource(path);
      const hash = sha256(bytes);
      const response = await send("send", { query: new URLSearchParams({ target, name, sha256: hash }), bytes });
      const result = SentFile.safeParse(await response.json().catch(() => null));
      if (!result.success || result.data.file.targetMachineId !== target || result.data.file.name !== name
        || result.data.file.size !== bytes.length || result.data.file.sha256 !== hash) {
        throw new CliError("The file service returned an invalid transfer receipt.", SEND_OUTCOME_HINT);
      }
      printEnvelope({ success: result.data });
    });

  silentCommand(file, "download <id>", "verify and save an inbox file")
    .option("--out <path>", "new destination file (defaults to the inbox filename)")
    .action(async (id: string, { out }: { out?: string }) => {
      if (!Identifier.safeParse(id).success) throw new CliError("Use a file id from alook file inbox.");
      const request = await openClient();
      const response = await request(`${id}/download`);
      let metadata: ReturnType<typeof downloadMetadata>;
      try {
        metadata = downloadMetadata(response);
      } catch {
        metadata = undefined;
      }
      if (!metadata) {
        await response.body?.cancel().catch(() => undefined);
        throw new CliError("The file service returned invalid download metadata.");
      }
      const bytes = await readDownload(response, metadata.size);
      if (sha256(bytes) !== metadata.sha256) throw new CliError("Downloaded file failed SHA-256 verification.");
      const path = await saveDownload(metadata.name, out, bytes);
      printEnvelope({ success: { id, ...metadata, path } });
    });
}
