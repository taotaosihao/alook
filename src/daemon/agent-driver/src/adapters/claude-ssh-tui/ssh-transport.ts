import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SpawnedProcessHandle } from "../../internal/adapter.js";
import { killProcessTree, spawnAgentProcess } from "../../internal/kill-tree.js";
import { assertSafeSshTarget } from "./config.js";

export interface SshExecResult {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SshSpawnOptions {
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

export type SshCommandProcess = SpawnedProcessHandle;

export interface SshTransport {
  exec(remoteCommand: string, options?: SshSpawnOptions): Promise<SshExecResult>;
  spawnStream(remoteCommand: string): SshCommandProcess;
  closeControlMaster(): Promise<void>;
}

export type SshSpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; shell: boolean },
) => SshCommandProcess;

export function resolveControlDir(configured?: string): string {
  const dir = configured?.trim() || join(homedir(), ".alook", "ssh");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
  }
  return dir;
}

export function buildHardenedSshArgs(
  config: { readonly sshTarget: string; readonly sshConfigPath?: string; readonly controlDir?: string },
  remoteCommand: string,
  options?: { readonly controlExitOnly?: boolean },
): string[] {
  const target = assertSafeSshTarget(config.sshTarget);
  const controlDir = options?.controlExitOnly && config.controlDir
    ? config.controlDir
    : resolveControlDir(config.controlDir);
  const args: string[] = [
    "-o", "BatchMode=yes",
    "-o", "ForwardAgent=no",
    "-o", "ForwardX11=no",
    "-o", "ClearAllForwardings=yes",
    "-o", "PermitLocalCommand=no",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    "-o", "ConnectTimeout=15",
    "-o", "ControlMaster=auto",
    "-o", `ControlPath=${join(controlDir, "%C")}`,
    "-o", "ControlPersist=10m",
  ];
  if (config.sshConfigPath?.trim()) {
    args.push("-F", config.sshConfigPath.trim());
  }
  if (options?.controlExitOnly) {
    args.push("-O", "exit", target);
    return args;
  }
  args.push("--", target, remoteCommand);
  return args;
}

function buildMinimalLocalSshEnv(hostEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK", "LANG"]) {
    const value = hostEnv[key];
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

export function createSshTransport(
  config: { readonly sshTarget: string; readonly sshConfigPath?: string; readonly controlDir?: string },
  options?: {
    readonly localCwd?: string;
    readonly spawn?: SshSpawnFn;
    readonly hostEnv?: NodeJS.ProcessEnv;
  },
): SshTransport {
  const spawn = options?.spawn ?? spawnAgentProcess;
  const localCwd = options?.localCwd ?? homedir();
  const localEnv = buildMinimalLocalSshEnv(options?.hostEnv);

  const runProcess = (args: string[], opts?: SshSpawnOptions): Promise<SshExecResult> => {
    return new Promise((resolve, reject) => {
      const proc = spawn("ssh", args, { cwd: localCwd, env: localEnv, shell: false });
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      let settled = false;
      const timer = opts?.timeoutMs
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            if (proc.pid) void killProcessTree(proc.pid, { graceMs: 500 });
            else proc.kill("SIGKILL");
            reject(new Error(`SSH command timed out after ${opts.timeoutMs}ms`));
          }, opts.timeoutMs)
        : undefined;
      timer?.unref?.();

      const finish = (code: number | null, signal: string | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ code, signal, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") });
      };

      proc.stdout?.on("data", (chunk) => stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")));
      proc.stderr?.on("data", (chunk) => stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")));
      const handle: SshCommandProcess = proc;
      handle.on("error", (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
      handle.on("close", (code, signal) => finish(code, signal));
      handle.on("exit", (code, signal) => finish(code, signal));

      if (proc.stdin) {
        const stdin = proc.stdin as { write(chunk: string): unknown; end?: () => unknown };
        if (opts?.stdin !== undefined) {
          stdin.write(opts.stdin);
        }
        stdin.end?.();
      }
    });
  };

  return {
    exec(remoteCommand: string, opts?: SshSpawnOptions): Promise<SshExecResult> {
      const args = buildHardenedSshArgs(config, remoteCommand);
      return runProcess(args, { timeoutMs: opts?.timeoutMs ?? 20_000, stdin: opts?.stdin });
    },
    spawnStream(remoteCommand: string): SshCommandProcess {
      const args = buildHardenedSshArgs(config, remoteCommand);
      return spawn("ssh", args, { cwd: localCwd, env: localEnv, shell: false });
    },
    async closeControlMaster(): Promise<void> {
      try {
        const args = buildHardenedSshArgs(config, "", { controlExitOnly: true });
        await runProcess(args, { timeoutMs: 3_000 });
      } catch {
      }
    },
  };
}
