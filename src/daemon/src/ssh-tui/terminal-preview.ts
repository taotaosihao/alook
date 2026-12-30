import { createHash } from "node:crypto";
import {
  createSshFileBridge,
  readSshTuiScreen,
  sendSshTuiInput,
  type SendTerminalInputOptions,
  type SshFileBridge,
} from "@alook/agent-driver/host";
import {
  TERMINAL_FILE_CHUNK_MAX_BYTES,
  TERMINAL_FILE_INLINE_MAX_BYTES,
  TERMINAL_PREVIEW_MAX_CHARS,
  type TerminalFilesResponse,
  type TerminalInputResponse,
  type TerminalPreviewResponse,
} from "@alook/shared";
import { resolveBindingForChannel, resolveScopeKey, type SshTuiBotBinding } from "./config-store.js";

/** Names the launch, and with it the tmux session, of one chat. */
export function scopedLaunchId(agentId: string, scopeKey: string): string {
  return `${agentId}:${scopeKey}`;
}

function lastLines(screen: string): string {
  const text = screen.replace(/\n+$/, "");
  if (text.length <= TERMINAL_PREVIEW_MAX_CHARS) return text;
  const tail = text.slice(-TERMINAL_PREVIEW_MAX_CHARS);
  return tail.slice(tail.indexOf("\n") + 1);
}

export type UploadDeviceFileFn = (params: {
  readonly filename: string;
  readonly data: Buffer;
  readonly sha256: string;
}) => Promise<string>;

function classifyFileError(error: unknown): TerminalFilesResponse {
  const msg = error instanceof Error ? error.message : String(error);
  if (/outside remoteCwd|escapes remoteCwd/i.test(msg)) return { state: "outside_workspace" };
  if (/exceeds/i.test(msg)) return { state: "too_large" };
  if (/not found|failed \(41\)|file unavailable/i.test(msg)) return { state: "not_found" };
  return { state: "unreachable" };
}

/** Shows the owner what an SSH TUI bot has on its tmux screen and remote workspace. */
export class SshTuiTerminals {
  private readonly sharedLaunches = new Map<string, string>();

  constructor(
    private readonly bindingFor: (agentId: string) => SshTuiBotBinding | undefined,
    private readonly readScreen: typeof readSshTuiScreen = readSshTuiScreen,
    private readonly fileBridgeFactory: (binding: SshTuiBotBinding) => SshFileBridge = (binding) =>
      createSshFileBridge({
        sshTarget: binding.sshTarget,
        remoteCwd: binding.remoteCwd,
        sshConfigPath: binding.sshConfigPath,
        controlDir: binding.controlDir,
      }),
    private readonly sendToScreen: typeof sendSshTuiInput = sendSshTuiInput,
  ) {}

  /** A bot with one session for all chats names it after its launch, which changes. */
  sharedOpened(agentId: string, launchId: string): void {
    this.sharedLaunches.set(agentId, launchId);
  }

  private resolveBinding(agentId: string, channel: string): SshTuiBotBinding | undefined {
    const base = this.bindingFor(agentId);
    if (!base) return undefined;
    const scope = base.sessionScope ?? "channel";
    return scope === "shared" ? base : resolveBindingForChannel(base, channel);
  }

  async preview(agentId: string, channel: string): Promise<TerminalPreviewResponse> {
    const base = this.bindingFor(agentId);
    if (!base) return { state: "not_configured" };
    const scope = base.sessionScope ?? "channel";
    const shared = scope === "shared";
    try {
      const screen = await this.readScreen(
        shared ? base : resolveBindingForChannel(base, channel),
        shared ? this.sharedLaunches.get(agentId) ?? agentId : scopedLaunchId(agentId, resolveScopeKey(channel, scope)),
      );
      return screen === null ? { state: "idle" } : { state: "live", screen: lastLines(screen) };
    } catch {
      return { state: "unreachable" };
    }
  }

  async sendInput(
    agentId: string,
    channel: string,
    input: SendTerminalInputOptions,
  ): Promise<TerminalInputResponse> {
    const base = this.bindingFor(agentId);
    if (!base) return { state: "not_configured" };
    const scope = base.sessionScope ?? "channel";
    const shared = scope === "shared";
    try {
      const screen = await this.sendToScreen(
        shared ? base : resolveBindingForChannel(base, channel),
        shared ? this.sharedLaunches.get(agentId) ?? agentId : scopedLaunchId(agentId, resolveScopeKey(channel, scope)),
        input,
      );
      return screen === null ? { state: "idle" } : { state: "ok", screen: lastLines(screen) };
    } catch {
      return { state: "unreachable" };
    }
  }

  async listFiles(agentId: string, channel: string, subPath?: string): Promise<TerminalFilesResponse> {
    const binding = this.resolveBinding(agentId, channel);
    if (!binding) return { state: "not_configured" };
    const bridge = this.fileBridgeFactory(binding);
    if (!bridge.listWorkspace) return { state: "unreachable" };
    try {
      const listing = await bridge.listWorkspace(subPath);
      return {
        state: "list",
        rootPath: listing.rootPath,
        currentPath: listing.currentPath,
        entries: [...listing.entries],
      };
    } catch (error) {
      return classifyFileError(error);
    }
  }

  async readFile(
    agentId: string,
    channel: string,
    requestedPath: string,
    uploadDeviceFile?: UploadDeviceFileFn,
  ): Promise<TerminalFilesResponse> {
    const binding = this.resolveBinding(agentId, channel);
    if (!binding) return { state: "not_configured" };
    const bridge = this.fileBridgeFactory(binding);
    try {
      const pulled = await bridge.pullFromWorkspace(requestedPath);
      if (pulled.data.byteLength <= TERMINAL_FILE_INLINE_MAX_BYTES) {
        return {
          state: "file",
          filename: pulled.filename,
          contentType: pulled.contentType,
          size: pulled.data.byteLength,
          dataBase64: pulled.data.toString("base64"),
        };
      }
      if (!uploadDeviceFile) {
        return { state: "too_large" };
      }
      const sha256 = createHash("sha256").update(pulled.data).digest("hex");
      const fileId = await uploadDeviceFile({
        filename: pulled.filename,
        data: pulled.data,
        sha256,
      });
      return {
        state: "device_file",
        fileId,
        filename: pulled.filename,
        contentType: pulled.contentType,
        size: pulled.data.byteLength,
      };
    } catch (error) {
      return classifyFileError(error);
    }
  }

  async statFile(agentId: string, channel: string, requestedPath: string): Promise<TerminalFilesResponse> {
    const binding = this.resolveBinding(agentId, channel);
    if (!binding) return { state: "not_configured" };
    const bridge = this.fileBridgeFactory(binding);
    if (!bridge.statWorkspaceFile) return { state: "unreachable" };
    try {
      const stat = await bridge.statWorkspaceFile(requestedPath);
      return {
        state: "stat",
        filename: stat.filename,
        contentType: stat.contentType,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        etag: stat.etag,
      };
    } catch (error) {
      return classifyFileError(error);
    }
  }

  async readFileChunk(
    agentId: string,
    channel: string,
    requestedPath: string,
    offset: number,
    length: number = TERMINAL_FILE_CHUNK_MAX_BYTES,
  ): Promise<TerminalFilesResponse> {
    const binding = this.resolveBinding(agentId, channel);
    if (!binding) return { state: "not_configured" };
    const bridge = this.fileBridgeFactory(binding);
    if (!bridge.readWorkspaceChunk) return { state: "unreachable" };
    try {
      const chunk = await bridge.readWorkspaceChunk(requestedPath, offset, length);
      return {
        state: "chunk",
        offset: chunk.offset,
        length: chunk.length,
        totalSize: chunk.totalSize,
        mtimeMs: chunk.mtimeMs,
        dataBase64: chunk.data.toString("base64"),
      };
    } catch (error) {
      return classifyFileError(error);
    }
  }
}
