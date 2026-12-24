package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

class RuntimeSettings : Activity() {
    private val linux by lazy { PhoneLinux(this) }
    private val account by lazy { RuntimeAccount(this) }
    private lateinit var palette: AlookPalette
    private lateinit var column: LinearLayout
    private var editing = false
    private var snapshot = ""
    private var watcher: View? = null

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT) { leave() }
        }
        overview()
        startPolling()
    }

    private fun startPolling() {
        val anchor = window.decorView
        watcher = anchor
        fun refresh() {
            if (isFinishing || isDestroyed || watcher !== anchor) return
            val next = "${RuntimeService.running}/${RuntimeService.status}/${account.endpoint}/${RuntimeService.inventory}"
            if (!editing && snapshot != next) {
                snapshot = next
                overview()
            }
            anchor.postDelayed(::refresh, 500)
        }
        anchor.postDelayed(::refresh, 500)
    }

    private fun leave() {
        if (editing) overview() else finish()
    }

    @Deprecated("Activity back navigation")
    override fun onBackPressed() = leave()

    private fun start(mode: String) {
        if (RuntimeService.running) return
        startForegroundService(Intent(this, RuntimeService::class.java).setAction(mode))
    }

    private fun overview() {
        editing = false
        palette = alookPalette()
        column = AlookUi.page(this, tr("本机运行环境", "Local Runtime"), "Android · ${Build.MODEL} / Ubuntu ARM64") { leave() }

        val active = RuntimeService.running
        val saved = account.hasLogin()
        val endpoint = account.endpoint
        snapshot = "$active/${RuntimeService.status}/$endpoint/${RuntimeService.inventory}"

        if (!linux.installed) {
            val hero = AlookUi.card(this, palette)
            val headerRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                }
            }
            headerRow.addView(TextView(this).apply {
                text = tr("尚未安装 Ubuntu", "Ubuntu Not Installed")
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.foreground)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            headerRow.addView(AlookUi.pill(this, palette, tr("未安装", "Not Installed"), AlookTone.WARNING))
            hero.addView(headerRow)
            hero.addView(
                AlookUi.bodyText(
                    this,
                    palette,
                    tr("请先在 Linux 终端完成 Ubuntu ARM64 初始化，再启动 Alook Daemon 与本地 Agent CLI。", "Initialize Ubuntu ARM64 in Linux Terminal before starting Alook Daemon and local Agent CLIs."),
                ).apply {
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(14)
                    }
                },
            )
            hero.addView(
                AlookUi.button(this, palette, tr("打开 Linux 终端", "Open Linux Terminal"), style = "primary") { PhoneSettings.open(this, PhoneTool.TERMINAL) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
            column.addView(hero)
            return
        }

        val status = RuntimeService.status
        val daemonCard = AlookUi.card(this, palette)
        val daemonHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        daemonHeader.addView(TextView(this).apply {
            text = if (active) tr("本机任务运行中", "Local Task Running") else "Alook Daemon"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        daemonHeader.addView(
            AlookUi.pill(
                this,
                palette,
                if (active) tr("运行中", "Running") else tr("待机", "Idle"),
                if (active) AlookTone.ACTIVE else AlookTone.NEUTRAL,
            ),
        )
        daemonCard.addView(daemonHeader)

        if (status.isNotBlank()) {
            daemonCard.addView(TextView(this).apply {
                text = status
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
                typeface = if (status.startsWith("长按复制")) AlookUi.monoTypeface else AlookUi.regularTypeface
                setTextColor(palette.foreground)
                setLineSpacing(0f, 1.35f)
                setTextIsSelectable(true)
                background = AlookUi.rounded(palette.secondary, dpF(10f), palette.border, dp(1).coerceAtLeast(1))
                setPadding(dp(12), dp(10), dp(12), dp(10))
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(12)
                }
            })
        }

        if (active) {
            if (status.startsWith("长按复制")) {
                daemonCard.addView(
                    AlookUi.button(this, palette, tr("打开 ChatGPT 授权页面", "Open ChatGPT Auth Page"), style = "primary") {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://auth.openai.com/codex/device")))
                    },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(8)
                    },
                )
            }
            daemonCard.addView(
                AlookUi.button(this, palette, tr("停止服务", "Stop Service"), style = if (status.startsWith("长按复制")) "secondary" else "danger") {
                    stopService(Intent(this, RuntimeService::class.java))
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
        } else {
            daemonCard.addView(
                AlookUi.button(
                    this,
                    palette,
                    if (linux.prepared) tr("启动并检测 Agent", "Start & Detect Agents") else tr("准备并启动 Linux 服务", "Prepare & Start Linux Service"),
                    style = "primary",
                ) {
                    start("start")
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
            daemonCard.addView(
                AlookUi.bodyText(
                    this,
                    palette,
                    tr("使用当前手机的配对。首次启动会下载 Node.js，无需先登录模型。", "Uses this device's pairing. First launch downloads Node.js without requiring model sign-in."),
                ),
            )
        }
        column.addView(daemonCard)

        column.addView(AlookUi.sectionHeader(this, palette, tr("Agent 命令行", "Agent CLI")))
        val cliCard = AlookUi.card(this, palette, paddingDp = 14)
        if (RuntimeService.inventory.isNotBlank()) {
            cliCard.addView(TextView(this).apply {
                text = tr("最近检测\n${RuntimeService.inventory}", "Last Detected\n${RuntimeService.inventory}")
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = AlookUi.monoTypeface
                setTextColor(palette.foreground)
                setLineSpacing(0f, 1.35f)
                background = AlookUi.rounded(palette.secondary, dpF(10f), palette.border, dp(1).coerceAtLeast(1))
                setPadding(dp(12), dp(10), dp(12), dp(10))
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(10)
                }
            })
        }
        if (!active && !linux.hasCodex) {
            cliCard.addView(
                AlookUi.button(this, palette, tr("安装 Codex CLI 并启动", "Install Codex CLI & Start"), style = "secondary") { start("install") },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
        }
        cliCard.addView(
            AlookUi.button(this, palette, tr("打开 Linux 终端", "Open Linux Terminal"), style = "secondary") { PhoneSettings.open(this, PhoneTool.TERMINAL) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        cliCard.addView(AlookUi.bodyText(this, palette, tr("可在终端安装其他 CLI，重启服务后重新检测。", "Install other CLIs in Terminal and restart the service to detect them.")))
        column.addView(cliCard)

        column.addView(AlookUi.sectionHeader(this, palette, tr("模型连接", "Model Connection")))
        val modelCard = AlookUi.card(this, palette, paddingDp = 14)
        val modelHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        }
        val modelTitle = when {
            endpoint != null -> "API Key"
            saved -> tr("ChatGPT 设备登录", "ChatGPT Device Login")
            else -> tr("尚未连接", "Not Connected")
        }
        val modelBadge = when {
            endpoint != null -> if (saved) tr("已保存", "Saved") else tr("需重配", "Setup")
            saved -> tr("已登录", "Signed In")
            else -> tr("未配置", "Unset")
        }
        val modelTone = when {
            saved -> AlookTone.SUCCESS
            endpoint != null -> AlookTone.WARNING
            else -> AlookTone.NEUTRAL
        }
        modelHeader.addView(TextView(this).apply {
            text = modelTitle
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        modelHeader.addView(AlookUi.pill(this, palette, modelBadge, modelTone))
        modelCard.addView(modelHeader)

        modelCard.addView(TextView(this).apply {
            text = endpoint ?: tr("使用 ChatGPT 设备授权或填写服务商的 API Key", "Use ChatGPT device auth or enter a provider API Key")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = if (endpoint != null) AlookUi.monoTypeface else AlookUi.regularTypeface
            setTextColor(palette.mutedForeground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            }
        })

        if (active) {
            modelCard.addView(AlookUi.bodyText(this, palette, tr("停止服务后可切换连接方式。", "Stop the service to switch connection methods.")))
        } else {
            modelCard.addView(
                AlookUi.button(this, palette, if (endpoint == null) tr("改用 API Key", "Use API Key") else tr("编辑 API 连接", "Edit API Connection"), style = "secondary") { editKey() },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
            if (endpoint != null && account.hasLogin(null)) {
                modelCard.addView(
                    AlookUi.button(this, palette, tr("切回已登录的 ChatGPT", "Switch Back to ChatGPT"), style = "secondary") {
                        account.selectDevice()
                        overview()
                    },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(8)
                    },
                )
            }
            if (linux.hasCodex) {
                modelCard.addView(
                    AlookUi.button(
                        this,
                        palette,
                        if (endpoint == null && saved) tr("重新登录 ChatGPT", "Sign In to ChatGPT Again") else tr("获取 ChatGPT 登录码", "Get ChatGPT Login Code"),
                        style = "secondary",
                    ) {
                        start("login")
                    },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
                )
            }
        }
        column.addView(modelCard)

        if (!active) {
            column.addView(AlookUi.sectionHeader(this, palette, tr("环境检查", "Environment Check")))
            val checkCard = AlookUi.card(this, palette, paddingDp = 14)
            if (linux.prepared) {
                checkCard.addView(
                    AlookUi.button(this, palette, tr("检查 Linux 运行环境", "Check Linux Runtime"), style = "secondary") { start("check") },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(8)
                    },
                )
            }
            checkCard.addView(AlookUi.bodyText(this, palette, tr("本机检查不调用模型。登录或密钥是否有效，以真实任务结果为准。", "Local checks do not call models. Credential validity is verified during real tasks.")))
            column.addView(checkCard)
        }
    }

    private fun field(parent: LinearLayout, title: String, hintText: String, secret: Boolean): EditText {
        val caption = TextView(this).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        }
        parent.addView(caption)
        return AlookUi.inputField(this, palette, hintText, minLines = 1).apply {
            id = View.generateViewId()
            caption.labelFor = id
            setSingleLine()
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            inputType = InputType.TYPE_CLASS_TEXT or (if (secret) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_VARIATION_URI)
            minimumHeight = dp(48)
            parent.addView(
                this,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(6)
                },
            )
        }
    }

    private fun editKey() {
        editing = true
        palette = alookPalette()
        column = AlookUi.page(this, tr("API 连接", "API Connection"), tr("密钥仅保存在这台手机上", "Keys are stored locally on this phone only")) { overview() }

        val formCard = AlookUi.card(this, palette)
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("使用支持 Responses API 的服务。密钥只保存在这台手机上，不上传至私服。", "Use any provider supporting the Responses API. Keys stay on this phone and are never uploaded."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            },
        )
        val url = field(formCard, tr("服务地址 · Base URL", "Base URL"), officialEndpoint, false)
        url.setText(account.endpoint ?: officialEndpoint)
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("保留服务商提供的路径，如 /v1。不要填写 /responses。", "Keep the provider base path such as /v1. Do not include /responses."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            },
        )
        val key = field(formCard, "API Key", tr("输入此地址对应的密钥", "Enter API key for this endpoint"), true)
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("更换地址时需重新输入密钥。原 ChatGPT 登录会保留。", "Re-enter the key when changing endpoints. Your ChatGPT sign-in is preserved."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(16)
                }
            },
        )
        formCard.addView(
            AlookUi.button(this, palette, tr("保存并使用", "Save & Use"), style = "primary") {
                val target = runCatching { normalizeEndpoint(url.text.toString()) }.getOrNull()
                val value = key.text.toString().trim()
                when {
                    target == null -> {
                        url.error = tr("请填写 HTTPS 基础地址，不含账号、查询参数或接口名", "Enter a valid HTTPS base URL without credentials, query params, or endpoint path")
                        url.requestFocus()
                    }
                    value.isEmpty() || value.any { it.isWhitespace() || it.isISOControl() } -> {
                        key.error = tr("请填写完整的 API Key，不含空格", "Enter a valid API key without spaces")
                        key.requestFocus()
                    }
                    else -> {
                        val saved = runCatching { account.save(target, value) }.isSuccess
                        key.text.clear()
                        if (saved) overview() else key.error = tr("无法保存，请检查本机存储后重试", "Could not save. Check local storage and retry.")
                    }
                }
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        formCard.addView(
            AlookUi.button(this, palette, tr("取消", "Cancel"), style = "secondary") { overview() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        column.addView(formCard)
    }
}
