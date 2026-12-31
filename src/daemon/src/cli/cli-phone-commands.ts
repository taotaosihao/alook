import { sanitizeChildEnv } from "@alook/shared/child-env";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Command } from "commander";
import { silentCommand } from "./command-helpers.js";
import { CliError, getApi, printEnvelope } from "./cli-runtime.js";

const execute = promisify(execFile);

async function adb(...args: string[]) {
  const serial = process.env.ALOOK_PHONE_SERIAL;
  if (!serial || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(serial)) {
    throw new CliError("Set ALOOK_PHONE_SERIAL to one authorized Android device.");
  }
  try {
    const { stdout } = await execute(process.env.ALOOK_ADB || "adb", ["-s", serial, ...args], {
      env: sanitizeChildEnv(process.env),
      encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 10000, killSignal: "SIGKILL",
    });
    return stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CliError("Install adb or set ALOOK_ADB.");
    throw new CliError("ADB failed. Check device connection and authorization.", args[1] === "input" ? "Input outcome unknown. Inspect before retrying." : undefined);
  }
}

export async function chooseScreenMachine(api: Pick<ReturnType<typeof getApi>, "phoneTargets">, requested?: string): Promise<string> {
  const chosen = requested?.trim();
  if (chosen) return chosen;
  if (!api.phoneTargets) throw new CliError("Screen control is unavailable.");
  const { machines } = await api.phoneTargets();
  const online = machines.filter((machine) => machine.status === "online");
  const candidates = online.length > 0 ? online : machines;
  if (candidates.length === 1) return candidates[0]!.id;
  if (candidates.length === 0) throw new CliError("No Android phones or Macs are authorized for this bot. Enable device access in bot settings.");
  throw new CliError("Several devices are authorized — pass --machine <id> (see alook phone devices).");
}

export function registerPhoneCommands(program: Command) {
  const phone = silentCommand(program, "phone", "local Android via adb (requires ALOOK_PHONE_SERIAL)");
  silentCommand(phone, "status", "read Android display size").action(async () => {
    const sizes = (await adb("shell", "wm", "size")).toString().matchAll(/(?:Physical|Override) size: (\d+)x(\d+)/g);
    const size = Array.from(sizes).at(-1);
    if (!size) throw new CliError("Android display size unavailable.");
    printEnvelope({ success: { width: Number(size[1]), height: Number(size[2]) } });
  });
  silentCommand(phone, "screenshot <file>", "save a private PNG").option("--overwrite", "replace an existing screenshot").action(async (file: string, options: { overwrite?: boolean }) => {
    const png = await adb("exec-out", "screencap", "-p");
    if (png.length < 45 || !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
        !png.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) {
      throw new CliError("No complete PNG returned.");
    }
    const path = resolve(file);
    await writeFile(path, png, { flag: options.overwrite ? "w" : "wx", mode: 0o600 });
    printEnvelope({ success: { path, width: png.readUInt32BE(16), height: png.readUInt32BE(20) } });
  });
  async function input(...args: string[]) {
    await adb("shell", "input", ...args);
    printEnvelope({ success: { dispatched: true } });
  }
  function gesture(action: string, ...coords: string[]) {
    if (!coords.every(v => /^\d{1,5}$/.test(v))) throw new CliError("Use nonnegative integer pixel coordinates up to 99999.");
    return input(action, ...coords);
  }
  silentCommand(phone, "tap <x> <y>", "tap a pixel").action((x, y) => gesture("tap", x, y));
  silentCommand(phone, "swipe <x1> <y1> <x2> <y2>", "swipe between pixels")
    .action((x1, y1, x2, y2) => gesture("swipe", x1, y1, x2, y2));
  silentCommand(phone, "back", "send Android Back").action(() => input("keyevent", "4"));
  silentCommand(phone, "home", "send Android Home").action(() => input("keyevent", "3"));

  silentCommand(phone, "devices", "list Android phones and Macs this bot is allowed to control").action(async () => {
    const api = getApi();
    if (!api.phoneTargets) throw new CliError("Remote phone control is unavailable.");
    const data = await api.phoneTargets();
    printEnvelope({ success: data });
  });

  silentCommand(phone, "call <tool>", "invoke one structured screen tool on an allowed Android phone or Mac")
    .option("--machine <id>", "target machine id (auto-selected if only one is authorized)")
    .option("--args <json>", "JSON object of tool arguments")
    .option("--call-id <id>", "optional call id")
    .option("--unattended", "run on virtual display when supported")
    .addHelpText(
      "after",
      [
        "",
        "Tools on Android (arguments after the name, optional ones in brackets):",
        "  Screen    screen_read [ocr], screenshot package, app_start package, click id, tap_point x y width height description package,",
        "            input text [id] [append] [submit], scroll id direction, swipe x1 y1 x2 y2, screen_key key, back, wait text|resource",
        "  Apps      app_list [query], app_info package, app_open_link uri [package], share_to_app package [text] [paths], app_guide package, app_note package text",
        "  Messages  notification_read package, notification_reply package key text, notification_open package key, notification_dismiss package key",
        "  Files     file_list, file_search query, file_read path, file_write path text, file_move path dest, file_delete path",
        "  Browser   browser_open url, browser_read, browser_click id, browser_type id text, browser_scroll direction",
        "  Phone     status, battery, device_status, media_control action, alarm_set hour minute [label], volume_set stream level, system_panel panel",
        "  Calls     call_apps: what the owner's call assistant does by default in each app",
        "            call_app_set app [mode: listen|talk] [look] [language: zh|en] [goal] [facts] [rules] [on]: change it; the owner confirms on the phone",
        "",
        "During a call of the owner, use --unattended so that the call stays in front.",
        "",
        "Example:",
        "  alook phone call call_app_set --args '{\"app\":\"com.whatsapp\",\"language\":\"en\"}'",
      ].join("\n"),
    )
    .action(async (tool: string, options: { machine?: string; args?: string; callId?: string; unattended?: boolean }) => {
      const api = getApi();
      if (!api.phoneToolCall || !api.phoneTargets) throw new CliError("Remote phone control is unavailable.");
      const machineId = await chooseScreenMachine(api, options.machine);
      let parsedArgs: Record<string, unknown> | undefined;
      if (options.args !== undefined) {
        let raw: unknown;
        try {
          raw = JSON.parse(options.args);
        } catch {
          throw new CliError("--args must be a valid JSON object.");
        }
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new CliError("--args must be a JSON object.");
        }
        parsedArgs = raw as Record<string, unknown>;
      }
      const data = await api.phoneToolCall({
        machineId,
        tool,
        ...(parsedArgs ? { arguments: parsedArgs } : {}),
        ...(options.callId ? { callId: options.callId } : {}),
        ...(options.unattended ? { unattended: true } : {}),
      });
      printEnvelope({ success: data });
    });
}
