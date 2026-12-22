import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

repo = Path.cwd()
out = repo / ".git/dev-tools/private/macbuild"
(out / "src").mkdir(exist_ok=True, parents=True)
for name in ["assets", "scripts", "src/web", "src/daemon", "src/desktop/node_modules"]:
    dst = out / name
    dst.parent.mkdir(exist_ok=True, parents=True)
    if not dst.exists():
        dst.symlink_to(repo / name)
d = out / "src/desktop/src-tauri"
shutil.copytree(
    "src/desktop/src-tauri",
    d,
    dirs_exist_ok=True,
    ignore=shutil.ignore_patterns("target", "gen"),
)
shutil.copyfile("src/desktop/package.json", d.parent / "package.json")
for p in [
    *d.glob("src/**/*.rs"),
    *d.glob("capabilities/*.json"),
    d / "tauri.conf.json",
    d / "tauri.macos.conf.json",
]:
    s = p.read_text()
    for a in ["https://", "wss://", '"', "%2F"]:
        s = s.replace(a + "alook.ai", a + "agents.gewulogic.com")
    if p.name.startswith("tauri."):
        s = s.replace("ai.alook.desktop", "com.gewulogic.alook.private")
    if p.name == "main.rs":
        s = s.replace(
            "fn main() {",
            'fn main() {\n    std::env::set_var("ALOOK_DATA_DIR", "'
            + str(Path.home() / ".alook-private/data")
            + '");',
        )
    if p.name == "daemon_commands.rs":
        a = s.index('command: "npm",')
        b = s.index("cwd: None,", a)
        s = (
            s[:a]
            + 'command: "'
            + str(Path.home() / ".alook-private/alook")
            + '",\n            base_args: &[],\n            '
            + s[b:]
        )
    if s != p.read_text():
        p.write_text(s)
version = sys.argv[1]
if not re.fullmatch(r"[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}", version):
    raise ValueError("expected x.y.z")
key = Path.home() / ".config/alook-private-signing/desktop"
conf = d / "tauri.conf.json"
config = json.loads(conf.read_text())
manifest = d / "Cargo.toml"
old = 'version = "' + config["version"] + '"'
if old not in manifest.read_text():
    raise ValueError("desktop versions disagree")
manifest.write_text(manifest.read_text().replace(old, f'version = "{version}"', 1))
config["version"] = version
config["bundle"]["createUpdaterArtifacts"] = True
config["plugins"]["updater"]["pubkey"] = key.with_suffix(".pub").read_text().strip()
conf.write_text(json.dumps(config, indent=2))
subprocess.run(
    ["node_modules/.bin/tauri", "build", "--bundles", "app"],
    cwd=d.parent,
    check=True,
    env={
        **os.environ,
        "TAURI_SIGNING_PRIVATE_KEY": str(key),
        "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": "",
    },
)
