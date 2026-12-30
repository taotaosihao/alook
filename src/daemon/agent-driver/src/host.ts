import { ClaudeSshTuiDriver } from "./adapters/claude-ssh-tui/index.js";
import type { RuntimeReasoningCatalog } from "./contract.js";

/** Stable host-integration boundary for daemon/runtime embedders. */
export type * from "./public-contract.js";
export { createAgentDriverSdk as createBuiltinAgentDriverSdk } from "./sdk.js";
export { createDefaultAgentDriverHost } from "./host/default-host.js";
export {
  readBuiltinProviderQuota,
  supportsBuiltinQuotaPolling,
  UNAUTHORIZED_QUOTA_BACKOFF_MS,
  type BuiltinProviderQuotaReader,
} from "./provider-quota.js";
export { planStateDirectory } from "./internal/cli-transport.js";
export { scrubDriverErrorMessage as scrubAgentDriverDiagnosticText } from "./internal/errors.js";
export { resolveHomebrewCaskUpdate, detectInstallMethod, detectRuntimeInstallInfo, type RuntimeInstallInfo } from "./sdk.js";
export type {
  AgentDriverHost,
  CreateAgentDriverSdkOptions,
  DefaultAgentDriverHostOptions,
  DeliveryBatchPreparationContext,
  PrepareExecutionInput,
  PrepareExecutionResult,
  PreparedExecutionResource,
  RawOutputEvent,
} from "./contract.js";
export {
  assertSafeRemoteCommand, assertSafeRemotePath, assertSafeSshTarget, assertSafeTmuxSession,
  isDeniedEnvName, isValidEnvName,
  type ClaudeSshTuiAutoAcceptMode, type ClaudeSshTuiConfig, type ClaudeSshTuiPermissionMode,
} from "./adapters/claude-ssh-tui/index.js";
export {
  createSshFileBridge, extractOutboundFileMarkers, MAX_SSH_ATTACHMENT_BYTES, MAX_SSH_CHUNK_BYTES,
  MAX_SSH_ATTACHMENTS_PER_TURN, resolveWorkspaceRelativePath, sanitizeAttachmentFilename,
  type SshFileBridge, type WorkspaceFileChunk, type WorkspaceFileStat,
} from "./adapters/claude-ssh-tui/ssh-files.js";
export {
  readSshTuiScreen,
  sendSshTuiInput,
  type SendTerminalInputOptions,
  type SshTuiScreenSource,
  type TmuxInputKey,
} from "./adapters/claude-ssh-tui/terminal-screen.js";

export function probeSshTuiHost(binding?: {
  readonly sshTarget: string;
  readonly sshConfigPath?: string;
  readonly controlDir?: string;
  readonly command?: string;
}): Promise<{
  status: "healthy" | "unhealthy";
  version?: string;
  lastError?: string;
  reasoning?: RuntimeReasoningCatalog;
}> {
  return new ClaudeSshTuiDriver({ probeConfig: binding }).probe();
}
