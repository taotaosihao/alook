import { expect, it, vi } from "vitest";
import { neutralTmuxSessionName } from "./config.js";
import type { SshTransport } from "./ssh-transport.js";
import { readSshTuiScreen } from "./terminal-screen.js";

function transport(code: number, stdout = "", stderr = "") {
  const exec = vi.fn(async (_command: string) => ({ code, signal: null, stdout, stderr }));
  return { exec, ssh: { exec } as unknown as SshTransport };
}

it("reads the session of a launch, or the fixed session, and tells no session from a failure", async () => {
  const live = transport(0, "\u001b[1mhello\u001b[0m\n");
  await expect(readSshTuiScreen({ sshTarget: "dev" }, "bot:/team/dev", live.ssh)).resolves.toBe("\u001b[1mhello\u001b[0m\n");
  expect(live.exec.mock.calls[0]![0]).toContain(`-t '=${neutralTmuxSessionName("bot:/team/dev")}'`);
  await readSshTuiScreen({ sshTarget: "dev", remoteTmuxSession: "main" }, "bot", live.ssh);
  expect(live.exec.mock.calls[1]![0]).toContain("-t '=main'");
  await expect(readSshTuiScreen({ sshTarget: "dev" }, "bot", transport(3).ssh)).resolves.toBeNull();
  await expect(readSshTuiScreen({ sshTarget: "dev" }, "bot", transport(255, "", "no route").ssh)).rejects.toThrow("no route");
});
