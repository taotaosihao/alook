import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createBuiltinAgentDriverSdk, planStateDirectory } from "@alook/agent-driver/host";
import { readPathEnv, sanitizeChildEnv } from "@alook/shared/child-env";
import type { DaemonAgentSession } from "../manager/index.js";
import { toAgentBackendSelection, type RuntimeConfig } from "../runtime-config.js";

/** A session that may look at everything and change nothing. It gets no login of Alook, unlike every other session. */
export async function openMeetingSession(input: { directory: string; instructions: string; runtimeConfig: RuntimeConfig; onStderr?: (text: string) => void }): Promise<DaemonAgentSession> {
  const { backend, config } = toAgentBackendSelection(input.runtimeConfig);
  const launchId = `meeting-${randomUUID()}`;
  const sdk = createBuiltinAgentDriverSdk({
    host: {
      prepareExecution: async () => ({
        ok: true,
        resource: {
          executablePath: process.execPath,
          environmentLayers: {
            base: sanitizeChildEnv(process.env), hostStatic: {}, identityProtected: {}, platformProtected: {}, runtimeProtected: {},
            networkProtected: { PATH: readPathEnv(process.env) }, credentialSensitive: {},
          },
          release: () => rm(planStateDirectory(launchId), { recursive: true, force: true }),
        },
      }),
      onRawOutput: ({ stream, text }) => { if (stream === "stderr") input.onStderr?.(text); },
      now: () => Date.now(),
      createId: () => randomUUID(),
    },
  });
  const opened = await sdk.open({
    backend,
    launch: { workingDirectory: input.directory, instructions: { format: "markdown", content: input.instructions }, launchId, access: "plan" },
    config: config as never,
  });
  if (!opened.ok) throw Object.assign(new Error(opened.error.message), { code: opened.error.code });
  return opened.session;
}
