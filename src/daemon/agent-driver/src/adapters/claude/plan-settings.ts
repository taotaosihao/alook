import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** How the user signs in and which model they use. Everything else in the file could loosen plan mode. */
const KEPT = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "forceLoginMethod", "forceLoginOrgUUID", "model", "modelOverrides", "effortLevel"];

interface ClaudePlanSettings {
  readonly settings: Record<string, unknown>;
  readonly environment: Record<string, string>;
}

export function readClaudePlanSettings(env: NodeJS.ProcessEnv): ClaudePlanSettings {
  const directory = env.CLAUDE_CONFIG_DIR?.trim() || path.join(env.HOME || env.USERPROFILE || os.homedir(), ".claude");
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return { settings: {}, environment: {} };
  }
  const environment = saved?.env && typeof saved.env === "object" ? Object.entries(saved.env).filter((entry): entry is [string, string] => typeof entry[1] === "string") : [];
  return {
    settings: Object.fromEntries(KEPT.flatMap((key) => saved?.[key] === undefined ? [] : [[key, saved[key]]])),
    environment: Object.fromEntries(environment),
  };
}
