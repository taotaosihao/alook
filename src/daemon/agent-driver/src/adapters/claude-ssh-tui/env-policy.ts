import {
  assertSafeRemoteCommand,
  assertSafeRemotePath,
  assertSafeTmuxSession,
  shellQuotePosix,
  type ClaudeSshTuiConfig,
} from "./config.js";

const VALID_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DENIED_ENV_NAMES = new Set([
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
]);

export function isValidEnvName(name: string): boolean {
  return VALID_ENV_NAME_RE.test(name);
}

export function isDeniedEnvName(name: string): boolean {
  if (/^ALOOK_/i.test(name)) return true;
  return DENIED_ENV_NAMES.has(name);
}

export function buildClaudeSshTuiEnv(
  config: Pick<ClaudeSshTuiConfig, "forwardEnvNames" | "remoteEnv" | "claudeConfigDir">,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  const setEntry = (rawKey: string, value: string): void => {
    if (!isValidEnvName(rawKey)) {
      throw new Error(`Invalid environment variable name: ${JSON.stringify(rawKey)}`);
    }
    if (isDeniedEnvName(rawKey)) {
      throw new Error(`Forwarding environment variable ${rawKey} is forbidden`);
    }
    if (value.includes("\0")) {
      throw new Error(`Environment variable ${rawKey} contains a null byte`);
    }
    result[rawKey] = value;
  };

  for (const name of config.forwardEnvNames ?? []) {
    if (!isValidEnvName(name)) {
      throw new Error(`Invalid environment variable name: ${JSON.stringify(name)}`);
    }
    if (isDeniedEnvName(name)) {
      throw new Error(`Forwarding environment variable ${name} is forbidden`);
    }
    const value = hostEnv[name];
    if (typeof value === "string") {
      setEntry(name, value);
    }
  }
  for (const [key, value] of Object.entries(config.remoteEnv ?? {})) {
    setEntry(key, value);
  }
  if (config.claudeConfigDir) {
    setEntry("CLAUDE_CONFIG_DIR", assertSafeRemotePath(config.claudeConfigDir));
  }
  return result;
}

export function formatEnvExportsPayload(env: Readonly<Record<string, string>>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!isValidEnvName(key) || isDeniedEnvName(key)) {
      throw new Error(`Refusing to serialize disallowed environment variable: ${key}`);
    }
    lines.push(`export ${key}=${shellQuotePosix(value)}`);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function escapeDoubleQuotedPosix(value: string): string {
  return value.replace(/[\\"$`]/g, "\\$&");
}

export function buildRemoteBootstrapScript(options: {
  readonly sessionName: string;
  readonly remoteCwd: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly hasEnvPayload: boolean;
}): string {
  const session = assertSafeTmuxSession(options.sessionName);
  const cwd = assertSafeRemotePath(options.remoteCwd);
  const command = assertSafeRemoteCommand(options.command);
  const execTokens = [command, ...options.args].map(shellQuotePosix).join(" ");

  if (!options.hasEnvPayload) {
    return [
      "set -eu",
      `tmux new-session -d -x 200 -y 50 -s ${shellQuotePosix(session)} -c ${shellQuotePosix(cwd)} ${shellQuotePosix(`exec ${execTokens}`)}`,
    ].join("\n");
  }

  const innerCmd = 'ef=$1; shift; if [ -f "$ef" ]; then . "$ef"; rm -f "$ef"; fi; exec "$@"';
  const paneArg = `sh -c ${escapeDoubleQuotedPosix(shellQuotePosix(innerCmd))} _ '$qef' ${escapeDoubleQuotedPosix(execTokens)}`;
  return [
    "set -eu",
    "umask 077",
    `if [ -d /dev/shm ] && [ -w /dev/shm ]; then ef=$(mktemp /dev/shm/.e.XXXXXX); else ef=$(mktemp "\${TMPDIR:-/tmp}/.e.XXXXXX"); fi`,
    `chmod 600 "$ef"`,
    `cat > "$ef"`,
    `trap 'rm -f "$ef"' EXIT`,
    `qef=$(printf '%s' "$ef" | sed "s/'/'\\\\''/g")`,
    `tmux new-session -d -x 200 -y 50 -s ${shellQuotePosix(session)} -c ${shellQuotePosix(cwd)} "${paneArg}"`,
    `trap - EXIT`,
  ].join("\n");
}
