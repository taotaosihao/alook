import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { readPathEnv } from "@alook/shared/child-env";
import type { DaemonAutostartAction, DaemonAutostartStatus } from "@alook/shared";
import { DEFAULT_BASE_DIR, daemonDirById, validateMachineId, savedDaemonMachineIds, readDaemonLaunchRecord, readPidFile, isProcessAlive, removePidFileIfMatches, removeOwnedFile } from "./daemon-state.js";
import { ensurePrivateDir, writePrivateJsonAtomic, writePrivateJsonExclusive } from "./private-json-file.js";
import { daemonList, daemonStartById } from "./daemon-start.js";
import { autostartHost, detectAutostartProvider, resolveAutostartExecutable, readAutostartFile, writeAutostartRegistration, applyAutostartRegistration, removeAutostartRegistration, autostartRegistrationState, assertAutostartFileOwned, type AutostartConfig, type AutostartHost, type AutostartLauncher } from "./daemon-autostart-platform.js";

const LauncherSchema = z.strictObject({ file: z.string().min(1), args: z.array(z.string()), cwd: z.string().min(1).optional() });
const ConfigSchema = z.strictObject({ schemaVersion: z.literal(1), machineId: z.string(), baseDir: z.string(), registrationId: z.string(), provider: z.enum(["launchd", "systemd", "xdg"]), enabled: z.boolean(), launcher: LauncherSchema, environment: z.record(z.string(), z.string()).refine(value => Object.keys(value).every(key => key === "PATH" || key === "ALOOK_CODEX_INHERIT_INSTRUCTIONS")) });
export const AUTOSTART_LAUNCHER_ENV = "ALOOK_DAEMON_AUTOSTART_LAUNCHER";
export interface DaemonAutostartOptions { id?: string; baseDir?: string }

function scope(options: DaemonAutostartOptions) {
  const baseDir = path.resolve(options.baseDir || process.env.ALOOK_DATA_DIR || DEFAULT_BASE_DIR);
  const saved = options.id ? [] : savedDaemonMachineIds({ baseDir });
  const machineId = options.id ?? (saved.length === 1 ? saved[0] : undefined);
  if (!machineId) throw new Error("Choose a saved machine with --id (see alook daemon list)");
  validateMachineId(machineId);
  const registrationId = `ai.alook.daemon.${createHash("sha256").update(baseDir).digest("hex").slice(0, 12)}.${machineId}`;
  return { baseDir, machineId, registrationId, file: path.join(daemonDirById(baseDir, machineId), "autostart.json") };
}

function readConfig(target: ReturnType<typeof scope>): AutostartConfig | null {
  const raw = readAutostartFile(target.file);
  if (raw === null) return null;
  const config = ConfigSchema.parse(JSON.parse(raw));
  if (config.baseDir !== target.baseDir || config.machineId !== target.machineId || config.registrationId !== target.registrationId) throw new Error("Startup configuration does not belong to this machine");
  return config;
}

function captureLauncher(host: AutostartHost): AutostartLauncher {
  const explicit = host.env[AUTOSTART_LAUNCHER_ENV];
  const launcher = explicit ? LauncherSchema.parse(JSON.parse(explicit)) : {
    file: process.execPath,
    args: [...process.execArgv, path.resolve(process.argv[1]!), ...(host.env.ALOOK_DAEMON_PACKAGE_WRAPPER === "1" ? [] : ["daemon"])],
    cwd: process.cwd(),
  };
  return { ...launcher, file: resolveAutostartExecutable(launcher.file, host) };
}

export function daemonAutostartStatus(options: DaemonAutostartOptions, host = autostartHost()): DaemonAutostartStatus {
  const target = scope(options);
  const config = readConfig(target);
  const provider = config?.provider ?? detectAutostartProvider(host);
  const supported = host.platform === "darwin" || host.platform === "linux";
  const base: DaemonAutostartStatus = { machineId: target.machineId, supported, provider: supported ? provider : null, installed: config !== null, enabled: false, running: daemonList({ baseDir: target.baseDir }).some(item => item.id === target.machineId && item.alive), issue: null };
  if (!supported) return { ...base, issue: "Alook startup is available on macOS and Linux" };
  if (!config) return base;
  if ((host.platform === "darwin") !== (config.provider === "launchd")) return { ...base, issue: "Startup was configured for a different operating system" };
  const state = autostartRegistrationState(config, host);
  return { ...base, ...state };
}

export function daemonAutostartChange(options: DaemonAutostartOptions, action: DaemonAutostartAction, host = autostartHost()): DaemonAutostartStatus {
  const target = scope(options);
  if (host.platform !== "darwin" && host.platform !== "linux") throw new Error("Alook startup is available on macOS and Linux");
  const dir = path.dirname(target.file);
  ensurePrivateDir(dir);
  const lockFile = path.join(dir, "autostart.lock");
  const previous = readPidFile(lockFile);
  if (previous) {
    if (isProcessAlive(previous.pid)) throw new Error("Alook startup is being changed. Try again shortly.");
    removePidFileIfMatches(lockFile, previous);
  }
  const ownerToken = randomUUID();
  writePrivateJsonExclusive(lockFile, { pid: process.pid, machineId: target.machineId, startedAt: new Date().toISOString(), ownerToken });
  try {
    let config = readConfig(target);
    if (action === "uninstall") {
      if (config) { removeAutostartRegistration(config, host); fs.unlinkSync(target.file); }
      return daemonAutostartStatus(options, host);
    }
    if (action === "disable" && !config) {
      return daemonAutostartStatus(options, host);
    }
    if (action !== "disable") readDaemonLaunchRecord(target.baseDir, target.machineId);
    const provider = config?.provider ?? detectAutostartProvider(host);
    if (!provider) throw new Error("Alook startup is not available on this operating system");
    const pathValue = readPathEnv(host.env);
    config = { schemaVersion: 1, machineId: target.machineId, baseDir: target.baseDir, registrationId: target.registrationId, provider, enabled: action !== "disable", launcher: action === "disable" ? config!.launcher : captureLauncher(host), environment: action === "disable" ? config!.environment : { ...(pathValue ? { PATH: pathValue } : {}), ...(host.env.ALOOK_CODEX_INHERIT_INSTRUCTIONS === "0" ? { ALOOK_CODEX_INHERIT_INSTRUCTIONS: "0" } : {}) } };
    assertAutostartFileOwned(config, host);
    writePrivateJsonAtomic(target.file, config);
    writeAutostartRegistration(config, host);
    applyAutostartRegistration(config, host);
    const registered = autostartRegistrationState(config, host);
    if (registered.issue || registered.enabled !== config.enabled) throw new Error(registered.issue ?? "Alook startup change could not be confirmed");
    return daemonAutostartStatus(options, host);
  } finally { removeOwnedFile(lockFile, process.pid, ownerToken); }
}

export async function daemonAutostartRun(options: DaemonAutostartOptions): Promise<{ machineId: string; started: boolean }> {
  const target = scope(options);
  const config = readConfig(target);
  if (!config?.enabled) return { machineId: target.machineId, started: false };
  readDaemonLaunchRecord(target.baseDir, target.machineId);
  const running = () => daemonList({ baseDir: target.baseDir }).some(item => item.id === target.machineId && item.alive);
  if (running()) return { machineId: target.machineId, started: false };
  const supervised = config.provider === "systemd" && process.env.ALOOK_AUTOSTART_REGISTRATION === target.registrationId;
  try {
    await daemonStartById({ id: target.machineId, baseDir: target.baseDir, ...(supervised ? { foreground: true } : {}) });
  }
  catch (error) {
    if (!running()) throw error;
    return { machineId: target.machineId, started: false };
  }
  return { machineId: target.machineId, started: true };
}

export function remoteStartup(command: import("@alook/shared").StartupCommand, id?: string, owner?: string, dir?: string, host = autostartHost()) {
  if (host.platform !== "linux" || !dir || !owner || command.ownerUserId !== owner || !id || command.machineId !== id) throw new Error("Invalid startup target");
  const baseDir = path.dirname(path.dirname(dir));
  if (daemonDirById(baseDir, id) !== dir || readDaemonLaunchRecord(baseDir, id).ownerUserId !== owner) throw new Error("Invalid startup pairing");
  const options = { baseDir, id };
  if (command.action === "status") return daemonAutostartStatus(options, host);
  return daemonAutostartChange(options, command.action, host);
}
