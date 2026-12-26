import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SpawnedProcessHandle } from "../../internal/adapter.js";
import { spawnAgentProcess } from "../../internal/kill-tree.js";
import { resolveSpawnSpec } from "../../internal/probe.js";
import { sdkWorkerMain } from "../../internal/sdk-worker-api.js";
import type { SdkWorkerHost } from "../../internal/sdk-worker-lane.js";
import { dshWorker } from "./worker.js";

export type DshSpawn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; shell: boolean },
) => SpawnedProcessHandle;

function bridgeSource(): string {
  return `const worker = ${dshWorker.toString()};
const main = ${sdkWorkerMain.toString()};
export const name = "alook-dsh-bridge";
export function apply(ctx) {
  const write = process.stdout.write.bind(process.stdout);
  void main((init, emit) => worker(ctx, init, emit)).then(() => write('{"ready":true}\\n'));
}
`;
}

// The acp profile supplies the native core. Its protocol plugin is turned off for this process only; no user file changes.
const PATCH_ROWS = [
  { id: "acp", disabled: true },
  { id: "session-log-deepseek", name: "@deepseek-ai/dsh-session-log-deepseek", config: { enabled: false } },
];

let starts: Promise<void> = Promise.resolve();

// dsh releases before 0.3 rewrite their shared profile on every start, so a second start may read half a file.
export async function acquireDshStart(): Promise<() => void> {
  const previous = starts;
  let release!: () => void;
  starts = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  return release;
}

export function createDshHost(
  options: { readonly command?: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly onSettled: () => void },
  spawn: DshSpawn = spawnAgentProcess,
): SdkWorkerHost {
  return {
    awaitReady: true,
    onSettled: options.onSettled,
    spawn(directory) {
      const bridge = join(directory, "bridge.mjs");
      const patch = join(directory, "patch.json");
      writeFileSync(bridge, bridgeSource(), { mode: 0o600 });
      writeFileSync(patch, JSON.stringify([
        ...PATCH_ROWS,
        { insert: [{ id: "alook-dsh-bridge", name: pathToFileURL(bridge).href }] },
      ]), { mode: 0o600 });
      const spec = resolveSpawnSpec("dsh", ["--profile", "acp", "--patch", patch], options.command);
      return spawn(spec.command, spec.args, { cwd: options.cwd, env: options.env, shell: spec.shell });
    },
  };
}
