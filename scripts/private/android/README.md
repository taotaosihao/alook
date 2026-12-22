# Alook Android

包名 `ai.alook.android.personal`，显示名 Alook，仅 arm64-v8a。原生扩展在隔离的 Tauri Android 构建副本内装配；APK 不包含登录凭据、Codex 或 Nuphos 服务端。LargeDroid 中已有 daemon 与 APK 执行端各自独立。

## 侧边条、快聊与分享

登录私服后，长按桌面图标进入「手机设置」，在系统无障碍中启用 Alook，再开启侧边条。侧边条不要求启用远程控屏：上下拖动调整高度，跨屏幕中线换边；单击抓取当前非密码节点文字，文字稀疏时使用离线中文 OCR；双击附带窗口截图；长按打开语音输入，无语音服务时继续编辑文字。

快聊先预览文字并选择自己的助手，选择结果记为默认 Bot；Android 分享面板及 Direct Share 使用同一默认值。已有默认 Bot 时分享直接发送，无默认值或 Bot 已失效时重新选择。长正文保留摘录，全文以 `context.txt` 附件发送；附件上限 16 MiB。快聊编辑上限 32000 字符，超限或网络错误显示在页面并保留输入。发送失败应先查看会话再重试。已启用同一助手控制时，可在快聊正文以 `[手机任务]` 明确发起控屏；普通快聊和抓取正文不自动启动控屏。

## 结构化手机工具

在手机设置连接 Android Machine，启用普通私聊控制并选择自己的 Bot。保持手机解锁，在该 Bot 私聊中提及手机任务，或用 `[手机任务]` 明确触发。历史消息、群聊及程序回执不会启动任务。监听使用服务现有 `window=after` 游标分页，并校验消息 `seq`、作者及随机任务 marker；Bot 每次提交一个带唯一 `callId` 的 JSON 工具指令，等待回执再继续。最近 256 个调用去重，重复调用返回 `result_unknown`，不会重放动作。

普通节点读取、点击、输入、滑动、返回与跨应用操作可连续执行。写文件、通知回复、修改系统参数和进入已识别的系统授权/支付界面需逐次确认，90 秒未确认即拒绝。密码节点不采集，受保护窗口不可截图。常驻通知提供急停；锁屏、明确退出登录或权限失效时停止。短时网络中断保留授权并重连。

工具覆盖节点与本地 OCR、应用列表/启动/公开 Intent、应用指南（22 个包名入口，含同应用变体）与本地经验、内置浏览器、SAF 授权文件夹、可选本机存储浏览、ZIP/PDF/Office 文本提取、通知读取/回复/打开/消除、设备状态/媒体/系统面板。文件及解压输出上限 16 MiB。诊断页显示各权限、连接与执行环境状态。

Shizuku 授权后可在设置启用虚拟屏。遇到系统授权或支付边界返回 `virtual_confirmation_required`，由常驻通知「接管到主屏」人工处理，再「交还到虚拟屏」。断开不回退主屏。音频 AppOps 原值保存在本地，退出恢复；异常恢复失败保留待修复记录。

## Phone Rules 与 Linux

Phone Rules 本机 SQLite 保存规则、去重键、冷却时间和命中日志，最多 100 条。可选择通知、充放电、电量阈值、Wi-Fi、蓝牙、耳机、亮息屏/解锁/前台应用、地理围栏和定时事件，命中后发给指定 Bot；显式选择联动手机工具时，须已启用同一 Bot 的手机控制。通知摘要默认不附带；地理围栏只发别名及进入/离开，不传坐标。首次状态仅建立基准，离线事件不补发。权限须在系统设置由持有人授予，停用入口停止本机监听。

「Linux」使用 APK 自带 `libtawcroot.so`，校验下载 Ubuntu Base 24.04.4 ARM64 后安装到独立私有目录，可安装 Python3/Git 和指定 apt 包。在 `/work` 首次预置工作流与 `field-log-timeline`，保留已存在文件。命令取消只回收本实例启动的进程树。此环境不依赖 LargeDroid。图形 VNC 属于方案可选项，当前未实现。

「Page 工具」保存 HTTPS 页面入口，点按打开，长按移除。工作流使用原生 `alook todo` 与 `alook page`，不依赖 Nuphos 子任务协议。

## 构建与验证

工具链使用本地 JDK 21、SDK 36、Build Tools 36.0.0、NDK 29.0.13846066 和 Rust aarch64-linux-android。签名材料由 `~/.config/alook-private-signing` 保管。以下构建不安装、不发布：

```sh
source .git/dev-tools/android/env.sh
python3 scripts/private/android.py 0.1.121 init
(cd "$APP/.." && ./gradlew :app:testArm64DebugUnitTest -x :app:rustBuildArm64Debug)
python3 scripts/private/android.py 0.1.121
apk="$APP/build/outputs/apk/universal/release/app-universal-release.apk"
apksigner verify --print-certs "$apk"
```

首次 Rust/Tauri 生成不能与 Gradle 单元测试并发。已有原生 release 产物后直接重打 Kotlin APK 时，Gradle 需显式传 `-PabiList=arm64-v8a -ParchList=arm64 -PtargetList=aarch64`，否则 universal 会携带依赖中的其他 ABI。`android_overlay.py` 只复制已列目录的 Kotlin、测试、AIDL、XML 资源、assets 与 ARM64 JNI，未知目录及逃逸符号链接拒绝。映射验证用 `python3 -m unittest discover -s scripts/private -p '*_test.py'`。PDFBox 的可选 JPEG2000 图片解码器未打包，release 仅对其单类引用应用 R8 缺失规则，PDF 文本提取仍使用真实 PDFBox。

Linux 载荷可用 `scripts/private/linux-host/build.sh <tawc-source> <jni-output>` 编译，再设置 `ALOOK_LINUX_JNI=<jni-output>` 覆盖默认载荷。随包保留 Nuphos、应用指南及 tawc 的许可和来源说明。

APK 私服更新清单为 `https://agents.gewulogic.com/private-android/latest.json`，更新检查固定 HTTPS 域名、SHA-256、包名、版本和签名，系统安装器保留最终确认。另行获得发布授权后才运行 `python3 scripts/private/android_publish.py "$apk"`；USB 同签名覆盖安装是独立的真机验收动作。
