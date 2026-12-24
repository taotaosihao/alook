import json
import shutil


def package_runtime(repo, app, version):
    dist = repo / ".git/dev-tools/private/phone-daemon-build" / version
    if not (dist / "dist/cli/index.js").exists():
        raise ValueError(f"Build the daemon first: ALOOK_ANDROID_DAEMON=1 python3 scripts/private/daemon.py {version}")
    archive = repo / ".git/dev-tools/private/phone-daemon-build" / (version + ".tgz")
    dest = app / "src/main/assets/alook-daemon.tgz"
    shutil.copyfile(archive, dest)
    receipt = app / ".alook-private-overlay.json"
    receipt.write_text(json.dumps(json.loads(receipt.read_text()) + [str(dest.relative_to(app))]))
