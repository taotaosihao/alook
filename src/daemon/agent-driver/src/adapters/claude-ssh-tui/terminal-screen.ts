import { neutralTmuxSessionName } from "./config.js";
import { createSshTransport, type SshTransport } from "./ssh-transport.js";
import { RemoteTmuxController } from "./tmux-controller.js";

export interface SshTuiScreenSource {
  readonly sshTarget: string;
  readonly sshConfigPath?: string;
  readonly controlDir?: string;
  readonly remoteTmuxSession?: string;
}

/** Reads the screen of the session that a launch with `launchId` runs in, without touching it. */
export function readSshTuiScreen(
  source: SshTuiScreenSource,
  launchId: string,
  transport: SshTransport = createSshTransport(source),
): Promise<string | null> {
  return new RemoteTmuxController(transport).captureScreen(source.remoteTmuxSession?.trim() || neutralTmuxSessionName(launchId));
}
