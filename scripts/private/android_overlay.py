import json
import shutil
from pathlib import Path

KOTLIN_DIRS = ("screen", "control", "shizuku", "rules", "linux")


def wire_main_tools(source: str):
    replacements = (
        ("    override val handleBackNavigation: Boolean = false", "    override val handleBackNavigation: Boolean = false\n    private var mainTools: MainTools? = null"),
        ("        super.onResume()", "        super.onResume()\n        mainTools?.onResume()"),
        ("        mainWebView = webView", "        mainTools?.close()\n        mainWebView = webView\n        mainTools = MainTools(this, webView, ::resizeWebView)"),
        ("        mainWebView = null\n        clearStartupBackdrop()", "        mainTools?.close()\n        mainTools = null\n        mainWebView = null\n        clearStartupBackdrop()"),
        ("            mainWebView = null\n            (deadWebView.parent", "            mainTools?.close()\n            mainTools = null\n            mainWebView = null\n            (deadWebView.parent"),
        ("        if (params.height != height) {\n            params.height = height", "        val reserved = mainTools?.updateLayout(parent, availableInsets ?: ViewCompat.getRootWindowInsets(webView), height) ?: 0\n        val contentHeight = height - reserved\n        if (params.height != contentHeight) {\n            params.height = contentHeight"),
        ("        val geometry = WebViewGeometry.fromWindow(\n            windowBounds.width(), windowBounds.height()", "        val reserved = mainTools?.reservedHeight ?: 0\n        val contentHeight = windowBounds.height() - reserved\n        val safeBottom = if (reserved > 0) 0 else chrome.bottom\n        val geometry = WebViewGeometry.fromWindow(\n            windowBounds.width(), contentHeight"),
        ("webView.width, webView.height, chrome.left, chrome.top, chrome.right, chrome.bottom,", "webView.width, webView.height, chrome.left, chrome.top, chrome.right, safeBottom,"),
        ("val nextGeometry = geometry.toJson(windowBounds.height(), chrome.bottom, viewTop)", "val nextGeometry = geometry.toJson(contentHeight, safeBottom, viewTop)"),
        ("            rootView.setBackgroundColor(color)", "            rootView.setBackgroundColor(color)\n            mainTools?.applyTheme(dark, color)"),
    )
    for before, after in replacements:
        if source.count(before) != 1:
            raise ValueError(f"Private main tools hook changed: {before.strip()}")
        source = source.replace(before, after)
    return source


def overlay_files(source: Path):
    for file in sorted(source.glob("*.kt")):
        yield file, Path("src/main/java/ai/alook/android") / file.name
    for directory in KOTLIN_DIRS:
        for file in sorted((source / directory).rglob("*.kt")):
            yield file, Path("src/main/java/ai/alook/android") / file.relative_to(source)
    for file in sorted((source / "tests").rglob("*.kt")):
        yield file, Path("src/test/java/ai/alook/android") / file.relative_to(source / "tests")
    for directory, destination, pattern in (
        ("aidl", "src/main/aidl", "*.aidl"),
        ("assets", "src/main/assets", "*"),
        ("res", "src/main/res", "*.xml"),
        ("jniLibs/arm64-v8a", "src/main/jniLibs/arm64-v8a", "*.so"),
    ):
        for file in sorted((source / directory).rglob(pattern)):
            if file.is_file():
                yield file, Path(destination) / file.relative_to(source / directory)


def clear_overlay(app: Path):
    receipt = app / ".alook-private-overlay.json"
    if not receipt.exists():
        return
    paths = json.loads(receipt.read_text())
    roots = (
        "src/main/java/ai/alook/android/",
        "src/test/java/ai/alook/android/",
        "src/main/aidl/",
        "src/main/res/",
        "src/main/assets/",
        "src/main/jniLibs/arm64-v8a/",
    )
    selected = []
    for name in paths:
        target = app / name
        if not name.startswith(roots) or not target.resolve().is_relative_to(app.resolve()):
            raise ValueError(f"Invalid overlay receipt path: {name}")
        selected.append(target)
    for target in selected:
        target.unlink(missing_ok=True)
    receipt.unlink()


def copy_overlay(source: Path, app: Path):
    selected = list(overlay_files(source))
    for file, _ in selected:
        if file.is_symlink() or not file.resolve().is_relative_to(source.resolve()):
            raise ValueError(f"Overlay must contain local files: {file}")
    for file, relative in selected:
        destination = app / relative
        if not destination.resolve().is_relative_to(app.resolve()):
            raise ValueError(f"Overlay destination escapes app: {destination}")
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, destination)
    paths = [relative.as_posix() for _, relative in selected]
    if paths:
        (app / ".alook-private-overlay.json").write_text(json.dumps(paths))
    return paths
