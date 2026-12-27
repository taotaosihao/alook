import { randomUUID } from "node:crypto";
import {
  createBuiltinAgentDriverSdk,
  createSshFileBridge,
  type AgentDriverHost,
  type AgentMessage,
  type DeliveryBatchPreparationContext,
} from "@alook/agent-driver/host";
import type { BuiltinBackendSpecs } from "@alook/agent-driver";
import type { Logger } from "../logger.js";
import type { HostLaunchContext } from "../manager/host-context.js";
import type { DaemonAgentSession } from "../manager/manager-trace-types.js";
import { runtimeModelName, type RuntimeConfig } from "../runtime-config.js";
import { SshTuiBotRelay, wrapSessionWithSshTuiRelay } from "./bot-relay.js";
import { toClaudeSshTuiConfig, type SshTuiBotBinding } from "./config-store.js";
import type { PiiTextFilter } from "./message-sanitizer.js";

function createIsolatedSshTuiHost(
  onRawLine?: (line: string) => void,
  onRawStderr?: (text: string) => void,
  prepareDeliveryBatch?: (
    messages: readonly AgentMessage[],
    context?: DeliveryBatchPreparationContext,
  ) => Promise<readonly AgentMessage[]>,
): AgentDriverHost {
  return {
    async prepareExecution() {
      return {
        ok: true,
        resource: {
          executablePath: "ssh",
          environmentLayers: {
            base: {},
            hostStatic: {},
            identityProtected: {},
            platformProtected: {},
            runtimeProtected: {},
            networkProtected: {},
            credentialSensitive: {},
          },
          async release() {},
        },
      };
    },
    async prepareDeliveryBatch(messages, context) {
      return prepareDeliveryBatch ? prepareDeliveryBatch(messages, context) : messages;
    },
    createId: () => randomUUID(),
    now: () => Date.now(),
    onRawOutput(event) {
      if (event.stream === "stdout") onRawLine?.(event.text);
      else onRawStderr?.(event.text);
    },
  };
}

export interface OpenSshTuiSessionParams {
  readonly ctx: HostLaunchContext;
  readonly runtimeConfig: RuntimeConfig;
  readonly binding: SshTuiBotBinding;
  readonly serverUrl?: string;
  readonly onRawLine?: (line: string) => void;
  readonly onRawStderr?: (text: string) => void;
  readonly prepareDeliveryBatch?: (
    messages: readonly AgentMessage[],
    context?: DeliveryBatchPreparationContext,
  ) => Promise<readonly AgentMessage[]>;
  readonly piiFilter?: PiiTextFilter;
  readonly log?: Logger;
  readonly fetchImpl?: typeof fetch;
}

export async function openSshTuiBotSession(params: OpenSshTuiSessionParams): Promise<DaemonAgentSession> {
  const { ctx, runtimeConfig, binding } = params;
  const serverUrl = params.serverUrl ?? ctx.config.serverUrl ?? process.env.ALOOK_SERVER_URL ?? "";
  const runnerKey = ctx.credentialProxy?.runnerKey ?? "";
  const sdk = createBuiltinAgentDriverSdk({
    host: createIsolatedSshTuiHost(params.onRawLine, params.onRawStderr, params.prepareDeliveryBatch),
  });
  const driverConfig = toClaudeSshTuiConfig(binding, {
    model: runtimeModelName(runtimeConfig),
    reasoningEffort: runtimeConfig.reasoningEffort,
  });
  const opened = await sdk.open({
    backend: "claude-ssh-tui",
    launch: {
      workingDirectory: ctx.workingDirectory,
      instructions: { format: "markdown", content: "" },
      resumeSessionId: ctx.config.sessionId,
      launchId: ctx.launchId ?? ctx.agentId,
    },
    config: driverConfig,
  });
  if (!opened.ok) {
    throw Object.assign(new Error(opened.error.message), { code: opened.error.code });
  }
  const mentionTokens = [
    ...(binding.mentionHandles ?? []),
    ...(ctx.config.agentHandle ? [ctx.config.agentHandle] : []),
    ...(ctx.config.agentName ? [ctx.config.agentName] : []),
  ];
  const fileBridge = createSshFileBridge({
    sshTarget: binding.sshTarget,
    remoteCwd: binding.remoteCwd,
    sshConfigPath: binding.sshConfigPath,
    controlDir: binding.controlDir,
  });
  const relay = new SshTuiBotRelay({
    serverUrl,
    runnerKey,
    agentId: ctx.agentId,
    fetchImpl: params.fetchImpl,
    piiFilter: params.piiFilter,
    requireMention: binding.requireMention,
    mentionTokens,
    fileBridge,
    log: params.log,
  });
  return wrapSessionWithSshTuiRelay(opened.session as never, relay) as unknown as DaemonAgentSession & {
    readonly backend: keyof BuiltinBackendSpecs;
  };
}
