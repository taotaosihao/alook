import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { remoteStartup, daemonAutostartChange, daemonAutostartStatus, daemonAutostartRun, AUTOSTART_LAUNCHER_ENV } from "./daemon-autostart";
import { autostartRegistrationPath, type AutostartHost } from "./daemon-autostart-platform";
import { writeCredentialFile, credentialFilePathByMachineId } from "./daemon-state";
import { readDaemonVersion } from "../version";

const lifecycle = vi.hoisted(() => ({ list: vi.fn(), start: vi.fn() }));
vi.mock("./daemon-start", () => ({ daemonList: lifecycle.list, daemonStartById: lifecycle.start }));
let home: string;
let baseDir: string;
const id = "cm_autostart_fixture_1234";
function pair(machineId = id, directory = baseDir) {
  writeCredentialFile(credentialFilePathByMachineId(directory, machineId), { schemaVersion: 1, credential: "cmk_startup_secret_not_in_service", machineId, ownerUserId: "owner_fixture", serverUrl: "http://localhost:3000", wsUrl: "ws://localhost:8789/api/ws/community-daemon", daemonVersion: readDaemonVersion() });
}
function host(platform: NodeJS.Platform = "linux", systemd = false) {
  const loaded = new Set<string>();
  const enabled = new Map<string, boolean>();
  const exec = vi.fn<AutostartHost["exec"]>((file, args) => {
    if (file === "systemctl") {
      if (args.includes("show-environment")) return { status: systemd ? 0 : 1, stdout: "", stderr: "" };
      if (args.includes("--property=LoadState")) return { status: 0, stdout: "loaded", stderr: "" };
      if (args.includes("enable")) enabled.set(args.at(-1)!, true);
      if (args.includes("disable")) enabled.set(args.at(-1)!, false);
      if (args.includes("is-enabled")) return { status: enabled.get(args.at(-1)!) ? 0 : 1, stdout: enabled.get(args.at(-1)!) ? "enabled\n" : "disabled\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    }
    const label = args.at(-1)!.split("/").at(-1)!;
    if (args[0] === "bootstrap") loaded.add(path.basename(args.at(-1)!, ".plist"));
    if (args[0] === "bootout") loaded.delete(label);
    if (args[0] === "enable") enabled.set(label, true);
    if (args[0] === "disable") enabled.set(label, false);
    if (args[0] === "print") return { status: loaded.has(label) ? 0 : 113, stdout: loaded.has(label) ? `path = ${path.join(home, "Library", "LaunchAgents", `${label}.plist`)}\n` : "", stderr: "" };
    if (args[0] === "print-disabled") return { status: 0, stdout: [...enabled].map(([name, value]) => `"${name}" => ${value ? "enabled" : "disabled"}`).join("\n"), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  });
  const value: AutostartHost = { platform, home, uid: 501, env: { PATH: process.env.PATH, [AUTOSTART_LAUNCHER_ENV]: JSON.stringify({ file: process.execPath, args: ["/application/Alook CLI.js", "daemon"], cwd: home }), ALOOK_MACHINE_KEY: "do_not_copy_me" }, exec };
  return { ...value, exec };
}
function config(directory = baseDir, machineId = id) { return JSON.parse(fs.readFileSync(path.join(directory, "daemons", machineId, "autostart.json"), "utf8")); }

beforeEach(() => { home = fs.mkdtempSync(path.join(tmpdir(), "alook-startup-")); baseDir = path.join(home, "data path with spaces"); lifecycle.list.mockReset().mockReturnValue([]); lifecycle.start.mockReset().mockResolvedValue(undefined); pair(); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

describe("built-in daemon startup", () => {
  it("limits remote startup to the paired Linux machine and saved owner", () => {
    const machine = host("linux", true);
    const dir = path.join(baseDir, "daemons", id);
    const command = { type: "machine:autostart", action: "install", machineId: id, requestId: crypto.randomUUID(), ownerUserId: "owner_fixture" } as const;
    expect(() => remoteStartup(command, "other", "owner_fixture", dir, machine)).toThrow();
    expect(() => remoteStartup(command, id, "other", dir, machine)).toThrow();
    expect(() => remoteStartup({ ...command, ownerUserId: "other" }, id, "other", dir, machine)).toThrow();
    expect(() => remoteStartup(command, id, "owner_fixture", dir, host("darwin"))).toThrow();
    expect(machine.exec).not.toHaveBeenCalled();
    for (const action of ["install", "disable", "enable", "uninstall"] as const) {
      const status = remoteStartup({ ...command, action }, id, "owner_fixture", dir, machine);
      expect(status.enabled).toBe(action === "enable" || action === "install");
      expect(remoteStartup({ ...command, action: "status" }, id, "owner_fixture", dir, machine)).toEqual(status);
    }
  });
  it("returns success for public startup help and failure for invalid machine identity", async () => {
    const { main } = await import("./index");
    const output: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation(chunk => { output.push(String(chunk)); return true; });
    try {
      expect(await main(["daemon", "autostart", "--help"])).toBe(0);
      expect(output.join("")).toContain("install Alook startup");
      output.length = 0;
      expect(await main(["daemon", "autostart", "status", "--id", "../invalid"])).toBe(1);
      expect(JSON.parse(output.join("")).error).toContain("machine identity");
    } finally { write.mockRestore(); }
  });

  it.each([["darwin", false], ["linux", true], ["linux", false]] as const)("persists installation, switch and uninstall using %s/systemd=%s", (platform, systemd) => {
    const machine = host(platform, systemd);
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ installed: false, enabled: false });
    expect(daemonAutostartChange({ id, baseDir }, "install", machine)).toMatchObject({ installed: true, enabled: true, issue: null });
    const registration = autostartRegistrationPath(config(), machine);
    expect(fs.readFileSync(registration, "utf8")).not.toContain("cmk_startup_secret");
    expect(fs.readFileSync(registration, "utf8")).not.toContain("do_not_copy_me");
    expect(daemonAutostartChange({ id, baseDir }, "disable", machine)).toMatchObject({ installed: true, enabled: false });
    expect(daemonAutostartChange({ id, baseDir }, "enable", machine)).toMatchObject({ installed: true, enabled: true });
    expect(daemonAutostartChange({ id, baseDir }, "uninstall", machine)).toMatchObject({ installed: false, enabled: false });
    expect(fs.existsSync(registration)).toBe(false);
    expect(daemonAutostartChange({ id, baseDir }, "uninstall", machine).installed).toBe(false);
    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(machine.exec.mock.calls.some(([file, args]) => file === "systemctl" && args.includes("stop"))).toBe(false);
  });
  it("also accepts the boolean launchctl print-disabled format", () => {
    const machine = host("darwin");
    const original = machine.exec.getMockImplementation()!;
    machine.exec.mockImplementation((file, args) => {
      const result = original(file, args);
      return args[0] === "print-disabled" ? { ...result, stdout: result.stdout.replaceAll("=> enabled", "=> false").replaceAll("=> disabled", "=> true") } : result;
    });
    expect(daemonAutostartChange({ id, baseDir }, "install", machine).enabled).toBe(true);
    expect(daemonAutostartChange({ id, baseDir }, "disable", machine).enabled).toBe(false);
  });
  it("keeps machines and data directories independent", () => {
    const other = "cm_autostart_other_1234"; pair(other);
    const secondDir = path.join(home, "second"); pair(id, secondDir);
    const machine = host();
    daemonAutostartChange({ id, baseDir }, "install", machine);
    daemonAutostartChange({ id: other, baseDir }, "install", machine);
    daemonAutostartChange({ id, baseDir: secondDir }, "install", machine);
    expect(config().registrationId).not.toBe(config(secondDir).registrationId);
    daemonAutostartChange({ id, baseDir }, "uninstall", machine);
    expect(daemonAutostartStatus({ id: other, baseDir }, machine).enabled).toBe(true);
    expect(daemonAutostartStatus({ id, baseDir: secondDir }, machine).enabled).toBe(true);
    expect(() => daemonAutostartChange({ baseDir }, "enable", machine)).toThrow(/--id/);
  });
  it("preserves unrelated startup entries and refuses symlinks", () => {
    const machine = host(); daemonAutostartChange({ id, baseDir }, "install", machine);
    const file = autostartRegistrationPath(config(), machine);
    fs.writeFileSync(file, "[Desktop Entry]\nName=Other\nExec=other\n");
    expect(() => daemonAutostartChange({ id, baseDir }, "install", machine)).toThrow(/unrelated/);
    expect(() => daemonAutostartChange({ id, baseDir }, "uninstall", machine)).toThrow(/unrelated/);
    expect(fs.readFileSync(file, "utf8")).toContain("Exec=other");
    fs.unlinkSync(file); const other = path.join(home, "other"); fs.writeFileSync(other, "keep"); fs.symlinkSync(other, file);
    expect(() => daemonAutostartChange({ id, baseDir }, "install", machine)).toThrow();
    expect(fs.readFileSync(other, "utf8")).toBe("keep");
  });
  it("uninstalls a missing plist but preserves loaded jobs from a different path", () => {
    const machine = host("darwin");
    daemonAutostartChange({ id, baseDir }, "install", machine);
    const previous = config();
    fs.unlinkSync(autostartRegistrationPath(previous, machine));
    expect(daemonAutostartChange({ id, baseDir }, "uninstall", machine).installed).toBe(false);
    expect(machine.exec.mock.calls.some(([, args]) => args[0] === "bootout")).toBe(true);
    daemonAutostartChange({ id, baseDir }, "install", machine);
    machine.exec.mockClear();
    const original = machine.exec.getMockImplementation()!;
    machine.exec.mockImplementation((file, args) => args[0] === "print" ? { status: 0, stdout: "path = /other/foreign.plist\n", stderr: "" } : original(file, args));
    expect(() => daemonAutostartChange({ id, baseDir }, "uninstall", machine)).toThrow(/unrelated loaded/);
    expect(() => daemonAutostartChange({ id, baseDir }, "enable", machine)).toThrow(/unrelated loaded/);
    expect(machine.exec.mock.calls.some(([, args]) => args[0] === "bootout")).toBe(false);
    machine.exec.mockImplementation((file, args) => args[0] === "print" ? { status: 113, stdout: "", stderr: "" } : original(file, args));
    expect(daemonAutostartChange({ id, baseDir }, "uninstall", machine).installed).toBe(false);
  });
  it("reports missing or changed OS registration and repairs it", () => {
    const machine = host(); daemonAutostartChange({ id, baseDir }, "install", machine);
    const file = autostartRegistrationPath(config(), machine); fs.unlinkSync(file);
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ installed: true, enabled: false, issue: expect.stringMatching(/missing/) });
    daemonAutostartChange({ id, baseDir }, "install", machine);
    fs.appendFileSync(file, "Hidden=true\n");
    expect(daemonAutostartStatus({ id, baseDir }, machine).issue).toMatch(/repair/);
    expect(daemonAutostartChange({ id, baseDir }, "install", machine).issue).toBeNull();
  });
  it("does not report a failed macOS bootstrap as enabled", () => {
    const machine = host("darwin"); const original = machine.exec.getMockImplementation()!;
    machine.exec.mockImplementation((file, args) => args[0] === "bootstrap" ? { status: 5, stdout: "", stderr: "registration unavailable" } : original(file, args));
    expect(() => daemonAutostartChange({ id, baseDir }, "install", machine)).toThrow(/registration unavailable/);
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ installed: true, enabled: false, issue: expect.stringMatching(/not registered/) });
  });
  it("preserves other startup files through install and uninstall", () => {
    const machine = host("darwin");
    const file = path.join(home, "Library", "LaunchAgents", "example.unrelated.plist");
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "unrelated producer fixture");
    daemonAutostartChange({ id, baseDir }, "install", machine);
    daemonAutostartChange({ id, baseDir }, "uninstall", machine);
    expect(fs.readFileSync(file, "utf8")).toBe("unrelated producer fixture");
  });
  it("accepts formatted plist and equivalent launchd paths", () => {
    const machine = host("darwin");
    daemonAutostartChange({ id, baseDir }, "install", machine);
    const file = autostartRegistrationPath(config(), machine);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll("><", ">\n  <"));
    const alias = path.join(home, "alias"); fs.symlinkSync(path.dirname(file), alias);
    const original = machine.exec.getMockImplementation()!;
    machine.exec.mockImplementation((command, args) => args[0] === "print" ? { status: 0, stdout: `path = ${path.join(alias, path.basename(file))}\n`, stderr: "" } : original(command, args));
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ enabled: true, issue: null });
  });
  it("saves explicit Codex opt-out and defaults to inheritance without a GUI environment flag", () => {
    const machine = host();
    machine.env.ALOOK_CODEX_INHERIT_INSTRUCTIONS = "0";
    daemonAutostartChange({ id, baseDir }, "install", machine);
    expect(config().environment.ALOOK_CODEX_INHERIT_INSTRUCTIONS).toBe("0");
    delete machine.env.ALOOK_CODEX_INHERIT_INSTRUCTIONS;
    daemonAutostartChange({ id, baseDir }, "install", machine);
    expect(config().environment.ALOOK_CODEX_INHERIT_INSTRUCTIONS).toBeUndefined();
  });
  it("reuses the existing lifecycle and skips online, disabled and competing starts", async () => {
    const machine = host(); daemonAutostartChange({ id, baseDir }, "install", machine); vi.stubEnv("ALOOK_DATA_DIR", baseDir);
    expect(await daemonAutostartRun({ id, baseDir })).toEqual({ machineId: id, started: true });
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith({ id, baseDir });
    lifecycle.start.mockClear(); lifecycle.list.mockReturnValue([{ id, alive: true }]);
    expect((await daemonAutostartRun({ id, baseDir })).started).toBe(false); expect(lifecycle.start).not.toHaveBeenCalled();
    daemonAutostartChange({ id, baseDir }, "disable", machine); lifecycle.list.mockReturnValue([]);
    expect((await daemonAutostartRun({ id, baseDir })).started).toBe(false); expect(lifecycle.start).not.toHaveBeenCalled();
    daemonAutostartChange({ id, baseDir }, "enable", machine);
    lifecycle.start.mockImplementation(async () => { lifecycle.list.mockReturnValue([{ id, alive: true }]); throw new Error("already started"); });
    expect((await daemonAutostartRun({ id, baseDir })).started).toBe(false);
  });
  it("never pairs an unknown machine and propagates real startup failure", async () => {
    const machine = host(); const unknown = "cm_unknown_startup_1234";
    expect(() => daemonAutostartChange({ id: unknown, baseDir }, "install", machine)).toThrow(/record/);
    expect(lifecycle.start).not.toHaveBeenCalled();
    daemonAutostartChange({ id, baseDir }, "install", machine);
    lifecycle.start.mockRejectedValue(new Error("connection failed"));
    await expect(daemonAutostartRun({ id, baseDir })).rejects.toThrow("connection failed");
    expect(() => daemonAutostartStatus({ id: "../escape", baseDir }, machine)).toThrow();
    expect(daemonAutostartStatus({ id, baseDir }, host("win32"))).toMatchObject({ supported: false, enabled: false });
  });
  it("runs in the foreground only for the matching systemd registration", async () => {
    const machine = host("linux", true);
    daemonAutostartChange({ id, baseDir }, "install", machine);
    vi.stubEnv("ALOOK_AUTOSTART_REGISTRATION", config().registrationId);
    await daemonAutostartRun({ id, baseDir });
    expect(lifecycle.start).toHaveBeenCalledExactlyOnceWith({ id, baseDir, foreground: true });
    vi.stubEnv("ALOOK_AUTOSTART_REGISTRATION", "another-service");
    await daemonAutostartRun({ id, baseDir });
    expect(lifecycle.start).toHaveBeenLastCalledWith({ id, baseDir });
    daemonAutostartChange({ id, baseDir }, "disable", machine);
    expect(fs.readFileSync(autostartRegistrationPath(config(), machine), "utf8").split("\n")).toContain("Restart=no");
  });
  it("keeps literal dollar paths in unit settings and detects runtime-only enabling", () => {
    const machine = host("linux", true);
    machine.env.PATH = "/usr/bin:/path/$literal";
    machine.env[AUTOSTART_LAUNCHER_ENV] = JSON.stringify({ file: process.execPath, args: ["/application/$entry.js", "daemon"], cwd: "/workspace/$folder" });
    daemonAutostartChange({ id, baseDir }, "install", machine);
    const unit = fs.readFileSync(autostartRegistrationPath(config(), machine), "utf8");
    expect(unit.split("\n")).toContain('Environment="PATH=/usr/bin:/path/$literal"');
    expect(unit.split("\n")).toContain('WorkingDirectory=/workspace/$folder');
    expect(unit.split("\n").find(line => line.startsWith("ExecStart="))).toContain('/application/$$entry.js');
    const original = machine.exec.getMockImplementation()!;
    machine.exec.mockImplementation((file, args) => args.includes("--property=LoadState") ? { status: 0, stdout: "bad-setting", stderr: "" } : original(file, args));
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ enabled: false, issue: expect.stringMatching(/repair/) });
    machine.exec.mockImplementation((file, args) => args.includes("is-enabled") ? { status: 0, stdout: "enabled-runtime\n", stderr: "" } : original(file, args));
    expect(daemonAutostartStatus({ id, baseDir }, machine)).toMatchObject({ enabled: false, issue: expect.stringMatching(/repair/) });
  });

});
