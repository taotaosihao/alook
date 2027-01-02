import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from android_overlay import clear_overlay, copy_overlay, wire_main_tools

repo = Path.cwd()
work = repo / ".git/dev-tools/android/work"
desktop = work / "src/desktop"
tauri = desktop / "src-tauri"
android = tauri / "gen/android"
app = android / "app"
origin = "agents.gewulogic.com"
version = sys.argv[1]
if not re.fullmatch(r"0\.1\.[0-9]+", version):
    raise ValueError("version must be 0.1.x")
code = int(version.split(".")[-1])
desktop.mkdir(parents=True, exist_ok=True)
for name in ["assets", "scripts", "src/web", "src/daemon", "src/desktop/node_modules"]:
    target = work / name
    if not target.exists():
        target.symlink_to(repo / name)
shutil.copyfile("src/desktop/package.json", desktop / "package.json")
clear_overlay(app)
shutil.copytree(
    "src/desktop/src-tauri",
    tauri,
    dirs_exist_ok=True,
    ignore=shutil.ignore_patterns("target", "build", ".gradle", "apple"),
)
for p in [
    *tauri.glob("src/**/*.rs"),
    *tauri.glob("capabilities/*.json"),
    *app.glob("src/main/java/**/*.kt"),
    tauri / "tauri.conf.json",
    app / "src/main/AndroidManifest.xml",
]:
    text = p.read_text().replace("auth.alook.ai", origin).replace("alook.ai", origin)
    if p.name in ("tauri.conf.json", "AndroidManifest.xml"):
        text = text.replace('"ai.alook"', '"alook-personal"')
    if p.read_text() != text:
        p.write_text(text)
cfg = tauri / "tauri.conf.json"
obj = json.loads(cfg.read_text())
obj["version"] = version
obj["bundle"]["android"] = {"versionCode": code}
cfg.write_text(json.dumps(obj, indent=2))
manifest = tauri / "Cargo.toml"
manifest.write_text(
    re.sub(
        r'(?m)^version = "[^"]+"',
        f'version = "{version}"',
        manifest.read_text(),
        count=1,
    )
)
gradle = app / "build.gradle.kts"
gradle.write_text(
    gradle.read_text()
    .replace("buildFeatures {", "packaging { jniLibs.useLegacyPackaging = true }\n    buildFeatures {\n        aidl = true")
    .replace(
        'dependencies {\n    implementation("androidx.webkit',
        'dependencies {\n    implementation("com.squareup.okhttp3:okhttp:5.1.0")\n    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")\n    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")\n    implementation("com.tom-roush:pdfbox-android:2.0.27.0") { exclude(group = "org.bouncycastle") }\n    implementation("dev.rikka.shizuku:api:13.1.5")\n    implementation("dev.rikka.shizuku:provider:13.1.5")\n    implementation("androidx.webkit',
    )
    .replace(
        'applicationId = "ai.alook.android"',
        'applicationId = "ai.alook.android.personal"',
    )
)
(app / "alook-private.pro").write_text("-dontwarn com.gemalto.jp2.JP2Decoder\n")
native = repo / "scripts/private/android"
main = app / "src/main"
kt = main / "java/ai/alook/android"
copy_overlay(native, app)
if os.environ.get("ALOOK_ANDROID_DAEMON", "1") == "1":
    from runtime.package_runtime import package_runtime

    package_runtime(repo, app, version)
linux_jni = os.environ.get("ALOOK_LINUX_JNI")
if linux_jni:
    source = Path(linux_jni) / "arm64-v8a/libtawcroot.so"
    target = main / "jniLibs/arm64-v8a/libtawcroot.so"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
activity = kt / "MainActivity.kt"
activity.write_text(
    wire_main_tools(activity.read_text())
    .replace(
        "override fun onCreate(savedInstanceState: Bundle?) {",
        '''private fun takePrivateCommunityUrl(): String? {
        val target = communityAddress(intent.getStringExtra(PHONE_TOOL_WEB_PAGE), intent.getStringExtra(PRIVATE_DM), intent.getStringExtra(PRIVATE_DRAFT))
        for (name in listOf(PHONE_TOOL_WEB_PAGE, PRIVATE_DM, PRIVATE_DRAFT)) intent.removeExtra(name)
        return target
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {'''
    )
    .replace("WebviewRecovery.consumePendingCrashNavigationUrl()", "takePrivateCommunityUrl() ?: WebviewRecovery.consumePendingCrashNavigationUrl()")
    .replace(
        "mainTools?.onResume()",
        '''mainTools?.onResume()
        takePrivateCommunityUrl()?.let { target ->
            val view = mainWebView
            if (view == null) pendingCrashNavigationUrl = target
            else if (view.url != target) {
                if (view.url?.substringBefore('#') == target.substringBefore('#')) view.evaluateJavascript("location.replace(" + org.json.JSONObject.quote(target) + ");location.reload()", null)
                else view.loadUrl(target)
            }
        }
        AndroidMachine.resume(this)
        RuntimeService.maybeAutoStart(this)
        if (getSharedPreferences("phone_rules", 0).getBoolean("enabled", false) && PhoneControlService.canNotify(this)) startForegroundService(android.content.Intent(this, PhoneRuleService::class.java))'''
    )
    .replace(
        "StartupLog.foregroundChanged(true)",
        "StartupLog.foregroundChanged(true)\n        PrivateUpdate.checkNow(this, automatic = true)",
    )
)
mf = main / "AndroidManifest.xml"
permissions = "".join(
    f'    <uses-permission android:name="android.permission.{p}" />\n'
    for p in [
        "REQUEST_INSTALL_PACKAGES",
        "POST_NOTIFICATIONS",
        "RECEIVE_BOOT_COMPLETED",
        "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_SPECIAL_USE", "FOREGROUND_SERVICE_MICROPHONE", "WAKE_LOCK", "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", "ACCESS_NETWORK_STATE",
        "ACCESS_WIFI_STATE", "BLUETOOTH_CONNECT", "ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION",
        "ACCESS_BACKGROUND_LOCATION", "MODIFY_AUDIO_SETTINGS", "ACCESS_NOTIFICATION_POLICY", "WRITE_SETTINGS",
        "MANAGE_EXTERNAL_STORAGE", "RECORD_AUDIO",
    ]
) + '    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />\n'
text = (
    mf.read_text()
    .replace(
        "    <application", permissions + '    <application android:allowBackup="false"'
    )
    .replace("    <application", '    <queries><package android:name="moe.shizuku.privileged.api"/><intent><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent><intent><action android:name="android.speech.RecognitionService"/></intent><intent><action android:name="android.intent.action.TTS_SERVICE"/></intent></queries>\n    <application')
    .replace(
        "</application>", (native / "entries.xml").read_text() + "    </application>"
    )
)
text = text.replace(
    "</activity>",
    '<meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />\n        </activity>',
    1,
)
mf.write_text(text)
shutil.copyfile(native / "shortcuts.xml", main / "res/xml/shortcuts.xml")
shutil.copyfile(native / "phone_access.xml", main / "res/xml/phone_access.xml")
strings = main / "res/values/strings.xml"
strings.write_text(
    strings.read_text().replace(
        "</resources>",
        '<string name="personal_settings">手机设置</string><string name="phone_disclosure">在本机发起单次请求后核对前台应用，可按次批准屏幕截图、手势和导航操作。默认不连接，锁屏自动关闭。请勿在支付或密码页面批准操作。</string></resources>',
    )
)
paths = main / "res/xml/file_paths.xml"
paths.write_text(
    paths.read_text().replace(
        "</paths>", '<cache-path name="updates" path="updates/" /></paths>'
    )
)

for name in ["AndroidNativeBridgeTest", "WebviewRecoveryTest"]:
    test = app / f"src/test/java/ai/alook/android/{name}.kt"
    source = (
        test.read_text()
        .replace("alook.ai", origin)
        .replace("Alook.ai", origin.capitalize())
    )
    if name == "AndroidNativeBridgeTest":
        source = source.replace(
            'assertTrue(AndroidNativeBridge.isAllowedOrigin("https://'
            + origin
            + '", isDebug = false))',
            'assertFalse(AndroidNativeBridge.isAllowedOrigin("https://alook.ai", isDebug = false))\n        assertTrue(AndroidNativeBridge.isAllowedOrigin("https://'
            + origin
            + '", isDebug = false))',
        )
    test.write_text(source)


def run(*args, **kwargs):
    subprocess.run(
        ["node_modules/.bin/tauri", "android", *args], cwd=desktop, check=True, **kwargs
    )


if not (android / "gradlew").exists():
    run("init", "--ci", "--skip-targets-install")
cli = tauri / "tauri"
if not cli.exists():
    cli.symlink_to(desktop / "node_modules/@tauri-apps/cli/tauri.js")
if "init" in sys.argv:
    sys.exit()
keys = Path.home() / ".config/alook-private-signing"
password = (keys / "android-pass").read_text().strip()
run(
    "build",
    "--ci",
    "--apk",
    "--target",
    "aarch64",
    env={
        **os.environ,
        "SIGNING_STORE_FILE": str(keys / "alook-android.jks"),
        "SIGNING_STORE_PASSWORD": password,
        "SIGNING_KEY_PASSWORD": password,
        "SIGNING_KEY_ALIAS": "alook",
    },
)
