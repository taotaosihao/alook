import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { readPathEnv, sanitizeChildEnv } from "@alook/shared/child-env";

export type AutostartProvider = "launchd" | "systemd" | "xdg";
export interface AutostartLauncher {
  file: string;
  args: string[];
  cwd?: string;
}
export interface AutostartConfig {
  schemaVersion: 1;
  machineId: string;
  baseDir: string;
  registrationId: string;
  provider: AutostartProvider;
  enabled: boolean;
  launcher: AutostartLauncher;
  environment: Record<string, string>;
}
export interface AutostartCommandResult { status: number | null; stdout: string; stderr: string; error?: Error }
export interface AutostartHost {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  env: NodeJS.ProcessEnv;
  exec: (file: string, args: string[]) => AutostartCommandResult;
}

export function autostartHost(): AutostartHost {
  return {
    platform: process.platform, home: homedir(), uid: process.getuid?.() ?? 0, env: process.env,
    exec(file, args) {
      const result = spawnSync(file, args, { encoding: "utf8", timeout: 8000, maxBuffer: 256 * 1024, env: sanitizeChildEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
      return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", ...(result.error ? { error: result.error } : {}) };
    },
  };
}

export function resolveAutostartExecutable(file: string, host: AutostartHost): string {
  const candidates = path.isAbsolute(file) ? [file] : (readPathEnv(host.env) ?? "").split(path.delimiter).filter(Boolean).map(dir => path.resolve(dir, file));
  const found = candidates.find(candidate => { try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; } });
  if (!found) throw new Error(`Startup executable is unavailable: ${file}`);
  return found;
}

export function detectAutostartProvider(host: AutostartHost): AutostartProvider | null {
  if (host.platform === "darwin") return "launchd";
  if (host.platform !== "linux") return null;
  const result = host.exec("systemctl", ["--user", "show-environment"]);
  return result.status === 0 ? "systemd" : "xdg";
}

export function autostartRegistrationPath(config: Pick<AutostartConfig, "provider" | "registrationId">, host: AutostartHost): string {
  const configHome = host.env.XDG_CONFIG_HOME ? path.resolve(host.env.XDG_CONFIG_HOME) : path.join(host.home, ".config");
  if (config.provider === "launchd") return path.join(host.home, "Library", "LaunchAgents", `${config.registrationId}.plist`);
  if (config.provider === "systemd") return path.join(configHome, "systemd", "user", `${config.registrationId}.service`);
  return path.join(configHome, "autostart", `${config.registrationId}.desktop`);
}

function xml(value: string): string { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;"); }
function systemdValue(value: string): string { return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("%", "%%") + '"'; }
function systemdArg(value: string): string { return systemdValue(value.replaceAll("$", () => "$$")); }
function desktopArg(value: string): string { return '"' + value.replaceAll("\\", "\\\\\\\\").replaceAll('"', '\\\\"').replaceAll("`", "\\\\`").replaceAll("$", "\\\\$").replaceAll("%", "%%").replaceAll("\n", "\\n").replaceAll("\r", "\\r") + '"'; }

export function renderAutostartRegistration(config: AutostartConfig): string {
  const args = [...config.launcher.args, "autostart", "run", "--id", config.machineId, "--base-dir", config.baseDir];
  const environment = Object.entries(config.environment);
  if (config.provider === "launchd") {
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n'
      + `<key>Label</key><string>${xml(config.registrationId)}</string>\n<key>AlookAutostartId</key><string>${xml(config.registrationId)}</string>\n`
      + `<key>ProgramArguments</key><array>${[config.launcher.file, ...args].map(arg => `<string>${xml(arg)}</string>`).join("")}</array>\n`
      + (config.launcher.cwd ? `<key>WorkingDirectory</key><string>${xml(config.launcher.cwd)}</string>\n` : "")
      + `<key>EnvironmentVariables</key><dict>${environment.map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`).join("")}</dict>\n`
      + `<key>Disabled</key><${config.enabled ? "false" : "true"}/><key>RunAtLoad</key><true/><key>AbandonProcessGroup</key><true/>\n`
      + `<key>StandardOutPath</key><string>${xml(path.join(config.baseDir, "daemons", config.machineId, "autostart.log"))}</string>\n`
      + `<key>StandardErrorPath</key><string>${xml(path.join(config.baseDir, "daemons", config.machineId, "autostart.log"))}</string>\n</dict></plist>\n`;
  }
  if (config.provider === "systemd") {
    const cwd = config.launcher.cwd;
    if (cwd && (!path.posix.isAbsolute(cwd) || /[\r\n]|[\\\s]$/.test(cwd))) throw new Error("Invalid startup working directory");
    return `[Unit]\nDescription=Alook startup\n[Service]\nType=exec\nExitType=cgroup\nRestart=${config.enabled ? "always" : "no"}\nRestartSec=10\nUMask=0077\nExecCondition=systemctl --user is-enabled --quiet %n\nEnvironment=ALOOK_AUTOSTART_REGISTRATION=${config.registrationId}\n`
      + environment.map(([key, value]) => `Environment=${systemdValue(`${key}=${value}`)}\n`).join("")
      + (cwd ? `WorkingDirectory=${cwd.replaceAll("%", "%%")}\n` : "")
      + `ExecStart=${[config.launcher.file, ...args].map(systemdArg).join(" ")}\n[Install]\nWantedBy=default.target\n`;
  }
  return `[Desktop Entry]\nType=Application\nName=Alook\nX-Alook-Autostart=${config.registrationId}\nHidden=${!config.enabled}\nTerminal=false\n`
    + (config.launcher.cwd ? `Path=${config.launcher.cwd.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}\n` : "")
    + `Exec=${["/usr/bin/env", ...environment.map(([key, value]) => `${key}=${value}`), config.launcher.file, ...args].map(desktopArg).join(" ")}\n`;
}

export function readAutostartFile(file: string): string | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Unsafe startup file");
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

export function assertAutostartFileOwned(config: AutostartConfig, host: AutostartHost): string | null {
  const text = readAutostartFile(autostartRegistrationPath(config, host));
  if (text === null) return null;
  const owned = config.provider === "launchd"
    ? new RegExp(`<key>\\s*AlookAutostartId\\s*</key>\\s*<string>${config.registrationId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</string>`).test(text)
    : text.split("\n").some(line => line.trim() === (config.provider === "systemd" ? `Environment=ALOOK_AUTOSTART_REGISTRATION=${config.registrationId}` : `X-Alook-Autostart=${config.registrationId}`));
  if (!owned) throw new Error("An unrelated startup entry already exists; it was preserved");
  return text;
}

export function writeAutostartRegistration(config: AutostartConfig, host: AutostartHost): void {
  assertAutostartFileOwned(config, host);
  const file = autostartRegistrationPath(config, host);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temporary, renderAutostartRegistration(config), { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
}

function checked(host: AutostartHost, file: string, args: string[]): void {
  const result = host.exec(file, args);
  if (result.status !== 0) throw new Error(`${file} could not update Alook startup: ${(result.error?.message || result.stderr || result.stdout).trim().slice(0, 512)}`);
}

function registrationRealPath(file: string): string {
  try { return fs.realpathSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try { return path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); }
    catch (parentError) {
      if ((parentError as NodeJS.ErrnoException).code !== "ENOENT") throw parentError;
      return path.resolve(file);
    }
  }
}

function ownedLaunchdJob(config: AutostartConfig, host: AutostartHost): boolean {
  const result = host.exec("launchctl", ["print", `gui/${host.uid}/${config.registrationId}`]);
  if (result.status !== 0) return false;
  const origin = result.stdout.split("\n").map(line => line.trim()).find(line => line.startsWith("path = "))?.slice(7);
  if (!origin || registrationRealPath(origin) !== registrationRealPath(autostartRegistrationPath(config, host))) throw new Error("An unrelated loaded startup entry already exists; it was preserved");
  return true;
}

export function autostartRegistrationState(config: AutostartConfig, host: AutostartHost): { enabled: boolean; issue: string | null } {
  const file = assertAutostartFileOwned(config, host);
  if (file === null) return { enabled: false, issue: "Startup registration is missing. Reinstall startup." };
  if (config.provider === "xdg") {
    const hidden = file.split("\n").map(line => line.trim()).filter(line => line.startsWith("Hidden=")).at(-1);
    const enabled = hidden !== "Hidden=true";
    return { enabled, issue: enabled === config.enabled ? null : "Startup registration needs repair. Reinstall startup." };
  }
  if (config.provider === "systemd") {
    const load = host.exec("systemctl", ["--user", "show", "--property=LoadState", "--value", `${config.registrationId}.service`]);
    if (load.status !== 0 || load.stdout.trim() !== "loaded") return { enabled: false, issue: "Startup registration needs repair. Reinstall startup." };
    const result = host.exec("systemctl", ["--user", "is-enabled", `${config.registrationId}.service`]);
    const state = result.stdout.trim();
    const known = ["enabled", "enabled-runtime", "disabled", "static", "indirect", "alias", "generated", "transient", "linked", "linked-runtime", "masked", "masked-runtime", "not-found"];
    if (result.error || !known.includes(state)) throw new Error("Could not read the systemd startup state");
    const enabled = result.status === 0 && state === "enabled";
    return { enabled, issue: enabled === config.enabled ? null : "Startup registration needs repair. Reinstall startup." };
  }
  const disabled = host.exec("launchctl", ["print-disabled", `gui/${host.uid}`]);
  if (disabled.status !== 0) throw new Error("Could not read the macOS startup state");
  const entry = disabled.stdout.split("\n").find(line => line.includes(`\"${config.registrationId}\"`));
  const state = entry?.trim().replace(/[,;]$/, "").match(/=>\s*(false|true|enabled|disabled)\s*$/)?.[1];
  if (entry && !state) throw new Error("Could not read the macOS startup state");
  const enabled = state ? state === "false" || state === "enabled" : config.enabled;
  const loaded = ownedLaunchdJob(config, host);
  if (config.enabled && !loaded) return { enabled: false, issue: "Startup is not registered. Reinstall startup." };
  return { enabled, issue: enabled === config.enabled ? null : "Startup registration needs repair. Reinstall startup." };
}

export function applyAutostartRegistration(config: AutostartConfig, host: AutostartHost): void {
  if (config.provider === "xdg") return;
  if (config.provider === "systemd") {
    checked(host, "systemctl", ["--user", "daemon-reload"]);
    checked(host, "systemctl", ["--user", config.enabled ? "enable" : "disable", `${config.registrationId}.service`]);
    return;
  }
  const target = `gui/${host.uid}/${config.registrationId}`;
  const loaded = ownedLaunchdJob(config, host);
  checked(host, "launchctl", [config.enabled ? "enable" : "disable", target]);
  if (config.enabled && !loaded) checked(host, "launchctl", ["bootstrap", `gui/${host.uid}`, autostartRegistrationPath(config, host)]);
}

export function removeAutostartRegistration(config: AutostartConfig, host: AutostartHost): void {
  const registration = assertAutostartFileOwned(config, host);
  if (config.provider === "launchd") {
    const target = `gui/${host.uid}/${config.registrationId}`;
    const loaded = ownedLaunchdJob(config, host);
    if (loaded) checked(host, "launchctl", ["bootout", target]);
  } else if (config.provider === "systemd") checked(host, "systemctl", ["--user", "disable", `${config.registrationId}.service`]);
  if (registration !== null) fs.unlinkSync(autostartRegistrationPath(config, host));
  if (config.provider === "systemd") checked(host, "systemctl", ["--user", "daemon-reload"]);
}
