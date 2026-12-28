import { readSshTuiScreen } from "@alook/agent-driver/host";
import { TERMINAL_PREVIEW_MAX_CHARS, type TerminalPreviewResponse } from "@alook/shared";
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

/** Shows the owner what an SSH TUI bot has on its tmux screen. */
export class SshTuiTerminals {
  private readonly sharedLaunches = new Map<string, string>();

  constructor(
    private readonly bindingFor: (agentId: string) => SshTuiBotBinding | undefined,
    private readonly readScreen: typeof readSshTuiScreen = readSshTuiScreen,
  ) {}

  /** A bot with one session for all chats names it after its launch, which changes. */
  sharedOpened(agentId: string, launchId: string): void {
    this.sharedLaunches.set(agentId, launchId);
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
}
