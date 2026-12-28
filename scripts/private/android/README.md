# Alook Android

包名 `ai.alook.android.personal`，显示名 Alook，仅 arm64-v8a。原生扩展在隔离的 Tauri Android 构建副本内装配；APK 带 Linux 启动器和 Alook Daemon，Ubuntu 和 Node.js 首次使用时下载，Agent CLI 按需安装。LargeDroid 中已有 daemon 与 APK 执行端各自独立。

## 主界面

打开 Alook，登录后从首页侧栏进入。手机正在显示聊天时，先用返回键回到列表。

| 入口 | 功能 |
| --- | --- |
| Machines 机器 | 已配对设备、This phone 这台手机、Phone screen 手机画面、File transfer 文件传输、Pinned pages 收藏页面 |
| Schedule 日程 | 日程与 To-dos 待办，地址 `/c/me/schedule?tab=tasks` 直接打开待办 |
| 手机原生页 | Phone control 手机控制、Phone rules 手机规则、Linux on this phone 手机 Linux、Quick chat 快聊、Phone settings 手机设置 |

同一功能在网页、原生页和通知中使用同一名称。Android 原生入口仅在 Alook 的私服社区顶层页面可用，打开控制或权限页仍需本人确认。网页未更新时兼容导航栏显示「设备」「工作台」「设置」，新版界面就绪后自动隐藏。原长按快捷方式保留。

待办可选本人助手，填写提醒时间。已保存但提醒未确认时，Retry reminder 只重试调度。收藏页面保存在账号中，网页与手机共用，最多 100 个，只接受 HTTPS 链接。手机保留一份离线副本，仅供同一次登录读取。升级后首次打开收藏页面时，原来只在手机上的收藏会上传一次；未能上传的保留并标明「仅本机」。

## 侧边条、快聊与分享

在手机设置中启用 Alook 无障碍，再到「快聊」开启侧边条。侧边条不要求启用手机控制，可见部分很窄，可触范围宽 44dp：上下拖动调整高度，跨屏幕中线换边；点一下立即打开快聊并带上当前页面；长按直接语音输入。读到的是应用名、窗口标题、浏览器地址和正文，按钮、标签栏、输入框内容不带；选中了文字时只带选中部分；密码节点不读取。文字稀疏时先打开浮窗，离线中文 OCR 的结果随后补上。首次使用时说明一次手势。

快聊浮窗在独立任务中打开，叠在当前应用上，分「对话」和「记一下」。页面内容放在单独的卡片里，不进入输入框：可点开查看、移除，或切换「已附带 / 不附带」（对话中会记住）；再次抓取只替换卡片，不动已输入的文字。需要图片时点「截图」（Android 14 起）。对话发送后留在浮窗里等回复；点放大图标或上滑手柄，在 Alook 中打开同一个会话并带上未发送的文字，页面内容和截图不会带过去；下滑、返回键或点空白处收起，已输入的文字保留。

发出的消息由两部分组成：先是本人输入的话，后面是 `[Alook 附加信息 · 屏幕 · 应用 · 标题]` 和逐行加 `>` 的页面内容。网页端把后者折叠成一行，并把待办提醒、手机规则代发的消息标为「自动发送」。单条超过 4000 字符时，全文以 `message.txt` 或 `screen.txt` 附件发送；输入上限 20000 字符，附件上限 16 MiB。发送未确认时保留输入，再点一次使用同一标识，不会重复。

「记一下」把文字、页面、链接或截图交给助手整理，原文立即存入笔记，助手完成前显示「整理中」；笔记在「日程 → 笔记」或手机设置的「笔记」中管理。系统分享文字或链接时直接打开「记一下」；分享文件时选择「整理成笔记」或「直接发送」；Direct Share 中的助手仍直接发送。快聊选择的默认助手同时用于分享。

## 结构化手机工具

在手机设置连接这台手机，再打开「手机控制」。随后在 Web 端 Bot 设置的「可访问设备」中勾选该手机，已授权的 Bot 即可通过 `alook phone devices` 与 `alook phone call` 直接经由 `AndroidMachine` WebSocket 隧道调用手机工具，无需绑定特定 Bot 私聊。

普通节点读取、点击、输入、滑动、返回与跨应用操作可连续执行。点击发送、支付、删除、拨打、授权等按钮，带着未发出的草稿点击无名按钮，以及在非搜索框按回车，都需逐次确认；确认后屏幕有变化则不执行。写文件、通知回复和修改系统参数仍需逐次确认，90 秒内有效；密码节点不采集，受保护窗口不可截图。常驻通知提供急停；明确退出登录或权限失效时停止。网络中断保留授权并持续重连，间隔从 15 秒增加到最多 2 分钟。

没能请到确认时，手机留下「未执行」通知，手机控制页也显示最近一次，Bot 收到具体原因，与本人拒绝区分：`confirmation_phone_locked` 手机已锁定、`confirmation_notifications_off` 没有通知权限、`confirmation_busy` 另一项操作正在等待确认、`confirmation_timed_out` 超时、`control_stopped` 手机控制已停止。

`alook screen do "<目标>"` 由快模型连续操作，长任务可暂停和继续，设置见[私服说明](../README.md)。`tap_point` 按截图坐标点击没有名字的图标，确认规则相同。

工具覆盖节点与本地 OCR、应用列表/启动/公开 Intent、应用指南（22 个包名入口，含同应用变体）与本地经验、内置浏览器、SAF 授权文件夹、可选本机存储浏览、ZIP/PDF/Office 文本提取、通知读取/回复/打开/消除、设备状态/媒体/系统面板。文件及解压输出上限 16 MiB。诊断页显示各权限、连接与执行环境状态。

Shizuku 授权后可在手机设置启用虚拟屏。手机控制开启时切换虚拟屏需要确认，会重启当前会话，手机控制保持开启。遇到系统授权或支付边界返回 `virtual_confirmation_required`，由常驻通知「接管到主屏」人工处理，再「交还到虚拟屏」。断开不回退主屏。音频 AppOps 原值保存在本地，退出恢复；异常恢复失败保留待修复记录。

## 手机规则与手机 Linux

手机规则由本机 SQLite 保存规则、去重键、冷却时间和命中日志，最多 100 条。可选择通知、充放电、电量阈值、Wi-Fi、蓝牙、耳机、亮息屏/解锁/前台应用、地理围栏和定时事件，命中后发给指定 Bot；显式选择联动手机工具时，须已启用同一 Bot 的手机控制。通知摘要默认不附带；地理围栏只发别名及进入/离开，不传坐标。首次状态仅建立基准，离线事件不补发。编辑页只显示所选触发条件需要的字段；应用从已安装列表选择，围栏须在当地点「使用当前位置」。规则可编辑、停用，删除前确认。定时事件在休眠时由系统闹钟唤醒，可能晚几分钟，最多补查 30 分钟。权限须在系统设置由持有人授予，停用入口停止本机监听。

「手机 Linux」使用 APK 自带 `libtawcroot.so`，校验下载 Ubuntu Base 24.04.4 ARM64 后安装到独立私有目录，可安装 Python3/Git 和指定 apt 包。在 `/work` 首次预置工作流与 `field-log-timeline`，保留已存在文件。命令取消只回收本实例启动的进程树。此环境不依赖 LargeDroid。在 Linux 管理页按需安装 TigerVNC、xterm 和字体后，可打开内置图形窗口。Xvnc 使用显示号 `:72`，仅在手机回环端口 `5901` 接受连接，每次窗口使用独立临时口令。退出窗口会关闭对应会话。

工作流使用原生 `alook todo` 与 `alook page`，不依赖 Nuphos 子任务协议。

## 查看和接管虚拟屏

在手机上点「手机控制」通知，或打开手机设置里的「手机画面」，可以看到虚拟屏的实时画面、Bot 最近的操作，以及「接管到主屏」「交还到虚拟屏」「停止控制」。Bot 在等你确认时，这里直接显示「去确认」。画面只留在手机上，不需要共享。

Bot 操作虚拟屏时，屏幕边上会自动出现「实时小窗」，显示画面、正在做的一步和一个按钮（接管、交还或去确认）。小窗可拖动并贴边，点画面打开大图，点 ✕ 关掉这一次，Bot 停下 1 分钟后自动消失。在「手机画面」里可以关闭这个功能。画面每秒约刷新 2 次，是连续截图，不是视频。

在桌面查看：连接这台手机，启用虚拟屏并打开手机控制，在「手机画面」点击「向本人桌面共享虚拟屏」并确认。桌面进入 Machines，在同一账号的在线 Android 机器上点击「查看手机画面」。画面约每秒刷新一次，同时显示最近的操作，后台标签页暂停。

- 接管会立即暂停 Bot，把应用移到手机主屏。桌面和手机都能接管和交还，桌面接管不需要先共享画面。手机锁定时不能移动应用，Bot 这时也不能操作。
- 交还后，还在运行的 `alook screen` 任务会重新读屏并自己接着做。接管时间超过这次运行的，对 Bot 说一声，它用 `alook screen continue` 继续。
- 锁屏、接管期间，以及遇到需要本人确认的界面时，桌面只显示原因，不回传画面，之后自动恢复。结束控制、虚拟屏断开或手机连接断开后需要重新共享。
- 桌面画面只能看，点击画面不会操作手机，确认也只能在手机上做。

预览使用机器现有的 WebSocket。服务端按账号和机器校验，不把画面和操作写入消息、D1 或 R2。操作记录只在手机内存中保留最近 20 条，会包含输入的文字，密码框除外。

## 文件传输

Machines → File transfer 提供 Web / Desktop 收件箱，所有者登录的网页与桌面共用，文件在 24 小时后过期。网页发送时显示上传百分比，可中途停止；「已发送」列出 24 小时内发出的文件、对方是否已下载，并可撤回。网页选择文件夹时，空子目录不会随浏览器文件列表传入，如需保留请先压成 ZIP。

在手机上打开「文件传输」即进入原生收件箱，通过系统选择器选一个或多个文件（一次最多 20 个），或选一个文件夹，确认目标机器后发送，过程中显示百分比。目录自动打包成 ZIP，单个文件上限 100 MB。手机与服务器保持连接时，收到新文件会弹出通知，点按进入收件箱。在手机收件箱刷新并下载，文件经长度和 SHA-256 校验后保存到下载目录的 Alook 文件夹。不再需要的文件可在收件箱删除，已下载的文件不受影响。每台配对手机独享自己的收件箱。同一账号的另一部手机及 LargeDroid 中单独配对的 Linux 机器无法读取发给本机的文件。

## 语音与视频通话

打开与 Bot 的私聊，点右上角的电话或摄像机图标。说的话由手机的系统语音识别转成文字，停顿约 1 秒后作为私聊消息发出；Bot 的回复仍写在聊天里，并由系统文字转语音朗读。朗读时不收音，点「打断」可立即说话。打开摄像头后，每句话附当前画面，不传输连续视频，也不录音、不录像。

服务端配置了快思考模型时（见 `scripts/private/README.md`），说完后先由它立即回应，Bot 随后像人一样补充或纠正。

服务端还配置了语音识别时，改为一条长连接：声音实时发给服务器识别，不再依赖手机的语音识别；配置了朗读服务时可以随时插话。外放时如果 Bot 被自己的声音打断，请改用耳机。连不上时退回上面的方式。

首次通话会请求麦克风和摄像头权限。手机没有语音识别服务时，通话界面改为打字，回复仍会朗读。离开 Alook 时停止收音，回来后继续。识别服务由系统决定，可能联网处理语音。

## 构建与验证

工具链使用本地 JDK 21、SDK 36、Build Tools 36.0.0、NDK 29.0.13846066 和 Rust aarch64-linux-android。签名材料由 `~/.config/alook-private-signing` 保管。以下构建不安装、不发布：

```sh
source .git/dev-tools/android/env.sh
python3 scripts/private/android.py 0.1.133 init
(cd "$APP/.." && ./gradlew :app:testArm64DebugUnitTest -x :app:rustBuildArm64Debug)
python3 scripts/private/android.py 0.1.133
apk="$APP/build/outputs/apk/universal/release/app-universal-release.apk"
apksigner verify --print-certs "$apk"
```

首次 Rust/Tauri 生成不能与 Gradle 单元测试并发。已有原生 release 产物后直接重打 Kotlin APK 时，Gradle 需显式传 `-PabiList=arm64-v8a -ParchList=arm64 -PtargetList=aarch64`，否则 universal 会携带依赖中的其他 ABI。`android_overlay.py` 只复制已列目录的 Kotlin、测试、AIDL、XML 资源、assets 与 ARM64 JNI，未知目录及逃逸符号链接拒绝。映射验证用 `python3 -m unittest discover -s scripts/private -p '*_test.py'`。PDFBox 的可选 JPEG2000 图片解码器未打包，release 仅对其单类引用应用 R8 缺失规则，PDF 文本提取仍使用真实 PDFBox。

Linux 载荷可用 `scripts/private/linux-host/build.sh <tawc-source> <jni-output>` 编译，再设置 `ALOOK_LINUX_JNI=<jni-output>` 覆盖默认载荷。随包保留 Nuphos、应用指南及 tawc 的许可和来源说明。

APK 私服更新清单为 `https://agents.gewulogic.com/private-android/latest.json`，更新检查固定 HTTPS 域名、SHA-256、包名、版本和签名，系统安装器保留最终确认。另行获得发布授权后才运行 `python3 scripts/private/android_publish.py "$apk"`；USB 同签名覆盖安装是独立的真机验收动作。


## 本机运行环境

使用未构建过的版本号。产物放在 .git/dev-tools/private/phone-daemon-build。

```sh
source .git/dev-tools/android/env.sh
export PATH="$PWD/.git/dev-tools/node_modules/.bin:$PATH"
export ALOOK_ANDROID_DAEMON=1
VERSION=0.1.138
pnpm --filter @alook/agent-driver build
python3 scripts/private/daemon.py "$VERSION"
python3 scripts/private/android.py "$VERSION"
```

同签覆盖升级，保留应用数据。已有 Ubuntu 可直接使用。新设备从工作台打开 Linux 终端安装 Ubuntu，在「本机连接与状态」配对一次。

打开「手机设置 → 本机运行环境」，选择「准备并启动 Linux 服务」、「安装 DeepSeek Harness (dsh) 并启动」或「安装 Codex CLI 并启动」。内置 Node.js 已升级至 `v24.24.0`（升级时保留原有已装 CLI）。「启动 App 自动拉起」默认开启：已安装 Ubuntu 并完成本机配对后，打开 Alook 会自动在后台拉起 Linux 服务并上报已装 CLI；手动点「停止服务」后本次进程内不会立即重拉，可在页面开关切换。在同一张 Android 机器卡查看已探测的 CLI。也可在终端安装其他受支持的 CLI，重启服务后重新检测。检测版本无需登录模型。停止 Linux 服务后手机控制仍可独立连接。

模型连接在服务运行中也可直接编辑。Codex 支持 ChatGPT 设备码或兼容 Responses API 的第三方 HTTPS 地址（如 https://api.openai.com/v1），认证保存在应用私有 `noBackupFilesDir/rt` 目录并在启动时挂载为 `CODEX_HOME`；运行中修改 Codex API 连接后会自动重启服务生效。DSH 模型源支持 DeepSeek 官方与任意第三方服务商（OpenAI Chat Completions / OpenAI Responses / Anthropic Messages / Google Gemini，公网须 HTTPS、本机/内网支持 HTTP），密钥保存在容器内 `/root/.dsh/.env`（`0600` 权限，不上传私服），第三方路由与默认模型写入 `/root/.dsh/cordis.patch.yml` 的受管区段，运行中修改无需重启服务，新会话与模型列表探测即刻生效。原 Ubuntu 和 `/work` 保持不变。只使用自己信任的程序和服务。
