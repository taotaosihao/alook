import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { PHONE_TOOL_TUNNEL_TIMEOUT_MS, type PhoneToolCommand } from "@alook/shared";

const MAX_REPLY_BYTES = 8 * 1024 * 1024;

export const macControlSocket = () => join(homedir(), ".alook", "screen-control", "control.sock");

export function callMacControl(
  command: Pick<PhoneToolCommand, "tool" | "arguments" | "callId">,
  path = macControlSocket(),
  timeoutMs = PHONE_TOOL_TUNNEL_TIMEOUT_MS - 2_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let sent = false;
    const socket = connect(path);
    const finish = (result: Record<string, unknown>) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ error: "result_unknown" }), timeoutMs);
    socket.on("connect", () => {
      sent = true;
      socket.write(`${JSON.stringify({ tool: command.tool, arguments: command.arguments ?? {}, callId: command.callId })}\n`);
    });
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_REPLY_BYTES) return finish({ error: "reply_too_large" });
      chunks.push(chunk);
      if (chunk.at(-1) !== 10) return;
      try {
        const reply: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        finish(reply && typeof reply === "object" && !Array.isArray(reply) ? reply as Record<string, unknown> : { error: "invalid_reply" });
      } catch {
        finish({ error: "invalid_reply" });
      }
    });
    socket.on("error", () => finish({ error: sent ? "result_unknown" : "desktop_app_closed" }));
    socket.on("close", () => finish({ error: sent ? "result_unknown" : "desktop_app_closed" }));
  });
}
