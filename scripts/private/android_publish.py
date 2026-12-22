import hashlib
import json
import re
import shutil
import subprocess as sp
import sys
import tempfile
from pathlib import Path

apk = Path(sys.argv[1])


def read(*cmd):
    return sp.check_output(cmd, text=True)


cert = read("apksigner", "verify", "--print-certs", apk)
if (
    "Signer #1 certificate SHA-256 digest: ec2aa4e9758a0a5ffb2e30f7072be2415e93738ab0cf56eb4300332ccc641fa2"
    not in cert
):
    raise SystemExit("Unexpected Android signer")
badging = read("aapt", "dump", "badging", apk)
match = re.search(
    r"package: name='ai\.alook\.android\.personal' versionCode='([0-9]+)' versionName='0\.1\.\1'",
    badging,
)
if (
    not match
    or "application-debuggable" in badging
    or "native-code: 'arm64-v8a'" not in badging
):
    raise SystemExit("Unexpected application or build")
version = int(match[1])
remote = "/srv/alook/android"


def ssh(cmd):
    return read("ssh", "private", f"set -eu; mkdir -p {remote}; cd {remote}; " + cmd)


with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    shutil.copyfile(apk, out / "Alook.apk")
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    (out / "latest.json").write_text(json.dumps({"code": version, "sha256": digest}))
    last = ssh("readlink current || echo 0")
    if version <= int(last):
        raise SystemExit("Version must increase")
    ssh(f"test ! -e {version}; mkdir -m700 .new-{version}")
    sp.run(
        [
            "scp",
            out / "Alook.apk",
            out / "latest.json",
            f"private:{remote}/.new-{version}/",
        ],
        check=True,
    )
    ssh(
        f'cd .new-{version}; echo "{digest}  Alook.apk" | sha256sum -c -; chmod 644 Alook.apk latest.json; chmod 755 .; cd ..; mv .new-{version} {version}; ln -s {version} .next-{version}; mv -Tf .next-{version} current'
    )
    print(version, digest)
