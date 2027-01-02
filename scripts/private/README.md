# Alook 发布

此目录服务于当前 Mac Apple Silicon 、gewu-office Linux x64 和 K70 LargeDroid ARM64。桌面安装包面向构建者的 Mac 用户目录。私服只分发 Alook 更新，机器上的 Node、Codex、Claude 等工具仍单独维护。

## 发布

从已安装工作区依赖、Bun、Node、Rust、OpenSSL 3 的签名 Mac，在仓库根目录执行。替换示例版本号，使用比当前版本更高的三段式数字版本。不要覆盖已发布目录。确认本地改动都允许进入构建。构建目录位于 .git/dev-tools/private。

```sh
export PATH="$PWD/.git/dev-tools/node_modules/.bin:$PATH"
version=0.1.113
node scripts/private/reject-test.mjs &&
python3 scripts/private/daemon.py "$version" &&
python3 scripts/private/build.py "$version" &&
python3 scripts/private/publish.py "$version"
```

Mac 的 ~/.config/alook-private-signing 保存桌面与 daemon 的独立签名密钥。仅本机所有者可读，私钥未设置额外口令。切勿发给服务器或放入仓库。轮换时需先用旧密钥签发包含新公钥的过渡版本，丢失密钥则需重新安装信任根。

发布通过 SSH 上传到 private 的 /srv/alook/updates，校验后切换 current。TLS 虚拟主机在反向代理前包含 /srv/alook/updates.conf，对应本目录 updates.conf。清单和应用包可凭 HTTPS 地址直接读取，不含机器配对信息或签名私钥。私服不接受 HTTP 上传。桌面只分发 darwin/aarch64，版本高低由 Tauri 比较。daemon 对下载地址固定域名，拒绝重定向，验签版本与摘要后校验实际字节。更新时无需从 npm 安装依赖。

## 使用与恢复

桌面使用 Alook 菜单的 Check for Updates，确认后按提示重启；下载进度显示在程序坞图标、菜单栏图标旁和该菜单项里。daemon 通过 Machines 的机器版本更新入口或已登录用户的 POST /api/community/machines/{id}/update 操作。先确认没有执行中的任务。第三方运行时的 Update agent 不属于 daemon 升级。

受管机器使用 ~/.alook-private/runtime 指向 releases 下的版本。bootstrap.sh 仅用于本次已有 0.1.109 配对的初始迁移，不用于后续更新。gewu 由 systemctl --user 管理 alook-private，ExitType=cgroup 允许替换子进程继续运行。以机器在线状态、daemon.pid 和 update.log 为准。Mac 使用 ~/.alook-private/alook daemon list 查看状态。

出错时先检查各机器 data/daemons 下的 update.log 和当前版本。发布回退只改变服务端清单，客户端不会自动降级。优先将旧代码用更高版本号重新发布。若需离线恢复，在无任务时停止对应 daemon，恢复 runtime 到本地上一版，保留 data 和配对信息，再以原机器 ID 启动。已存在的同版本目录会阻止重复解压，重试前先核实该目录未被使用并移至备份位置。桌面退出后可从 .git/dev-tools/private/bootstrap/macos 恢复签名过渡版。

## K70

手机现有 LargeDroid sequoia 环境用 `~/alook-dev-1222/private-run` 启动已配对的私服 daemon。脚本的仓库副本是本目录的 k70。检查运行状态用 `~/alook-dev-1222/private-run daemon list`。手机的私服版本目录为 ~/alook-dev-1222/managed/releases，managed/runtime 指向已启用版本，独立数据目录为 private。official 属于官方配对，qa-state 属于隔离验收，不混用。脚本依赖原有 bin 里的 ARM64 Node、Codex 及手机本机登录。手机重启后需先启动 LargeDroid 环境。


## 迁移基线与自启

迁移从 `dev` 的现有工作区继续，原有 Daemon 私人群聊、凭据转发、手机 CLI 与 `scripts/private/` 改动均保留。实施前差异和私有文件清单在 `/tmp/alook-nuphos-migration/`；该目录是本机临时证据，不能替代源码备份。同步时复制本目录，保留签名材料与运行数据在原机器，不将凭据放进 Git；上游变基后先运行 `node scripts/private/reject-test.mjs` 与 `pnpm check`，再构建隔离副本，发布仍走既有流程。

自启由 Alook 内建 daemon 管理，桌面在 Machines 的本机卡片选择 Startup，安装后可切换、刷新状态或卸载。只对当前账号配对的本机展示。命令行与桌面共用以下入口，`--id` 取自 `daemon list`；只保存一个配对时可以省略。

```sh
~/.alook-private/alook daemon autostart install --id <machine-id> --base-dir ~/.alook-private/data
~/.alook-private/alook daemon autostart status --id <machine-id> --base-dir ~/.alook-private/data
~/.alook-private/alook daemon autostart disable --id <machine-id> --base-dir ~/.alook-private/data
~/.alook-private/alook daemon autostart enable --id <machine-id> --base-dir ~/.alook-private/data
~/.alook-private/alook daemon autostart uninstall --id <machine-id> --base-dir ~/.alook-private/data
```

Mac 使用按目录和机器隔离的 LaunchAgent，Linux 使用可用的用户 systemd，否则使用 XDG 桌面自启。配置位于 `<base-dir>/daemons/<machine-id>/autostart.json`，Mac 登录启动日志在同目录 `autostart.log`。启动复用已保存的配对和 launch record，同 ID 在线则跳过；关闭和卸载不停止当前 daemon、不删除配对。系统项缺失、变更或注册失败会显示修复状态，不将配置开关当成已成功注册。

旧 Mac LaunchAgent/XDG 项的一次性清理由 `cleanup-legacy-autostart.mjs` 单独处理，内建安装不再迁移私服项。先运行 `node scripts/private/cleanup-legacy-autostart.mjs --base-dir <目录> --id <machine-id>` 预览；确认新自启状态正常后加 `--apply` 清理。脚本只删除启动参数严格匹配本目录旧脚本的已知私有项，执行清理前通过私人 CLI 确认新自启已启用。`mac-autostart.sh` 和 `k70-autostart.sh` 仅为调用同一内建命令的兼容入口，不再安装辅助脚本或维护另一套启动判断。K70 使用 `~/alook-dev-1222/private-run daemon autostart <action> --base-dir ~/alook-dev-1222/private`；LargeDroid 用户环境和桌面会话仍是 XDG 前提。Windows 本轮返回不支持。冷启动/登录和手机实际会话在最终真机验收中单独记录，构建或 DOM 测试不代表真实自启通过。

Homebrew Cask 的 `codex`、`claude-code`、`claude-code@latest` 仅在 macOS 标准根目录且对应 `bin/brew` 可执行时可通过运行时更新入口升级；Cellar、非标准根目录和应用托管 Codex 不自动升级。这里只增加实现，尚未对真实安装执行 `brew upgrade`。


Codex 的 `append_only` 会话默认通过 `config/read` 读取有效 `developer_instructions`，在其后追加 Alook 内容；新建与恢复使用同一合并逻辑，不写 `~/.codex/config.toml`。显式设置 `ALOOK_CODEX_INHERIT_INSTRUCTIONS=0` 可关闭继承，自启安装会保存该关闭设置。读取配置失败会发出 warning 并继续使用 Alook 指令启动；运行中的 daemon 需在另行授权刷新后才会使用新行为。

## Page Host 与待办迁移

`serve.cjs` 是包含 Page Host 的可重放自托管入口，参数是已经准备好的私有 Worker 配置目录，其中须含 `web`、`email-worker`、`ws-do`、`queue-worker`、`api`、`page-host` 六个目录和各自 `wrangler.toml` 或 `wrangler.jsonc`。依赖沿用现有私服构建环境的 Miniflare、Wrangler 与 esbuild。配置内数据库、R2、Durable Object 类及服务绑定应保持一致，不能用生产数据验证新拓扑。

```sh
ALOOK_PUBLIC_URL=https://agents.gewulogic.com \
ALOOK_PAGE_ORIGIN=https://pages.example.com \
ALOOK_CONTENT_ORIGIN=https://content.example.com \
node scripts/private/serve.cjs /absolute/path/to/prepared-state
```

已有五个 Worker 的安装可沿用 ALOOK_SELF_HOSTED_DIR，启动器从 API 的 wrangler.toml 读取 ALOOK_PUBLIC_URL，环境变量优先。未准备 page-host 目录且未声明页面域名时，保留五个 Worker 和关闭的 Page Host 绑定。准备了独立 Page Host 时须配置两个页面域名。

入口监听本机 15210–15215，最后一个端口用于 Page Host。`ALOOK_PUBLIC_URL` 必须设为浏览器访问的公网源，API 仅信任该明确配置的源，不从转发头推导可信源。Nginx 的代理 location 应包含 `include /absolute/path/to/scripts/private/proxy-headers.conf;`，以透传 `Host $host` 与 `X-Forwarded-Proto $scheme`；更新在线 Nginx 仍须单独执行并验收。`ALOOK_WEB_ORIGIN`、`ALOOK_PUBLIC_SHARE_ORIGIN` 与 `ALOOK_EMBED_ORIGINS` 可按部署域名显式传入。域名、反向代理、TLS、CSP 与受信来源配置须使用实际批准的私服设置，启动命令不会配置 DNS，也不会自动更新在线服务。停止进程会关闭本实例 Workers；D1/R2/DO 状态保留在准备目录的 `web/.wrangler/state/v3`。

结构化待办新增迁移 `0166_community_todos.sql`，须随批准的后端更新应用迁移。仅发布 APK 不会启用新 API。Bot 可在本人私聊或私人群聊调用 `alook todo add/list/update/done/reopen`，列表支持 `--completed` 与 `--cursor`。到期写入唯一私聊提醒，并通过现有 daemon wake 唤醒 Bot；消息写入与待办标记同一 D1 事务，离线机器依靠已有未读拉取恢复，在线 WS 唤醒为 best-effort；无论机器是否在线都会尝试向 Owner 广播未读，不保留每 10 秒轮询的待办派发队列。原有日程与待办共享最早闹钟，待办完成/清期不会删除仍有效的日程闹钟。

个人工作流示例在 `personal-workflow/`。使用 `node --test scripts/private/personal-workflow/timeline.test.mjs` 验证，默认使用本机 Chrome；测试保留 HTML/Python 字面筛选一致性、异常时间和不执行输入 HTML 的检查。原 Nuphos skill 安装接口不属于迁移范围，未复制其接口测试，页面发布仍复用 Alook 现有 Page 测试。


带到期时间的 Todo 创建、到期时间或状态变更的成功响应表示闹钟同步已经得到确认；无到期时间的创建、纯改标题不依赖闹钟服务。无参 `reopen` 会清除旧到期时间，需要新提醒时显式传 `--due-at`。若持续失败返回 `TODO_REMINDER_UNCONFIRMED`，待办可能已经保存，错误 hint 会给出 ID：不要再次 `add`，用该 ID 的 `update --due-at <原时间>` 重试或 `--clear-due` 清除提醒。CLI 对一次 add 的短暂故障重试复用同一个 Idempotency-Key，后端幂等重放仍会重新确认闹钟。API 请求失败且客户端随后消失的未确认注册不属于自动恢复承诺。

## 笔记与收藏

新增迁移 `0172_community_notes.sql`，须随后端更新应用。网页「日程 → 笔记」和手机「记一下」把内容交给本人的一个助手：后端先以 `organizing` 状态保存原文，再在本人与该助手的私聊中发一条整理请求；消息没有送达时笔记仍保留，网页显示「未送达」，可点「重新整理」。助手使用 `alook note list|tags|get|add|save|archive|restore` 整理，删除只能由本人在网页操作。笔记按 Owner 隔离，删除助手不影响笔记。旧版 Daemon 没有 `alook note`，更新前笔记会一直停在「整理中」。

**共享记忆**：带「共享记忆」标签的笔记只有一条，写的是所有 Bot 都用得上的事（称呼、偏好、正在办的事）。Bot 开新会话时先读它；本人和 Alook 通话时，前 2000 字会同时交给语音模型和快模型。代打电话不带，因为对方是外人。在「笔记」点「共享记忆」，默认助手会写一条草稿；本人看过并打开「启用共享记忆」才生效。只有本人能打开或关闭，Bot 也不能把它归档；打开后，只有本人和默认助手能改正文，其他 Bot 会收到 403，把知道的事留在自己的记忆里。新打开一条时，旧的那条自动取消。迁移 0174 会去掉旧笔记上的同名标签，避免 Bot 以前随手打的标签直接生效。

**默认助手**：新增迁移 `0174_community_default_bot.sql`，须先于后端执行。本人在「通话」菜单里选，存在服务器上，网页、桌面和手机网页共用。通话中没点名的事、「记住……」和共享记忆都归它；只有一个 Bot 时不用选。没选过时，第一个被请来整理共享记忆的 Bot 就是默认助手。安卓应用自己的「默认助手」设置还没有接到这里。

Linux 用户服务在 systemd 250 及以上使用前台 daemon 和 ExitType=cgroup，保留升级替换进程。启用自启时服务退出 10 秒后自动重启。关闭或卸载不打断当前连接，后续停止时不再拉起。已有 oneshot 单元需通过新版 daemon 重新安装，并在机器空闲时切换到新服务。LargeDroid 没有用户 systemd 时使用 XDG 登录自启，依赖 Linux 桌面会话。

## 虚拟屏预览、Linux 窗口和设备文件

手机操作见 [Android 使用说明](android/README.md)。虚拟屏预览需要同时更新 Web、API、WS DO 和 APK。文件收件箱需要先应用 `0167_community_device_files.sql` 与 `0170_community_device_file_sender.sql`，并把 Nginx 对 `/api/` 的 `client_max_body_size` 设为 `100m` 以上，否则较大的文件会被拒绝（413）。手机 APK、`alook` 命令行与服务端须一起更新，旧版客户端无法读取超过 16 MiB 的文件。API 使用已有的 `COMMUNITY_MEDIA` 存储桶。对外站点地址由 `ALOOK_PUBLIC_URL` 指定。私服启动器和托管 Worker 的定时任务每 15 分钟分批清理到期文件，满 24 小时的条目即不可再下载。收件箱只列出最近 100 条未过期文件。

在已配对机器的本地终端运行以下命令。多个配对时在 `file` 后增加 `--machine <本机配对ID>`。所有接收设备（包括 Android 手机）都使用 targets 返回的实际配对 ID。

```sh
alook file targets
alook file send ./report.pdf --target <手机配对ID>
alook file send ./work-notes --target <目标机器ID>
alook file inbox
alook file download <文件ID> --out ./received.zip
```

下载不会覆盖已有文件。只在本地终端使用机器配对凭据，受管 Bot 与工作线程不能直接调用这组文件命令。

## 操作手机和 Mac 的屏幕

已授权的 Bot 用 `alook screen do "在微信里打开和张三的聊天"` 操作屏幕。快模型逐步看屏幕、操作并检查结果，Bot 只在结束时收到一次答复。目标设备在 Bot 设置的「可访问设备」中勾选。

- 与通话共用同一个快模型，即 `api` 上的 `CALL_QUICK_BASE_URL`、`CALL_QUICK_API_KEY`、`CALL_QUICK_MODEL`、`CALL_QUICK_OPTIONS`，须能看图。没有设置时返回 `SCREEN_MODEL_MISSING`。旧的 `SCREEN_MODEL_*` 和 `SCREEN_LOCATE_*` 不再读取。
- 每一步都带上主人与 Bot 最近最多 20 条私聊（含通话记录）、任务前几部分的结果和当前屏幕文字。文字不够用，或上一步没成功时，再加一张截图。
- 长任务分成几部分做。每次最多运行约 90 秒，进度存在 Bot 所在电脑，用 `alook screen continue <编号>` 接着做，`alook screen do "<目标>" --task <编号>` 做下一部分，`alook screen tasks` 查看，`alook screen stop <编号>` 停止。
- 主人在私聊或通话中说了新的话，任务会在下一步之前暂停，等 Bot 读过再继续。断网和模型出错会自动重试；断开时正在做的一步不会直接重做，而是先看屏幕。

私服启动程序已转发这些变量。上述私聊、屏幕文字和截图会发给所配置的模型服务。更新时服务端、`alook` 命令行、APK 和 Mac 桌面应用须一起更新。

发送、支付、删除、拨打、授权等操作由设备自己识别，每次都要本人在设备上确认，90 秒无人处理即作废，模型和 Bot 无法跳过。识别依据是按钮文字、控件名和未发出的草稿，名称含糊的按钮仍可能漏判，重要账号请留意。

### Mac

1. 打开 Alook 桌面应用，在菜单栏图标中勾选 **Allow Bots to Control This Mac**。
2. 按系统提示在「隐私与安全性」中允许「辅助功能」和「屏幕录制」。后者用于截图和文字识别，授权后可能要重开应用。
3. 再次点击该菜单项即可停止。每次启动应用都默认关闭，网页和 Bot 不能打开它。

桌面应用须保持运行，daemon 通过 `~/.alook/screen-control/control.sock` 转交操作，仅限同一系统用户。密码框不读取；系统密码弹窗、登录窗口、钥匙串和密码应用不操作；系统设置里的点击都要确认。屏幕锁定时拒绝执行。

## 通话

入口只有一个「通话」菜单：和 Bot 的私聊右上角打开时，对方是这个 Bot；侧边栏打开时，对方是默认助手。里面有语音通话、视频通话、通话助手（在安卓应用里，和别人通话时旁听或代聊）和旁听会议。通话窗口可以拖动和最小化，不挡主界面；切换页面不会断，只有点挂断才结束。通话和旁听会议不能同时进行。

通话分两路。快思考由云端快模型立即回应：简单的事直接答完，要查、要算、要动手的只先应一声，不猜结果。慢思考是 Bot 本身，收到原话、清晰画面和快思考说过的内容，做完再说结果；没有要补充的就不出声。

配置语音识别后，整通电话走一条 WebSocket（`/api/ws/call`），由服务端决定何时说什么：

- 听到你大概说完就开始想，确认说完就出声；你接着说则作废重来。
- 可随时插话，说到一半会停下，并记住你听到了哪里。“嗯”“对”之类的应声不算插话。
- Bot 的回复到达后，由决策层结合对话和前后画面决定跳过、补充、纠正，或说明是在讲刚才的事。纠正会在当前这句说完后插入。判断不出时照常说。

连不上或未配置时，自动改用手机自带的语音识别和朗读，不能插话。

设置都写在环境变量中，重启后生效。密钥只保存在服务端，勿写入仓库。用 `wrangler` 部署时，除 `CALL_QUICK_*` 需要 `api` 和 `ws-do` 各设一份外，其余只设在 `ws-do`。

### MiniCPM-o 5.5 实时语音和视频

只在 `ws-do` 服务端设置 `CALL_LIVE_MODELBEST_API_KEY` 即可启用 [ModelBest 实时协议](https://platform.modelbest.cn/console/docs/api/o5_5)。私服启动程序已转发 `CALL_LIVE_*`。它优先于其他实时通话配置，默认连接 `wss://api.modelbest.cn/v1/realtime`；用国际站（`platform.modelbest.ai`）的密钥时，另设 `CALL_LIVE_MODELBEST_URL=wss://api.modelbest.ai/v1/realtime`，快模型的 `CALL_QUICK_BASE_URL` 和密钥也要一起换。使用 `MiniCPM-o-5.5` 的 FC 双工。无需设置其他模型或把密钥交给浏览器。移除该变量并重启通话服务可恢复原配置。

- 通话带入最近最多 6 条文字上下文和共享记忆。中途换连接（例如开关摄像头）时，带上本次通话最近的对话，最多 16 条；之前的画面不保留。语音使用 `audio`。选视频通话、打开摄像头或选择并授权共享屏幕后，收到画面才切到 `omni`，每秒将一秒声音和一张 JPEG 发给 ModelBest。画面静止时复用当前帧，关闭或撤权后清除画面。切换模式需重建上游连接，可能有短暂停顿。
- 画面保持原来的长宽比，不加黑边。平时发小图（长边 640）；画面停稳后，或一直在动时每 3 张，补发一张清晰图（长边 1280），并允许模型分 4 块看。清晰图每张只给一次，模型会记住。画面里的字由语音模型自己念；它同时又交出去时，快模型也拿到清晰图，语音模型已经答完的就不再派给 Bot。快模型没答上来时（它的服务会拒绝带姓名和电话的图，请求太多也会拒绝），也先让语音模型念，念不出才派给 Bot。ModelBest 要求视频会话每秒都有画面，少发会断线。
- 官方规定服务每 10 分钟结束一个会话。通话到 8 分钟后，等没人说话也没有事在等回答时换到新会话，最迟 9 分半；带上最近的对话和正在盯的事，对方基本听不出来。
- 语音模型的提示词改动前先用录音对比，不要凭感觉改。例如官方演示里的“前台协议”加上后，说话中间一停顿它就把前半句交出去，后半句丢掉，所以没有用。
- 让它“盯着画面，看到红色杯子就告诉我”“水开了叫我”：由语音模型自己盯，出现时主动开口；没开画面会先请主人打开。说“不用盯了”就停。同时只记一份，再加一件会合在一起。换会话、断线重连后接着盯；盯着的时候，10 分钟没人说话也不会断开（仍以 60 分钟为限）；已经提醒过了，就照常断开。
- 主人一开口，页面立刻把 Alook 的声音压到两成，不等服务端判断；只是“嗯”一声就恢复，真要打断时由模型停下。电视、街上这类一直不停的声音，最多压低 2 秒。
- 同时配置 `CALL_QUICK_*` 后，MiniCPM 只直接回答寒暄和看得见的画面，其余问题连同尽量照抄的原话交出来处理。说得明白的事（查、搜、改、写、发、记住，或点名让谁做）由固定规则直接交给 Bot，不等快模型；其余由快模型先判断是转交、自己答、催办、取消，还是不用回应，超过 6 秒、出错或只说“我马上去办”时就转交。它需要能看图。原话是 MiniCPM 复述的，可能有误。它嘴上答应去办却没有转交时，1.5 秒后提醒它，6 秒后由程序直接转交；那句话里听不出是什么事，就请本人再说一遍。
- 转交给谁：点了名就给那个 Bot，没点名给这通电话的 Bot。请求发到对方私聊，附上开口那一刻的画面；通话窗口列出每件事的进度和用时。刚交出去只说“已经发给它了”，Bot 真正开工后才说在办；20 秒没动静或 Bot 连不上，就直说并问要不要换一个 Bot，答应了就带着原话和画面转过去，并告诉原来的 Bot 不用办了。Bot 引用这条消息回复才算结果，“收到，我看看”不算；没有引用时，等它停下 3 秒后取最后一条，办完后再补的也会念。几个结果同时到时逐个念。
- MiniCPM 每秒能写的文字有限（听时 45 个 token），所以转交时只写原话，单看原话不懂时才另写一份整理后的要求。快模型的答案、“谁在办了”都作为这次 `ask_chat` 的结果返回；换了会话或过后才来的结果用外部事件告诉它。
- 交给别的 Bot、原话又没说清指什么时（“让小林改一下那个”），消息里会附上这通电话里前面最多 4 句话。说得清楚就不附，通话之前的私聊内容也不附。
- 结果在 MiniCPM 开口念时才算说过。开关摄像头、断线重连时还没开口的，换到新会话里再说；被打断时不重发，因为模型手里已有这个结果，重发会念两次。7 秒没有开口就换一个会话（有人在说话时最多等 20 秒）。
- ModelBest 每秒只收一段声音，停顿后一次最多三段，超出就断线（`input_rate_exceeded`）。所以没得到确认的最多两段；网络卡住时先不发，恢复后从最新一秒接着发，8 秒没有确认就重连。日志 `call_finished` 的 `heldMs` 是一共停了多久。
- 一把 ModelBest 密钥目前只允许 2 路实时会话同时进行，代打电话的备用会话也占一路；快模型 `MiniCPM-V-4.7-35B-A3B` 每分钟 30 次。超出时返回 429：实时会话会重试，快模型会直接转交 Bot。用它做快模型时，设 `CALL_QUICK_OPTIONS={"chat_template_kwargs":{"enable_thinking":false}}`，否则首字要多等一秒以上。
- 没有快模型时，简单交流直接播放回答，需要交办时，模型通过 `ask_chat` 将整理出的请求发回当前私聊，沿用原有的截图和消息发送流程。私聊中的回复作为外部事件回到通话。模型输出的任务文字可能与说话原文有差异。
- 代打电话时，MiniCPM 有时说完一句后不再说下一句。因此从第二句起，每给它一句话就同时备一个新会话：它没开口就换过去（最多等 3 秒左右），开口了就关掉备用的。新会话会带上 AI 和对方最近的 20 句话，不带机主说的；想下一句的快模型一直有完整记录。会话中途断开会自动重连，连续三次很快断开才结束。服务端日志 `session_broke` 记下断开的原因，`phone_line_begun` 记下多久开口，`session_units` 每秒一个字母（l 在听、s 在说、p 停顿、e 说完，大写表示有声音，`*` 表示转交了对方的话），都不含说话内容。
- 上游失败会走原有的重连和设备回退。若另行配置了 `CALL_QUICK_*`，设备回退仍可使用该快模型。未配置 MiniCPM 时沿用下列服务。

### 快模型（快思考和决策层）

- `CALL_QUICK_BASE_URL`：兼容 OpenAI Chat Completions 的地址，到 `/v1` 或同级为止，不含 `/chat/completions`。
- `CALL_QUICK_API_KEY`：该服务的密钥。
- `CALL_QUICK_MODEL`：模型名。视频通话需要能看图的模型，选首字延迟低、可关闭推理的。
- `CALL_QUICK_OPTIONS`：可选，附加到请求的 JSON，例如用来关闭推理。各家参数名不同，以其文档为准。

2026-12 的推荐配置（务必关闭推理，否则首字会慢数秒）：

```
CALL_QUICK_BASE_URL=https://api.openai.com/v1
CALL_QUICK_MODEL=gpt-6-luna
CALL_QUICK_OPTIONS={"reasoning_effort":"none"}
```

Claude 的 OpenAI 兼容接口会忽略 `reasoning_effort`，目前不适合用在这里。

### 上网搜索（可选）

设置后，天气、新闻、赛果、价格这类搜一下就知道的事，由快模型搜索后直接在通话里回答，不用等 Bot；搜不到、日期对不上、要比较很多资料或要写成文件的，仍交给 Bot。不设置时照旧全部交给 Bot，界面上没有区别。只设在 `ws-do`。

- `CALL_SEARCH_API_KEY`：[Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search) 密钥。
- `CALL_SEARCH_URL`：可选，接口相同的其他地址，默认 `https://api.tavily.com/search`。

发给搜索服务的只有快模型写的搜索词，不含声音、画面和对话，但搜索词里可能有主人提到的名字和地点。含邮箱或 9 位以上号码的词不会发出去，改交给 Bot；点名让某个 Bot 去查的也不搜索。

### 决策模型（可选，代打电话时判断意图）

代打电话时，有人开口后要先判断意思：接着说、让对方说完、安静等，还是回应。不设置时，由快模型在想下一句的同一次请求里判断。设置后，决策模型和快模型同时问：决策模型有七成以上把握说不用回应，就立即照办，并取消快模型那次请求；其余情况，包括出错或超过 1.5 秒，都按快模型的结果。

接口是 [System One](https://docs.typesafe.ai/api/system-one) 的 `choice`：给出几个选项，模型选一个并返回每项的概率，不生成文字。聊天模型不能用在这里。三项都要设：

- `CALL_DECISION_URL`：完整地址。例如 TypeSafe 的 `https://api.typesafe.ai/v1/systemone`、[OpenRouter](https://openrouter.ai/docs/guides/features/decisions) 的 `https://openrouter.ai/api/v1/decisions`，或自己用 vLLM、SGLang、Ollama 开的 `/v1/systemone`。
- `CALL_DECISION_API_KEY`：该服务的密钥。自己的服务不用密钥时，随便填一个词。
- `CALL_DECISION_MODEL`：模型名，例如 TypeSafe 的 `jev-1.16.0`。写固定版本号，免得判断随升级变化。

它收到这个电话要办的事、最近 8 句对话和正在说的话，收不到「可以告诉对方的信息」。只设在 `ws-do`。服务端日志 `phone_words_judged` 记下它每次的选择、概率和耗时，`phone_words_weighed` 记下最后按谁的、结果和总耗时，都不含说话内容。

### 语音识别（开启长连接）和朗读

- `CALL_EARS_API_KEY`：Deepgram 密钥，使用 Flux 多语言模型。可用 `CALL_EARS_URL`、`CALL_EARS_MODEL` 改地址和型号。
- `CALL_VOICE_API_KEY`、`CALL_VOICE_ID`：Cartesia 密钥和音色编号。中文通话请选中文音色。可用 `CALL_VOICE_URL`、`CALL_VOICE_MODEL` 改地址和型号。不设时由手机朗读，朗读时不收音，也就不能插话。

### 整体换成 GPT-Live 或 Sophon（可选）

- `CALL_LIVE_API_KEY`：设置后，听、快思考和说都交给这个模型；要动手的事转给 Bot，画面由快模型看。连不上时退回上面的分步方式。
- `CALL_LIVE_URL`：默认 OpenAI。Sophon 填 `ws://主机:8780/v1/live/sessions`，密钥填任意非空值。
- `CALL_LIVE_MODEL`、`CALL_LIVE_VOICE`：可选，型号和音色。

### 限制与数据

只有 Bot 的所有者能用。每人每分钟最多开始 12 次通话；一通最长 60 分钟，10 分钟没人说话会自动静音，点麦克风继续。

声音经服务器转给语音识别服务；说的话、通话前最近 16 条私聊、本次通话最近的对话、Bot 在通话中的回复和最多 3 张画面小图会发给快模型；要读的文字会发给朗读服务。使用 GPT-Live 或 Sophon 时，声音和对话直接发给它。服务器不保存声音和画面小图；对话文字和说话时的清晰画面会发到私聊。开启上网搜索后，搜索词会发给搜索服务。页面会告诉服务器主人所在的时区，只用来算日期和时间。快模型直接答完的问答以「📞 通话记录」存入私聊，不唤醒 Bot，Bot 下次收到消息时一起读到。语音模型自己说的话，每次提问前最近的 2 句会一起存入；只有寒暄的通话不保存。共享记忆会发给语音模型和快模型。

反向代理需要让 `/api/ws/call` 支持 WebSocket 升级，设置与 `/api/ws/user` 相同。
