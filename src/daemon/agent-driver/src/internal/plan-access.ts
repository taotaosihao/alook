import * as path from "node:path";

const LOGIN_KEYS = new Set([
  "SSH_AUTH_SOCK", "SSH_ASKPASS", "GIT_ASKPASS",
  "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GITHUB_PAT", "GITLAB_TOKEN", "GL_TOKEN",
  "NPM_TOKEN", "NODE_AUTH_TOKEN",
]);

/** Takes away the logins a command could use to push code or post something. Reading stays possible. */
export function removeWriteLogins(env: NodeJS.ProcessEnv, stateDir: string, envPrefix: string): void {
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (LOGIN_KEYS.has(name) || name.startsWith("GIT_CONFIG_") || name.startsWith(`${envPrefix}_`)) delete env[key];
  }
  Object.assign(env, {
    // An empty helper clears the ones from the user's Git settings. dsh drops variables with KEY in their name, so not GIT_CONFIG_KEY_0.
    GIT_CONFIG_PARAMETERS: "'credential.helper='",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "ssh -F none -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=none",
    GH_CONFIG_DIR: path.join(stateDir, "no-github-login"),
  });
}
