import { execFile, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DEVICE_FILE_MAX_BYTES } from "@alook/shared/device-file";
import { contentDisposition } from "@alook/shared/content-disposition";
import { extractPageZipEntry, readPageZipEntries } from "@alook/shared/page-zip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { credentialFilePathByMachineId, writeCredentialFile } from "./daemon-state.js";
import { main } from "./index.js";

const desktop = "cm_local_desktop";
const laptop = "cm_other_laptop";
const byteLimit = DEVICE_FILE_MAX_BYTES;
const canTestUnzip = process.platform !== "win32" && spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;
const servers: Server[] = [];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "alook-device-files-"));
  vi.stubEnv("ALOOK_DATA_DIR", join(root, "daemon"));
  vi.stubEnv("ALOOK_MACHINE_KEY", "cmk_ignored_environment_secret");
  vi.stubEnv("ALOOK_SERVER_URL", "http://127.0.0.1:1");
  for (const key of ["ALOOK_AGENT_ID", "ALOOK_ID", "ALOOK_WORK_THREAD_ID", "ALOOK_PROXY_CONFIG", "ALOOK_PROXY_URL", "ALOOK_PROXY_TOKEN_FILE"]) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  })));
  await rm(root, { recursive: true, force: true });
});

async function outputFor(args: string[]) {
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await main(args);
    expect(output).toHaveBeenCalledTimes(1);
    return JSON.parse(String(output.mock.calls[0]?.[0]));
  } finally {
    output.mockRestore();
  }
}

function file(...args: string[]) {
  return outputFor(["file", ...args]);
}

function pair(machineId: string, serverUrl: string) {
  writeCredentialFile(credentialFilePathByMachineId(join(root, "daemon"), machineId), {
    schemaVersion: 1, machineId, serverUrl, credential: `cmk_${machineId}`,
    wsUrl: "ws://127.0.0.1/api/ws/community-daemon", daemonVersion: "0.1.109",
  });
}

interface Exchange {
  url: URL;
  method?: string;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
}

async function serve(handler: (request: Exchange, response: ServerResponse) => void) {
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      handler({ url: new URL(request.url ?? "/", "http://localhost"), method: request.method, headers: request.headers, bytes: Buffer.concat(chunks) }, response);
    } catch (error) {
      response.destroy(error as Error);
    }
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function metadata(name: string, bytes: Uint8Array, targetMachineId = "phone") {
  return {
    id: "df_test_file", name, size: bytes.length, targetMachineId, expiresAtMs: Date.now() + 60_000,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function replyToSend({ url, bytes }: Exchange, response: ServerResponse) {
  response.writeHead(201, { "content-type": "application/json" });
  response.end(JSON.stringify({ file: metadata(url.searchParams.get("name") ?? "", bytes, url.searchParams.get("target") ?? "") }));
}

function replyToDownload(response: ServerResponse, name: string, bytes: Buffer, expectedBytes = bytes) {
  const expected = metadata(name, expectedBytes);
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition("attachment", name),
    "x-content-sha256": expected.sha256,
    "x-device-file-size": String(expected.size),
  });
  response.end(bytes);
}

it("lists targets and inbox using the selected saved pairing and saved server path", async () => {
  const seen: Exchange[] = [];
  const inbox = { files: [metadata("inbox.txt", Buffer.from("inbound"), laptop)] };
  const targets = { targets: [{ id: "phone", name: "Phone" }, { id: laptop, name: "Laptop" }] };
  const origin = await serve((request, response) => {
    seen.push(request);
    response.end(JSON.stringify(request.url.pathname.endsWith("/targets") ? targets : inbox));
  });
  pair(desktop, origin);
  expect(await file("targets")).toEqual({ success: targets });
  pair(laptop, `${origin}/private/`);
  expect((await file("inbox")).error).toMatch(/--machine/);
  expect(await file("inbox", "--machine", laptop, "--base-dir", join(root, "daemon"))).toEqual({ success: inbox });
  expect(seen.map(({ method, url, headers }) => [method, url.pathname, headers.authorization])).toEqual([
    ["GET", "/api/device-files/targets", `Bearer cmk_${desktop}`],
    ["GET", "/private/api/device-files/inbox", `Bearer cmk_${laptop}`],
  ]);
});

it("requires a saved pairing and refuses managed sessions before opening credentials", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  expect((await file("targets")).error).toMatch(/saved pairing/);
  expect((await outputFor(["--agent", "bot", "file", "targets"])).error).toMatch(/local terminal/);
  vi.stubEnv("ALOOK_PROXY_CONFIG", join(root, "voucher-config"));
  expect((await file("targets", "--machine", desktop)).error).toMatch(/local terminal/);
  expect(fetch).not.toHaveBeenCalled();
});

it("sends the exact raw bytes and hash for a maximum-sized file and an empty file", async () => {
  const seen: Exchange[] = [];
  pair(desktop, await serve((request, response) => {
    seen.push(request);
    replyToSend(request, response);
  }));
  for (const [name, bytes] of [["测 试 #%.dat", Buffer.alloc(byteLimit, 42)], ["empty.dat", Buffer.alloc(0)]] as const) {
    const source = join(root, name);
    await writeFile(source, bytes);
    expect((await file("send", source, "--target", "phone")).success?.file).toMatchObject({ name, size: bytes.length, targetMachineId: "phone" });
    const sent = seen.at(-1)!;
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/device-files/send");
    expect(Object.fromEntries(sent.url.searchParams)).toEqual({ target: "phone", name, sha256: metadata(name, bytes).sha256 });
    expect(sent.headers["content-type"]).toBe("application/octet-stream");
    expect(sent.bytes.equals(bytes)).toBe(true);
  }
});

it("sends a decodable ZIP with the selected directory and nested file contents", async () => {
  let sent: Exchange | undefined;
  pair(desktop, await serve((request, response) => {
    sent = request;
    replyToSend(request, response);
  }));
  const directory = join(root, "现场资料");
  const bytes = Buffer.from([0, 1, 2, 255]);
  await mkdir(join(directory, "nested"), { recursive: true });
  await writeFile(join(directory, "nested", "读数.bin"), bytes);
  await writeFile(join(directory, ".config"), "selected with the directory");
  const result = await file("send", directory, "--target", laptop);
  const archive = sent!.bytes;
  expect(result.success.file).toMatchObject({ name: "现场资料.zip", size: archive.length, sha256: metadata("", archive).sha256 });
  const entries = readPageZipEntries(archive);
  expect(entries.top).toBe("现场资料");
  expect(Object.fromEntries(entries.files.map((entry) => [entry.path, extractPageZipEntry(archive, entry)]))).toEqual({
    ".config": Buffer.from("selected with the directory"),
    "nested/读数.bin": bytes,
  });
});

it.skipIf(!canTestUnzip)("unzip restores traversable directories including empty ones", async () => {
  const source = join(root, "source");
  await mkdir(join(source, "empty"), { recursive: true });
  await writeFile(join(source, ".selected"), "hidden file");
  let sent: Buffer | undefined;
  pair(desktop, await serve((request, response) => {
    sent = request.bytes;
    replyToSend(request, response);
  }));
  expect((await file("send", source, "--target", "phone")).success?.file.name).toBe("source.zip");
  const archive = join(root, "sent.zip");
  const extracted = join(root, "extracted");
  const directory = join(extracted, "source");
  const empty = join(directory, "empty");
  await writeFile(archive, sent!);
  try {
    await promisify(execFile)("unzip", ["-q", archive, "-d", extracted]);
    expect((await stat(directory)).mode & 0o100).toBe(0o100);
    expect((await stat(empty)).isDirectory()).toBe(true);
    expect((await stat(empty)).mode & 0o100).toBe(0o100);
    expect(await readFile(join(directory, ".selected"), "utf8")).toBe("hidden file");
  } finally {
    await chmod(directory, 0o700).catch(() => undefined);
    await chmod(empty, 0o700).catch(() => undefined);
  }
});

it("reports an invalid receipt for another target without repeating the upload", async () => {
  const source = join(root, "report.txt");
  let transfers = 0;
  pair(desktop, await serve(({ bytes }, response) => {
    transfers++;
    response.writeHead(201, { "content-type": "application/json" });
    response.end(JSON.stringify({ file: metadata("report.txt", bytes, laptop) }));
  }));
  await writeFile(source, "report");
  const result = await file("send", source, "--target", "phone");
  expect(result.error).toMatch(/invalid transfer receipt/);
  expect(result.hint).toMatch(/before retrying/);
  expect(transfers).toBe(1);
});

it("rejects oversize sources, oversize ZIP output, and directory symlinks before upload", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  pair(desktop, "http://127.0.0.1:1");
  const directory = join(root, "pack");
  const source = join(directory, "noise");
  await mkdir(directory);
  await writeFile(source, randomBytes(byteLimit));
  expect((await file("send", directory, "--target", "phone")).error).toMatch(/ZIP archive exceeds 100 MB/);
  await truncate(source, byteLimit + 1);
  expect((await file("send", source, "--target", "phone")).error).toMatch(/source exceeds 100 MB/);
  expect((await file("send", directory, "--target", "phone")).error).toMatch(/source exceeds 100 MB/);
  if (process.platform !== "win32") {
    await rm(source);
    await symlink(join(root, "daemon"), source);
    expect((await file("send", directory, "--target", "phone")).error).toMatch(/symbolic link/);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("downloads directly by id into a private file, preserving an existing destination", async () => {
  const bytes = Buffer.from("inbound bytes");
  const name = "现场 #1.txt";
  const seen: string[] = [];
  pair(desktop, await serve(({ url }, response) => {
    seen.push(url.pathname);
    replyToDownload(response, name, bytes);
  }));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const path = join(root, name);
  const expected = metadata(name, bytes);
  expect(await file("download", expected.id)).toEqual({ success: { id: expected.id, path, name, size: bytes.length, sha256: expected.sha256 } });
  expect(await readFile(path)).toEqual(bytes);
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await file("download", expected.id, "--out", path)).code).toBe("EEXIST");
  expect(await readFile(path)).toEqual(bytes);
  expect(await readdir(root)).toHaveLength(2);
  expect(seen).toEqual([`/api/device-files/${expected.id}/download`, `/api/device-files/${expected.id}/download`]);
  if (process.platform !== "win32") {
    const alias = join(root, "existing-symlink");
    const absent = join(root, "uncreated-target");
    await symlink(absent, alias);
    expect((await file("download", expected.id, "--out", alias)).code).toBe("EEXIST");
    await expect(stat(absent)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(root)).toHaveLength(3);
  }
});

it("leaves no destination or staging file for corrupted bytes, excess bytes or a traversal name", async () => {
  const original = Buffer.from("expected");
  let name = "inbox.txt";
  let bytes = Buffer.from("baddata!");
  pair(desktop, await serve((_request, response) => replyToDownload(response, name, bytes, original)));
  const path = join(root, "out.txt");
  expect((await file("download", "df_test_file", "--out", path)).error).toMatch(/SHA-256/);
  bytes = Buffer.concat([original, Buffer.from("extra")]);
  expect((await file("download", "df_test_file", "--out", path)).error).toMatch(/file size/);
  bytes = original;
  name = "../escape.txt";
  expect((await file("download", "df_test_file", "--out", path)).error).toMatch(/invalid download metadata/);
  expect(await readdir(root)).toEqual(["daemon"]);
});

it("does not follow transfer redirects or expose the saved credential in its result", async () => {
  const redirected = vi.fn((_request: Exchange, response: ServerResponse) => response.end());
  const destination = await serve(redirected);
  pair(desktop, await serve((_request, response) => {
    response.writeHead(307, { location: destination });
    response.end(`cmk_${desktop}`);
  }));
  const source = join(root, "report");
  await writeFile(source, "report");
  const result = await file("send", source, "--target", "phone");
  expect(result.error).toMatch(/paired server/);
  expect(result.hint).toMatch(/before retrying/);
  expect(JSON.stringify(result)).not.toContain(`cmk_${desktop}`);
  expect(redirected).not.toHaveBeenCalled();
});
