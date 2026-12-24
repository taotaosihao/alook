import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

version = sys.argv[1]
if not re.fullmatch(r"[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}", version):
    raise ValueError("expected x.y.z")
repo = Path.cwd()
root = repo / ".git/dev-tools/private" / ("phone-daemon-build" if os.environ.get("ALOOK_ANDROID_DAEMON") == "1" else "daemon-build")
p = repo / "src/daemon"
work = root / "src/daemon"
work.mkdir(parents=True, exist_ok=True)
for rel in [
    "LICENSE",
    "src/web",
    "src/daemon/node_modules",
    "src/daemon/computer-driver",
    "src/daemon/scripts",
]:
    dest = root / rel
    if not dest.exists():
        dest.symlink_to(repo / rel)
shutil.copytree(p / "src", work / "src", dirs_exist_ok=True)
shutil.copyfile(p / "tsconfig.json", work / "tsconfig.json")
src = work / "src/cli/daemon-self-update.ts"
s = src.read_text()
start = s.index("  const env =", s.index("export function resolveNpmLaunchCommand("))
end = s.index("\n}", start)
src.write_text(
    s[:start]
    + """  return { file: process.execPath, prefixArgs: [path.resolve(path.dirname(process.argv[1]!), "../../update.mjs")] };"""
    + s[end:]
)
startup = work / "src/cli/daemon-autostart.ts"
source = startup.read_text()
entry = "path.resolve(process.argv[1]!)"
if source.count(entry) != 1:
    raise ValueError("unexpected startup launcher")
startup.write_text(source.replace(entry, """(() => {
      const current = fs.realpathSync(process.argv[1]!);
      const managed = path.resolve(path.dirname(current), "../../../../runtime/dist/cli/index.js");
      return fs.existsSync(managed) && fs.realpathSync(managed) === current ? managed : current;
    })()"""))
pkg = json.loads((p / "package.json").read_text())
pkg["version"] = version
(work / "package.json").write_text(json.dumps(pkg))
subprocess.run(["sh", "-ec", pkg["scripts"]["build"]], cwd=work, check=True)
out = root / version
out.mkdir()


def deps(base):
    for name in json.loads((base / "package.json").read_text()).get("dependencies", {}):
        dest = out / "node_modules" / name
        if dest.exists():
            continue
        package = base / "node_modules" / name
        if not package.exists():
            package = next(x for x in base.parents if x.name == "node_modules") / name
        package = package.resolve()
        shutil.copytree(package, dest, ignore=shutil.ignore_patterns("node_modules"))
        deps(package)


deps(p)
shutil.copytree(work / "dist", out / "dist")
for name in ["package.json", "LICENSE"]:
    shutil.copyfile(work / name, out / name)
shutil.copyfile("scripts/private/update.mjs", out / "update.mjs")
shutil.copyfile(
    Path.home() / ".config/alook-private-signing/desktop-daemon.pub", out / "daemon.pub"
)
subprocess.run(
    ["tar", "--no-xattrs", "-czf", str(root / (version + ".tgz")), "-C", str(out), "."],
    check=True,
    env={**os.environ, "COPYFILE_DISABLE": "1"},
)
