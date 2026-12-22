import * as fs from "node:fs"
import path from "node:path"
import { homedir } from "node:os"
import { spawnSync } from "node:child_process"
import { parseArgs } from "node:util"
import { fileURLToPath } from "node:url"

export function cleanupLegacyAutostart({ baseDir, home = homedir(), platform = process.platform, uid = process.getuid?.(), env = process.env, exec = spawnSync, apply = false, status }) {
  if (apply && (!status?.installed || !status.enabled || status.issue)) throw new Error("Confirm the new built-in startup is enabled before removing legacy entries")
  const entries = []
  const read = file => {
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Unsafe legacy startup file")
      return fs.readFileSync(file, "utf8")
    } catch (error) { if (error.code === "ENOENT") return null; throw error }
  }
  if (platform === "darwin" && path.basename(baseDir) === "data") {
    for (const label of ["com.gewulogic.alook", "com.gewulogic.alook-private"]) {
      const file = path.join(home, "Library", "LaunchAgents", `${label}.plist`)
      if (read(file) === null) continue
      const result = exec("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" })
      if (result.status !== 0) throw new Error("Could not inspect legacy startup")
      if (JSON.stringify(JSON.parse(result.stdout).ProgramArguments) === JSON.stringify([path.join(path.dirname(baseDir), "mac-autostart.sh"), "run"])) entries.push({ file, label })
    }
  }
  if (platform === "linux" && path.basename(baseDir) === "private") {
    const configHome = env.XDG_CONFIG_HOME ? path.resolve(env.XDG_CONFIG_HOME) : path.join(home, ".config")
    const script = path.join(path.dirname(baseDir), "k70-autostart.sh").replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("`", "\\`").replaceAll("$", "\\$").replaceAll("%", "%%")
    for (const name of ["alook.desktop", "alook-private.desktop"]) {
      const file = path.join(configHome, "autostart", name)
      if (read(file)?.split("\n").includes(`Exec="${script}" run`)) entries.push({ file })
    }
  }
  if (apply) for (const entry of entries) {
    if (entry.label) {
      const target = `gui/${uid}/${entry.label}`
      if (exec("launchctl", ["print", target], { encoding: "utf8" }).status === 0 && exec("launchctl", ["bootout", target], { encoding: "utf8" }).status !== 0) throw new Error("Could not unload legacy startup; its file was preserved")
    }
    fs.unlinkSync(entry.file)
  }
  return entries.map(entry => entry.file)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { "base-dir": { type: "string" }, id: { type: "string" }, apply: { type: "boolean" } } })
  if (!values["base-dir"] || !values.id || !/^[A-Za-z0-9_-]+$/.test(values.id)) throw new Error("Pass --base-dir and --id for the migrated machine; omit --apply to preview")
  const baseDir = path.resolve(values["base-dir"])
  let status
  if (values.apply) {
    const launcher = path.join(path.dirname(baseDir), process.platform === "darwin" ? "alook" : "private-run")
    const result = spawnSync(launcher, ["daemon", "autostart", "status", "--base-dir", baseDir, "--id", values.id], { encoding: "utf8", timeout: 10000 })
    if (result.status !== 0) throw new Error("Could not confirm built-in startup")
    status = JSON.parse(result.stdout).success
    if (status?.machineId !== values.id) throw new Error("Startup machine identity mismatch")
  }
  console.log(JSON.stringify({ applied: Boolean(values.apply), files: cleanupLegacyAutostart({ baseDir, apply: values.apply, status }) }))
}
