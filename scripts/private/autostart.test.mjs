import { cleanupLegacyAutostart } from "./cleanup-legacy-autostart.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

for (const platform of ["mac", "k70"]) {
  test(`${platform} compatibility entry delegates to built-in management`, () => {
    const home = mkdtempSync(join(tmpdir(), "alook-startup-delegation-"));
    try {
      const root = join(home, platform === "mac" ? ".alook-private" : "alook-dev-1222");
      mkdirSync(root, { recursive: true });
      const launcher = join(root, platform === "mac" ? "alook" : "private-run");
      writeFileSync(launcher, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(join(home, "called"))},JSON.stringify({args:process.argv.slice(2),launcher:JSON.parse(process.env.ALOOK_DAEMON_AUTOSTART_LAUNCHER),inherit:process.env.ALOOK_CODEX_INHERIT_INSTRUCTIONS}));\n`, { mode: 0o700 });
      for (const action of ["install", "enable", "disable", "status", "uninstall", "run"]) {
        const result = spawnSync("sh", [`scripts/private/${platform === "mac" ? "mac" : "k70"}-autostart.sh`, action, "--id", "cm_compatibility_12345"], { env: { ...process.env, HOME: home }, encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(readFileSync(join(home, "called"), "utf8")), { args: ["daemon", "autostart", action, "--base-dir", join(root, platform === "mac" ? "data" : "private"), "--id", "cm_compatibility_12345"], launcher: { file: launcher, args: ["daemon"] }, inherit: "1" });
      }
      assert.equal(existsSync(join(home, "Library")), false);
      assert.equal(existsSync(join(home, ".config")), false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}


test("private cleanup previews owned legacy entries, requires confirmed startup and preserves foreign entries", () => {
  const home = mkdtempSync(join(tmpdir(), "alook-legacy-cleanup-"));
  const baseDir = join(home, ".alook-private", "data");
  const file = join(home, "Library", "LaunchAgents", "com.gewulogic.alook.plist");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(file, "legacy fixture");
  const calls = [];
  let foreign = false;
  let bootoutFails = false;
  const exec = (command, args) => {
    calls.push([command, args]);
    return { status: command === "launchctl" && args[0] === "bootout" && bootoutFails ? 1 : 0,
      stdout: command === "plutil" ? JSON.stringify({ ProgramArguments: foreign ? ["/foreign/program"] : [join(home, ".alook-private", "mac-autostart.sh"), "run"] }) : "" };
  };
  const options = { home, baseDir, platform: "darwin", uid: 501, exec };
  try {
    assert.deepEqual(cleanupLegacyAutostart(options), [file]);
    assert.equal(existsSync(file), true);
    assert.equal(calls.some(([, args]) => args[0] === "bootout"), false);
    assert.throws(() => cleanupLegacyAutostart({ ...options, apply: true }), /Confirm/);
    const confirmed = { ...options, apply: true, status: { installed: true, enabled: true, issue: null } };
    foreign = true;
    assert.deepEqual(cleanupLegacyAutostart(confirmed), []);
    assert.equal(existsSync(file), true);
    foreign = false; bootoutFails = true;
    assert.throws(() => cleanupLegacyAutostart(confirmed), /preserved/);
    assert.equal(existsSync(file), true);
    bootoutFails = false;
    assert.deepEqual(cleanupLegacyAutostart(confirmed), [file]);
    assert.equal(existsSync(file), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("private Linux cleanup matches only this directory's exact startup command", () => {
  const home = mkdtempSync(join(tmpdir(), "alook-legacy-linux-"));
  const baseDir = join(home, "alook-dev-1222", "private");
  const dir = join(home, ".config", "autostart");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "alook.desktop");
  const foreign = join(dir, "alook-private.desktop");
  writeFileSync(file, `[Desktop Entry]\nExec="${join(home, "alook-dev-1222", "k70-autostart.sh")}" run\n`);
  writeFileSync(foreign, '[Desktop Entry]\nExec="/other/k70-autostart.sh" run\n');
  try {
    assert.deepEqual(cleanupLegacyAutostart({ home, baseDir, platform: "linux", env: {}, apply: true, status: { installed: true, enabled: true, issue: null } }), [file]);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(foreign), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
