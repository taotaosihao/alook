import {
  BUILTIN_BACKEND_IDS,
  createAgentDriverSdk,
  getBuiltinBackendCapabilities,
  type BackendCapabilities,
  type BackendProbe,
  type BuiltinBackendId,
} from "@alook/agent-driver";
import { probeSshTuiHost } from "@alook/agent-driver/host";
import { loadSshTuiBotBindings } from "../ssh-tui/config-store.js";

export type RuntimeId = BuiltinBackendId;

export interface AgentBackend {
  readonly id: RuntimeId;
  readonly capabilities: BackendCapabilities;
  probe(): Promise<BackendProbe<BackendCapabilities>>;
  discoverModels(): Promise<BackendProbe<BackendCapabilities>>;
}

export function getDriver(runtimeId: string): AgentBackend {
  if (!(BUILTIN_BACKEND_IDS as readonly string[]).includes(runtimeId)) {
    throw new Error(`Unknown runtime: ${runtimeId}. Available: ${BUILTIN_BACKEND_IDS.join(", ")}`);
  }
  const id = runtimeId as RuntimeId;
  const capabilities = getBuiltinBackendCapabilities(id);
  if (id === "claude-ssh-tui") {
    const probeSsh = async (): Promise<BackendProbe<BackendCapabilities>> => {
      const bindings = loadSshTuiBotBindings();
      const first = bindings.values().next().value;
      const result = await probeSshTuiHost(first);
      return result.status === "healthy"
        ? { status: "healthy", version: result.version, reasoning: result.reasoning, capabilities }
        : {
            status: "unhealthy",
            capabilities,
            error: {
              category: "configuration",
              code: result.lastError ?? "ssh_tui_not_configured",
              message: result.lastError ?? "ssh_tui_not_configured",
              retryable: false,
            },
          };
    };
    return {
      id,
      capabilities,
      probe: probeSsh,
      discoverModels: probeSsh,
    };
  }
  return {
    id,
    capabilities,
    probe: () => createAgentDriverSdk().probe({ backend: id, includeModels: false }),
    discoverModels: () => createAgentDriverSdk().probe({ backend: id }),
  };
}

export function listRuntimeIds(): RuntimeId[] {
  return [...BUILTIN_BACKEND_IDS];
}
