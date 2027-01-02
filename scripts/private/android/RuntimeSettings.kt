package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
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
            val next = "${RuntimeService.running}/${RuntimeService.status}/${RuntimeService.autoStartEnabled(this)}/${ignoringBatteryOptimizations()}/${account.endpoint}/${RuntimeService.inventory}/${linux.hasDsh}/${linux.hasDshKey}/${linux.dshBaseUrl}/${linux.hasDshCustomKey}/${linux.dshCustomProvider}"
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

    private fun restartIfRunning() {
        if (!RuntimeService.running) return
        startForegroundService(Intent(this, RuntimeService::class.java).setAction("restart"))
    }

    private fun dshApiLabel(api: String): String = when (api) {
        "openai-completions" -> "OpenAI 兼容 (Chat Completions)"
        "openai-responses" -> "OpenAI Responses"
        "anthropic-messages" -> "Anthropic Messages"
        "google-generative-ai" -> "Google Gemini"
        else -> api
    }

    private fun ignoringBatteryOptimizations(): Boolean =
        getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(packageName) == true

    private fun openBatteryOptimizationSettings() {
        val packageUri = Uri.parse("package:$packageName")
        val target = if (!ignoringBatteryOptimizations()) {
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)
        }
        val opened = runCatching { startActivity(target) }.isSuccess
        if (!opened) {
            runCatching { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                .onFailure {
                    runCatching { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)) }
                }
        }
    }

    private fun overview() {
        editing = false
        palette = alookPalette()
        column = AlookUi.page(this, tr("本机运行环境", "Local Runtime"), "Android · ${Build.MODEL} / Ubuntu ARM64") { leave() }

        val active = RuntimeService.running
        val saved = account.hasLogin()
        val endpoint = account.endpoint
        val autoStart = RuntimeService.autoStartEnabled(this)
        val ignoringBattery = ignoringBatteryOptimizations()
        snapshot = "$active/${RuntimeService.status}/$autoStart/$ignoringBattery/$endpoint/${RuntimeService.inventory}/${linux.hasDsh}/${linux.hasDshKey}/${linux.dshBaseUrl}/${linux.hasDshCustomKey}/${linux.dshCustomProvider}"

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
                    RuntimeService.markManuallyStopped()
                    stopService(Intent(this, RuntimeService::class.java))
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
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
                ).apply {
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(8)
                    }
                },
            )
        }
        daemonCard.addView(
            AlookUi.button(
                this,
                palette,
                if (autoStart) tr("启动 App 自动拉起：已开启", "Auto-Start on App Launch: On") else tr("启动 App 自动拉起：已关闭", "Auto-Start on App Launch: Off"),
                style = "secondary",
            ) {
                RuntimeService.setAutoStartEnabled(this, !autoStart)
                overview()
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        daemonCard.addView(
            AlookUi.button(
                this,
                palette,
                if (ignoringBattery) tr("后台电池优化白名单：已开启（点此查看应用权限）", "Battery Optimization Ignored (App Info)")
                else tr("后台防冻结：开启忽略电池优化", "Keep Alive: Ignore Battery Optimization"),
                style = "secondary",
            ) {
                openBatteryOptimizationSettings()
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        daemonCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("小米/HyperOS 等机型建议同时在应用信息中设「省电策略→无限制」「自启动→允许」并锁定后台卡片，避免息屏后被冻结断连。", "On Xiaomi/HyperOS, also set Battery Saver to No Restrictions, allow Autostart, and lock the app in Recents to prevent background freezing."),
            ),
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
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
        if (!active && !linux.hasDsh) {
            cliCard.addView(
                AlookUi.button(this, palette, tr("安装 DeepSeek Harness (dsh) 并启动", "Install DeepSeek Harness (dsh) & Start"), style = "secondary") { start("install-dsh") },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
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

        modelCard.addView(
            AlookUi.button(this, palette, if (endpoint == null) tr("改用第三方 / API Key", "Use Third-Party / API Key") else tr("编辑 Codex API 连接", "Edit Codex API Connection"), style = "secondary") { editKey() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        if (endpoint != null && account.hasLogin(null)) {
            modelCard.addView(
                AlookUi.button(this, palette, tr("切回已登录的 ChatGPT", "Switch Back to ChatGPT"), style = "secondary") {
                    account.selectDevice()
                    restartIfRunning()
                    overview()
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
        }
        if (linux.hasCodex) {
            if (active) {
                modelCard.addView(AlookUi.bodyText(this, palette, tr("API 连接修改后会自动重启生效；仅 ChatGPT 交互设备码登录需先停止服务。", "API changes auto-restart the service. Only ChatGPT device sign-in requires stopping first.")))
            } else {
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

        val dshHasKey = linux.hasDshKey
        val dshUrl = linux.dshBaseUrl
        val custom = linux.dshCustomProvider
        val hasCustomKey = linux.hasDshCustomKey
        val dshCard = AlookUi.card(this, palette, paddingDp = 14)
        val dshHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        }
        dshHeader.addView(TextView(this).apply {
            text = tr("DSH 模型源（官方 / 第三方）", "DSH Provider (Official / Third-Party)")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        val dshPillText = when {
            custom != null && hasCustomKey -> tr("第三方已启用", "3P Active")
            custom != null -> tr("缺少密钥", "Key Missing")
            dshHasKey -> tr("官方已配置", "Official")
            else -> tr("未配置", "Unset")
        }
        val dshPillTone = when {
            (custom != null && hasCustomKey) || (custom == null && dshHasKey) -> AlookTone.SUCCESS
            custom != null -> AlookTone.WARNING
            else -> AlookTone.NEUTRAL
        }
        dshHeader.addView(AlookUi.pill(this, palette, dshPillText, dshPillTone))
        dshCard.addView(dshHeader)
        val dshSummary = when {
            custom != null -> "${dshApiLabel(custom.api)}\n${custom.baseUrl}\n" + tr("默认模型：", "Default: ") + custom.models.first() +
                if (custom.models.size > 1) tr("（共 ${custom.models.size} 个模型）", " (${custom.models.size} models)") else ""
            dshHasKey -> dshUrl ?: DSH_OFFICIAL_BASE_URL
            else -> tr("支持任意 OpenAI 兼容 / Anthropic / Gemini 第三方中转或 DeepSeek 官方，运行中随时可改，新会话即刻生效。", "Supports OpenAI-compatible, Anthropic, Gemini third-party providers or official DeepSeek. Live edits apply immediately to new sessions.")
        }
        dshCard.addView(TextView(this).apply {
            text = dshSummary
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = if (custom != null || dshHasKey) AlookUi.monoTypeface else AlookUi.regularTypeface
            setTextColor(palette.mutedForeground)
            setLineSpacing(0f, 1.3f)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            }
        })
        dshCard.addView(
            AlookUi.button(this, palette, if (custom != null) tr("编辑第三方服务商", "Edit Third-Party Provider") else tr("配置第三方服务商 (OpenAI / Anthropic / Gemini)", "Configure Third-Party Provider"), style = "secondary") { editDshCustom() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        dshCard.addView(
            AlookUi.button(this, palette, if (dshHasKey) tr("编辑 DeepSeek 官方密钥", "Edit Official DeepSeek Key") else tr("配置 DeepSeek 官方密钥", "Configure Official DeepSeek Key"), style = "secondary") { editDshKey() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = if (custom != null || dshHasKey) dp(8) else 0
            },
        )
        if (custom != null && dshHasKey) {
            dshCard.addView(
                AlookUi.button(this, palette, tr("切回 DeepSeek 官方默认", "Switch Default to Official DeepSeek"), style = "secondary") {
                    linux.deactivateDshCustomProvider()
                    overview()
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
        }
        if (custom != null) {
            dshCard.addView(
                AlookUi.button(this, palette, tr("清除第三方配置", "Clear Third-Party Provider"), style = "secondary") {
                    linux.clearDshCustomProvider()
                    overview()
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = if (dshHasKey) dp(8) else 0
                },
            )
        }
        if (dshHasKey) {
            dshCard.addView(
                AlookUi.button(this, palette, tr("清除官方密钥", "Clear Official Key"), style = "secondary") {
                    linux.clearDshEnv()
                    overview()
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
        }
        column.addView(dshCard)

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
                        if (saved) {
                            restartIfRunning()
                            overview()
                        } else key.error = tr("无法保存，请检查本机存储后重试", "Could not save. Check local storage and retry.")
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

    private fun editDshKey() {
        editing = true
        palette = alookPalette()
        column = AlookUi.page(this, tr("DeepSeek 官方密钥", "Official DeepSeek Key"), tr("写入本机 /root/.dsh/.env，无需重启服务", "Saved to /root/.dsh/.env; no restart needed")) { overview() }

        val hasExisting = linux.hasDshKey
        val formCard = AlookUi.card(this, palette)
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("填入 DEEPSEEK_API_KEY。如使用官方接口，Base URL 留空即可；保存后新会话立即生效。", "Enter DEEPSEEK_API_KEY. Leave Base URL empty for the official API. Applies immediately to new sessions."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            },
        )
        val key = field(
            formCard,
            "DEEPSEEK_API_KEY",
            if (hasExisting) tr("已保存，留空保持原密钥", "Saved; leave blank to keep existing key") else tr("输入 DeepSeek API Key", "Enter DeepSeek API Key"),
            true,
        )
        val url = field(formCard, tr("服务地址 · DEEPSEEK_BASE_URL（可选）", "Base URL · DEEPSEEK_BASE_URL (Optional)"), DSH_OFFICIAL_BASE_URL, false)
        url.setText(linux.dshBaseUrl ?: "")
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("默认走官方根地址；如需 OpenAI 兼容或其他第三方协议，请使用「配置第三方服务商」。", "Defaults to official root. Use Third-Party Provider for OpenAI-compatible or other protocols."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(16)
                }
            },
        )
        formCard.addView(
            AlookUi.button(this, palette, tr("保存并启用官方", "Save & Use Official"), style = "primary") {
                val value = key.text.toString().trim()
                val rawUrl = url.text.toString().trim()
                val normalizedUrl = runCatching { normalizeDshBaseUrl(rawUrl) }.getOrNull()
                when {
                    (value.isEmpty() && !hasExisting) || value.any { it.isWhitespace() || it.isISOControl() || it == '#' || it == '"' || it == '\'' } -> {
                        key.error = tr("请填写有效的 API Key，不含空格或引号", "Enter a valid API key without spaces or quotes")
                        key.requestFocus()
                    }
                    normalizedUrl == null -> {
                        url.error = tr("请留空或填写合法地址（公网须 HTTPS，内网可用 HTTP）", "Leave blank or enter a valid URL (HTTPS for public hosts)")
                        url.requestFocus()
                    }
                    else -> {
                        val saved = runCatching { linux.saveDshEnv(value.ifEmpty { null }, normalizedUrl, deactivateCustom = true) }.isSuccess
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

    private fun editDshCustom(
        initialApi: String? = null,
        initialUrl: String? = null,
        initialModels: String? = null,
        initialKey: String? = null,
    ) {
        editing = true
        palette = alookPalette()
        column = AlookUi.page(this, tr("第三方服务商 (DSH)", "Third-Party Provider (DSH)"), tr("写入本机 .env 与 cordis.patch.yml，无需重启服务", "Saved locally; applies immediately to new sessions")) { overview() }

        val existing = linux.dshCustomProvider
        val hasExistingKey = linux.hasDshCustomKey
        val selectedApi = initialApi ?: existing?.api ?: DSH_CUSTOM_APIS.first()

        val formCard = AlookUi.card(this, palette)
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("支持任意第三方中转或自建网关（如硅基流动、OpenRouter、火山、百炼、OneAPI、Ollama 等）。密钥只存本机 .env，不进配置文件，也不上传私服。", "Supports any third-party proxy or self-hosted gateway. Keys stay in local .env only and are never uploaded."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            },
        )
        formCard.addView(TextView(this).apply {
            text = tr("接口协议", "API Protocol")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        })
        lateinit var urlField: EditText
        lateinit var keyField: EditText
        lateinit var modelsField: EditText
        for (apiOption in DSH_CUSTOM_APIS) {
            val isSelected = apiOption == selectedApi
            formCard.addView(
                AlookUi.button(this, palette, (if (isSelected) "✓ " else "") + dshApiLabel(apiOption), style = if (isSelected) "primary" else "secondary") {
                    editDshCustom(apiOption, urlField.text.toString(), modelsField.text.toString(), keyField.text.toString())
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(6)
                },
            )
        }
        val urlHint = when (selectedApi) {
            "anthropic-messages" -> "https://api.anthropic.com"
            "google-generative-ai" -> "https://generativelanguage.googleapis.com/v1beta"
            else -> "https://openrouter.ai/api/v1"
        }
        urlField = field(formCard, tr("服务地址 · Base URL", "Base URL"), urlHint, false)
        urlField.setText(initialUrl ?: existing?.baseUrl ?: "")
        keyField = field(
            formCard,
            "API Key",
            if (hasExistingKey) tr("已保存，留空保持原密钥", "Saved; leave blank to keep existing key") else tr("输入第三方服务商 API Key", "Enter provider API key"),
            true,
        )
        if (!initialKey.isNullOrEmpty()) keyField.setText(initialKey)
        modelsField = field(
            formCard,
            tr("模型 ID（逗号分隔，首个设为默认）", "Model IDs (comma-separated, first is default)"),
            "deepseek-chat, deepseek-reasoner",
            false,
        )
        modelsField.setText(initialModels ?: existing?.models?.joinToString(", ") ?: "")
        formCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("保存后无需停止服务：下次新会话直接走此配置，网页端打开模型列表即可看到并切换所填模型。", "No restart required: new sessions use this provider immediately and Web model discovery picks it up on demand."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(16)
                }
            },
        )
        formCard.addView(
            AlookUi.button(this, palette, tr("保存并启用第三方", "Save & Use Third-Party"), style = "primary") {
                val rawUrl = urlField.text.toString().trim()
                val normalizedUrl = runCatching { normalizeDshBaseUrl(rawUrl) }.getOrNull().orEmpty()
                val rawKey = keyField.text.toString().trim()
                val modelsText = modelsField.text.toString().trim()
                val validModels = runCatching { parseDshModelIds(modelsText) }.getOrNull()
                when {
                    normalizedUrl.isEmpty() -> {
                        urlField.error = tr("请填写合法地址（公网须 HTTPS，内网/本机可用 HTTP）", "Enter a valid URL (HTTPS for public hosts, HTTP allowed for LAN/localhost)")
                        urlField.requestFocus()
                    }
                    (rawKey.isEmpty() && !hasExistingKey) || rawKey.any { it.isWhitespace() || it.isISOControl() || it == '#' || it == '"' || it == '\'' } -> {
                        keyField.error = tr("请填写有效的 API Key，不含空格或引号", "Enter a valid API key without spaces or quotes")
                        keyField.requestFocus()
                    }
                    validModels == null -> {
                        modelsField.error = tr("请填写至少一个合法模型 ID（可用逗号分隔）", "Enter at least one valid model ID (comma-separated)")
                        modelsField.requestFocus()
                    }
                    else -> {
                        val saved = runCatching {
                            linux.saveDshCustomProvider(selectedApi, normalizedUrl, modelsText, rawKey.ifEmpty { null })
                        }.isSuccess
                        keyField.text.clear()
                        if (saved) overview() else keyField.error = tr("无法保存，请检查本机存储后重试", "Could not save. Check local storage and retry.")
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
