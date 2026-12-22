import base64
import hashlib
import json
import plistlib
import re
import shutil
import subprocess as sp
import sys
import tarfile
import tempfile
from pathlib import Path

version = sys.argv[1]
if not re.fullmatch(r"[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}", version):
    raise ValueError("expected x.y.z")
base = Path(".git/dev-tools/private")
mac = base / "macbuild/src/desktop/src-tauri/target/release/bundle/macos"
app = mac / "Alook.app"
assert (
    plistlib.loads((app / "Contents/Info.plist").read_bytes())[
        "CFBundleShortVersionString"
    ]
    == version
)
sp.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
key = Path.home() / ".config/alook-private-signing/desktop-daemon"
remote = "/srv/alook/updates"
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    daemon = out / "daemon.tgz"
    desktop = out / "desktop.app.tar.gz"
    shutil.copyfile(base / f"daemon-build/{version}.tgz", daemon)
    shutil.copyfile(mac / "Alook.app.tar.gz", desktop)
    with tarfile.open(daemon) as archive:
        assert json.load(archive.extractfile("./package.json"))["version"] == version
        assert (
            archive.extractfile("./daemon.pub").read()
            == key.with_suffix(".pub").read_bytes()
        )
    with tarfile.open(desktop) as archive:
        info = next(
            item
            for item in archive
            if item.name.endswith("Alook.app/Contents/Info.plist")
        )
        assert (
            plistlib.loads(archive.extractfile(info).read())[
                "CFBundleShortVersionString"
            ]
            == version
        )
    sig = (mac / "Alook.app.tar.gz.sig").read_text().strip()
    digest = hashlib.sha256(daemon.read_bytes()).hexdigest()
    data = out / "message"
    data.write_text(f"alook-daemon\n{version}\n{digest}")
    signed = sp.check_output(
        ["openssl", "pkeyutl", "-sign", "-inkey", key, "-rawin", "-in", data]
    )
    data.unlink()
    (out / "daemon.json").write_text(
        json.dumps(
            {
                "version": version,
                "package": "@alook/daemon",
                "sha256": digest,
                "signature": base64.b64encode(signed).decode(),
            }
        )
    )
    (out / "desktop.json").write_text(
        json.dumps(
            {
                "version": version,
                "notes": "Alook release " + version,
                "signature": sig,
                "url": f"https://agents.gewulogic.com/private-updates/{version}/desktop.app.tar.gz",
            }
        )
    )

    def ssh(cmd):
        sp.run(
            [
                "ssh",
                "private",
                "set -eu; mkdir -p " + remote + "; cd " + remote + "; " + cmd,
            ],
            check=True,
        )

    ssh(f"test ! -e {version}; mkdir -m700 .incoming-{version}")
    sums = "".join(
        hashlib.sha256(f.read_bytes()).hexdigest() + "  " + f.name + "\n"
        for f in out.iterdir()
    )
    (out / "SHA256SUMS").write_text(sums)
    sp.run(
        ["scp", *out.iterdir(), f"private:{remote}/.incoming-{version}/"], check=True
    )
    ssh(
        f"cd .incoming-{version}; sha256sum -c SHA256SUMS; chmod 644 *; chmod 755 .; cd ..; mv .incoming-{version} {version}; ln -s {version} .next-{version}; mv -Tf .next-{version} current"
    )
