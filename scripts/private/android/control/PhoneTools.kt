package ai.alook.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ActivityNotFoundException
import android.app.ActivityOptions
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Path
import android.graphics.Rect
import android.os.BatteryManager
import android.os.Build
import android.os.SystemClock
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONException
import org.json.JSONObject
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume

internal class PhoneTools(private val display: PhoneDisplaySession) {
    private var ids = StableIds()
    private val ocrIds = StableIds("t", 12.0)
    private var publishedOcr: PhoneScreen? = null
    private var guard = ActionGuard()
    private var needsRead = false

    private fun failure(reason: String) = JSONObject().put("error", reason)

    suspend fun call(request: JSONObject): JSONObject {
        val tool = request.optString("tool")
        val result = run(request, tool)
        val service = LocalControl.connected ?: return result
        // A locked phone or an open request stops sensitive tools before they can ask, so record it here.
        val reason = when (result.optString("error")) {
            "Device locked", "locked" -> MissedConfirmation.LOCKED
            "busy" -> MissedConfirmation.BUSY
            else -> return result
        }
        val title = confirmedToolTitle(tool) ?: return result
        MissedConfirmation.record(service, service.getString(title), reason)
        return result.put("error", reason)
    }

    private suspend fun run(request: JSONObject, tool: String): JSONObject {
        val service = LocalControl.connected
        if (tool == "status") return JSONObject().put("accessibility", service != null)
            .put("screen", display.state.screen)
            .put("reason", display.state.refusal)
            .put("lastDisplayError", display.lastFailure)
            .put("virtualPreview", display.previewAvailable && service != null)
            .put("unattendedUi", display.canRunUnattended && service != null)
        if (service == null) return failure("accessibility_off")
        if (display.state is PhoneDisplayState.Manual) return failure("manual_control")
        if (tool == "virtual_preview") return virtualPreview(service)
        if (PhoneConfirmation.pending.value != null) return failure("busy")
        val args = request.optJSONObject("arguments") ?: JSONObject()
        val unattended = request.opt("unattended") == true
        try {
            if (PhoneExtras.handles(tool)) {
                requirePhoneUnlocked(service)
                return PhoneExtras.call(service, tool, args, unattended = unattended,
                    virtual = display.state is PhoneDisplayState.Virtual)
            }
            if (tool.startsWith("file_") || tool.startsWith("archive_")) {
                requirePhoneUnlocked(service)
                return PhoneFiles.call(service, tool, args)
            }
            when (tool) {
                "battery", "app_list", "app_info", "notification_read", "notification_reply" -> {
                    requirePhoneUnlocked(service)
                    return when (tool) {
                        "battery" -> {
                            val battery = service.getSystemService(BatteryManager::class.java)
                            val percent = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                            val charging = service.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                                ?.phoneCharging()
                            JSONObject().put("percent", if (percent in 0..100) percent else JSONObject.NULL)
                                .put("charging", charging ?: JSONObject.NULL)
                        }
                        "app_list" -> PhoneApps.list(service, args)
                        "app_info" -> PhoneApps.info(service, args)
                        else -> PhoneNotifications.call(service, tool, args)
                    }
                }
            }
            return display.withScreen(unattended, reading = tool == "screen_read") { id ->
                val screen = ScreenActions(service, id) {
                    display.requireCurrent(id, unattended)
                    val expected = display.packageOn(id)
                    if (id == Display.DEFAULT_DISPLAY) service.rootOn(id)
                    else service.rootOn(id)?.takeIf { it.packageName?.toString() == expected }
                }
                screen.requireUnlocked()
                var failed = true
                try {
                    screenTool(service, screen, tool, args, id, unattended).also { failed = it.has("error") }
                } finally {
                    PhoneSteps.finish(failed)
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: JSONException) {
            return failure("invalid_arguments")
        } catch (e: RuntimeException) {
            return failure(if (e is IllegalStateException) e.message ?: "unavailable" else "invalid_arguments")
        }
    }

    private suspend fun virtualPreview(service: LocalControl): JSONObject = try {
        val image = display.capture()
        check(LocalControl.connected === service) { "accessibility_off" }
        phonePreviewImage(image)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (e: IllegalStateException) {
        failure(e.message ?: "virtual_preview_unavailable")
    }

    private suspend fun screenTool(
        service: LocalControl, screen: ScreenActions, tool: String, args: JSONObject,
        displayId: Int, unattended: Boolean, approved: ScreenConsent? = null,
    ): JSONObject {
        val virtual = displayId != Display.DEFAULT_DISPLAY
        val mainIntent = tool in setOf("app_open_link", "app_send_intent", "share_to_app")
        try {
            if (tool == "screen_read") {
                guard = ActionGuard()
                if ((display.state as? PhoneDisplayState.Virtual)?.readRequired == true) {
                    ids = StableIds()
                    guard = ActionGuard()
                    rememberOcr(null)
                }
                val ocr = booleanArgument(args, "ocr")
                val tree = read(screen, displayId)
                val page = readOcr(service, screen, tree, displayId, ocr)
                rememberOcr(page)
                needsRead = false
                display.readCompleted()
                return PhoneExperience.annotate(service, page.app, page.json())
            }
            if (virtual && (tool == "app_start" || mainIntent) && display.packageOn(displayId) == null) {
                needsRead = false
                guard = ActionGuard()
                rememberOcr(null)
            }
            if (tool == "screenshot") {
                if (virtual) display.verifyTask(displayId)
                return phoneScreenshot(service, screen, args.getString("package"))
            }
            if (tool == "wait") {
                if (virtual) display.verifyTask(displayId)
                return waitFor(screen, args, virtual)
            }
            val key = if (tool == "back") "back" else if (tool == "screen_key") args.getString("key") else null
            if (key != null && key !in editorKeys && key !in globalKeys) return failure("invalid_arguments")
            if (virtual && key != null && key !in editorKeys && key != "back") return failure("virtual_key_unsupported")
            val emptyDisplay = virtual && (tool == "app_start" || mainIntent) && display.packageOn(displayId) == null
            val tree = if (emptyDisplay) null else read(screen, displayId)
            val id = args.opt("id")?.let { it as? String ?: error("invalid_arguments") }
            val oldOcr = tree?.let { now -> publishedOcr?.takeIf(now::sameWindow) }
            val ocrClick = tool == "click" && id != null && oldOcr?.elements?.get(id)?.ocr == true
            val before = when {
                ocrClick -> readOcr(service, screen, checkNotNull(tree), displayId, option = true)
                oldOcr != null -> tree.withOcr(oldOcr.elements.filterValues { it.ocr }, oldOcr.ocrStatus)
                else -> tree
            }
            val target = id?.let { before?.nodes?.get(it) }
            val line = if (ocrClick) before?.elements?.get(id)?.takeIf { it.ocr } else null
            val needsTarget = tool in setOf("click", "scroll", "screen_set_wheel") || (tool == "input" && id != null)
            if (needsTarget && target == null && line == null) {
                val page = if (ocrClick) checkNotNull(before) else readOcr(service, screen, checkNotNull(tree), displayId)
                return staleTarget(page)
            }
            val full = flag(args, "full")
            val spot = if (tool == "tap_point") spot(screen, checkNotNull(before), args) ?: return staleTarget(checkNotNull(tree)) else null
            val step = step(service, screen, tool, args, target, line, key)
            val consent = consent(screen, tool, args, before, target, line, spot, key)
            if (consent != approved) {
                if (consent == null || approved != null) return failure("stale_target")
                step?.let { PhoneSteps.begin(it, asking = true) }
                if (!confirmPhoneAction(service, service.tr("允许执行这一步？", "Allow this step?"), describe(service, consent))) {
                    return failure("user_declined")
                }
                val window = checkNotNull(before).window
                val deadline = SystemClock.elapsedRealtime() + 3000
                while (screen.root()?.windowId != window) {
                    check(SystemClock.elapsedRealtime() < deadline) { "stale_target" }
                    delay(100)
                }
                display.requireCurrent(displayId, unattended)
                return screenTool(service, screen, tool, args, displayId, unattended, consent).put("confirmed", true)
            }
            step?.let(PhoneSteps::begin)
            var detail: JSONObject? = null
            when (tool) {
                "app_start" -> {
                    val targetPackage = args.getString("package")
                    if (virtual && targetPackage == service.packageName) return failure("virtual_display_app_in_use")
                    val intent = service.packageManager.getLaunchIntentForPackage(targetPackage)
                        ?: return failure("app_not_found")
                    if (virtual) {
                        val component = intent.component ?: return failure("app_not_found")
                        display.requireCurrent(displayId, unattended)
                        screen.requireUnlocked()
                        display.launch(displayId, component)
                        needsRead = true
                    } else {
                        needsRead = true
                        service.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                }
                "app_open_link", "app_send_intent", "share_to_app" -> {
                    val share = if (tool == "share_to_app") PhoneApps.share(service, args)
                        ?: return failure("user_declined") else null
                    try {
                        val intent = share?.intent ?: PhoneApps.publicIntent(tool, args)
                        val sensitiveDestination = requiresPhoneOwner(intent.`package`.orEmpty(), intent.component?.className.orEmpty()) ||
                            intent.action?.startsWith("android.settings.") == true || intent.data?.scheme in setOf("alipay", "alipays") ||
                            intent.data?.toString()?.contains(Regex("(?:[/?&=_-])(pay|wallet|grant|authorize)(?:[/?&=_-]|$)", RegexOption.IGNORE_CASE)) == true
                        if (sensitiveDestination) {
                            if (virtual) return failure("virtual_confirmation_required")
                            if (!confirmPhoneAction(service, service.tr("确认打开敏感页面", "Open a sensitive page"), intent.toUri(0))) return failure("user_declined")
                        }
                        coroutineContext.ensureActive()
                        display.requireCurrent(displayId, unattended)
                        check(LocalControl.connected === service) { "accessibility_off" }
                        screen.requireUnlocked()
                        needsRead = true
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        if (virtual) {
                            val options = ActivityOptions.makeBasic().setLaunchDisplayId(displayId)
                            service.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_MULTIPLE_TASK), options.toBundle())
                        } else service.startActivity(intent)
                    } catch (e: Exception) {
                        share?.discard()
                        throw e
                    }
                    detail = JSONObject().put("submitted", true)
                }
                "click" -> {
                    val page = checkNotNull(before)
                    if (line == null && !virtual) {
                        needsRead = true
                        screen.click(checkNotNull(target))
                    } else {
                        val point = if (line != null) {
                            if (screen.canTap(page, line.x, line.y)) line.x to line.y else null
                        } else screen.tapPoint(page, checkNotNull(target))
                        if (point == null) {
                            rememberOcr(null)
                            return staleTarget(checkNotNull(tree))
                        }
                        val (x, y) = point
                        needsRead = true
                        if (virtual) display.tap(displayId, x, y)
                        else dispatch(service, displayId, Path().apply { moveTo(x.toFloat(), y.toFloat()) }, 55)
                    }
                }
                "tap_point" -> {
                    val (x, y) = checkNotNull(spot)
                    needsRead = true
                    if (virtual) display.tap(displayId, x, y)
                    else dispatch(service, displayId, Path().apply { moveTo(x.toFloat(), y.toFloat()) }, 55)
                }
                "input" -> {
                    val text = args.get("text") as? String ?: return failure("invalid_arguments")
                    val append = flag(args, "append")
                    val submit = flag(args, "submit")
                    val field = target ?: screen.focusedField() ?: return failure("no_focused_input")
                    require(field.isEditable && !isProtectedField(field))
                    if (id == null && screen.focusedField() != field) return failure("no_focused_input")
                    needsRead = true
                    if (virtual) {
                        screen.replaceText(field, text, append) {
                            val (x, y) = screen.tapPoint(checkNotNull(before), field) ?: error("stale_target")
                            display.tap(displayId, x, y)
                        }
                    } else screen.replaceText(field, text, append)
                    if (submit) {
                        val submitted = screen.pressImeAction(field, search = false)
                        detail = JSONObject().put("submitted", submitted)
                        if (!submitted) detail.put("error", "ime_action_unavailable")
                    }
                }
                "screen_set_wheel" -> {
                    val value = (args.get("value") as? String)?.trim() ?: return failure("invalid_arguments")
                    require(value.isNotEmpty() && value.length <= 256)
                    val wheel = checkNotNull(target).let(::findWheel) ?: return failure("wheel_unavailable")
                    detail = screen.setWheel(wheel, value) { needsRead = true }
                }
                "scroll" -> {
                    val action = when (args.getString("direction")) {
                        "forward" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                        "backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                        else -> return failure("invalid_arguments")
                    }
                    screen.requireCurrent(checkNotNull(target))
                    require(target.isScrollable)
                    needsRead = true
                    check(target.performAction(action)) { "Scroll rejected" }
                }
                "swipe" -> {
                    val duration = args.opt("durationMs")?.let { (it as? Number)?.toLong() ?: error("invalid_arguments") }
                        ?.coerceIn(50L, 5_000L) ?: 350L
                    val path = Path().apply {
                        moveTo(args.getInt("x1").toFloat(), args.getInt("y1").toFloat())
                        lineTo(args.getInt("x2").toFloat(), args.getInt("y2").toFloat())
                    }
                    check(screen.root()?.windowId == checkNotNull(before).window) { "stale_target" }
                    needsRead = true
                    dispatch(service, displayId, path, duration)
                }
                "back", "screen_key" -> {
                    val pressed = checkNotNull(key)
                    if (pressed in editorKeys) {
                        val field = screen.focusedField() ?: return failure("no_focused_input")
                        needsRead = true
                        val accepted = if (pressed == "delete") screen.deleteBackward(field)
                        else screen.pressImeAction(field, search = pressed == "search")
                        detail = JSONObject().put("submitted", accepted)
                        if (!accepted) detail.put("error", if (pressed == "delete") "delete_unavailable" else "ime_action_unavailable")
                    } else {
                        check(screen.root()?.windowId == checkNotNull(before).window) { "stale_target" }
                        needsRead = true
                        if (virtual) display.back(displayId)
                        else check(service.performGlobalAction(globalKeys.getValue(pressed))) { "key_rejected" }
                        if (pressed == "lock_screen") return JSONObject().put("submitted", true)
                    }
                }
                else -> return failure("unsupported_tool")
            }
            if (virtual && tool == "app_start") {
                val deadline = SystemClock.elapsedRealtime() + 2500
                while (screen.root() == null && SystemClock.elapsedRealtime() < deadline) delay(100)
            } else {
                delay(if (tool == "app_start" || mainIntent) 650 else 250)
            }
            val after = readOcr(service, screen, read(screen, displayId), displayId)
            if (virtual) display.readCompleted()
            rememberOcr(after)
            needsRead = false
            val result = if (full) after.json().put("full", true).put("changed", before == null || after.changedFrom(before))
            else after.json(before)
            if (detail != null) for (name in detail.keys()) result.put(name, detail.get(name))
            val launched = tool != "app_start" || after.app == args.optString("package")
            val progressed = launched && (before == null || after.madeProgressFrom(before))
            guard.record(progressed)
            if (progressed && tool == "click" && before != null && before.app == after.app && id != null) {
                before.elements[id]?.resource?.takeIf { it.isNotBlank() }?.let { result.put("usedResource", it) }
            }
            if (before?.app != after.app) PhoneExperience.annotate(service, after.app, result)
            if (!launched) result.put("error", "app_not_foreground")
            return result
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: JSONException) {
            return failure("invalid_arguments")
        } catch (_: ActivityNotFoundException) {
            needsRead = false
            return failure("app_not_found")
        } catch (e: RuntimeException) {
            if (e is PhoneConfirmationMissed) return failure(e.reason)
            if (e.message == "virtual_confirmation_required") return failure("virtual_confirmation_required")
            if (needsRead) {
                guard.record(false)
                if (e.message == "virtual_text_rejected") {
                    needsRead = false
                    return failure("virtual_text_rejected").put("changed", false)
                }
                return failure("result_unknown").put("reason", e.message)
            }
            return failure(if (e is IllegalStateException) e.message ?: "unavailable" else "invalid_arguments")
        }
    }

    private fun spot(screen: ScreenActions, page: PhoneScreen, args: JSONObject): Pair<Int, Int>? {
        require(args.getString("description").isNotBlank())
        if (args.getString("package") != page.app) return null
        val point = screen.windowArea(page)?.imagePoint(args.getInt("x"), args.getInt("y"), args.getInt("width"), args.getInt("height"))
        return point?.takeIf { (x, y) -> screen.canTap(page, x, y) }
    }

    private fun names(node: AccessibilityNodeInfo): List<String> {
        val own = listOf(node.text, node.contentDescription).map { it?.toString().orEmpty() }.filter(String::isNotBlank)
        if (own.isNotEmpty()) return own
        val found = mutableListOf<String>()
        fun visit(parent: AccessibilityNodeInfo, depth: Int) {
            for (index in 0 until parent.childCount) {
                if (found.size >= 6) return
                val child = parent.getChild(index) ?: continue
                listOf(child.text, child.contentDescription).mapNotNullTo(found) { it?.toString()?.takeIf(String::isNotBlank) }
                if (depth < 4) visit(child, depth + 1)
            }
        }
        visit(node, 0)
        return found
    }

    private fun appName(service: LocalControl, app: String): String = runCatching {
        service.packageManager.getApplicationLabel(service.packageManager.getApplicationInfo(app, 0)).toString()
    }.getOrDefault(app)

    private fun step(
        service: LocalControl, screen: ScreenActions, tool: String, args: JSONObject,
        target: AccessibilityNodeInfo?, line: Element?, key: String?,
    ): String? {
        val field = if (tool == "input") target ?: screen.focusedField() else null
        val name = when (tool) {
            "app_start" -> appName(service, args.optString("package"))
            "tap_point" -> args.optString("description")
            "input" -> (field?.hintText ?: field?.contentDescription)?.toString().orEmpty()
            else -> line?.text ?: target?.let(::names)?.joinToString(" ").orEmpty()
                .ifBlank { target?.viewIdResourceName?.substringAfterLast('/').orEmpty() }
        }
        val value = when (tool) {
            "input" -> if (field?.let(::isProtectedField) == true) "••••" else args.optString("text")
            "scroll" -> args.optString("direction")
            "screen_set_wheel" -> args.optString("value")
            else -> key.orEmpty()
        }
        return phoneStepText(AlookLocale.isChinese(service), tool, name, value)
    }

    private fun consent(
        screen: ScreenActions, tool: String, args: JSONObject, page: PhoneScreen?, target: AccessibilityNodeInfo?,
        line: Element?, spot: Pair<Int, Int>?, key: String?,
    ): ScreenConsent? {
        if (page == null) return null
        val submits = (tool == "input" && flag(args, "submit")) || key == "enter"
        if (submits) {
            val field = target ?: screen.focusedField() ?: return null
            val about = listOf(field.hintText, field.contentDescription, field.viewIdResourceName).map { it?.toString().orEmpty() }
            if (!ScreenPolicy.submitNeedsOwner(screen.imeAction(field), about)) return null
            val text = if (tool == "input") args.optString("text") else screen.draft()
            return ScreenConsent(page.app, "Enter", text)
        }
        if (tool != "click" && spot == null) return null
        val hit = target ?: spot?.let { (x, y) ->
            page.nodes.values.map { it to Rect().also(it::getBoundsInScreen) }.filter { (_, bounds) -> bounds.contains(x, y) }
                .minByOrNull { (_, bounds) -> bounds.width().toLong() * bounds.height() }?.first
        }
        if (hit?.isEditable == true) return null
        val found = if (line != null) listOf(line.text) else hit?.let(::names).orEmpty()
        val described = if (spot != null) args.getString("description").take(300) else ""
        val draft = screen.draft()
        val needed = ScreenPolicy.pressNeedsOwner(
            found, hit?.viewIdResourceName.orEmpty(), page.elements.values.map { it.text.ifBlank { it.description } }, draft.isNotEmpty(),
        ) || ScreenPolicy.sensitive(described, anyLength = true)
        if (!needed) return null
        val step = found.joinToString(" ").ifBlank { described }.ifBlank { hit?.viewIdResourceName?.substringAfterLast('/').orEmpty() }
        return ScreenConsent(page.app, step.take(200), draft)
    }

    private fun describe(service: LocalControl, consent: ScreenConsent): String {
        val app = appName(service, consent.app)
        val step = consent.step.ifBlank { service.tr("没有名称的按钮", "a button without a name") }
        return buildString {
            append(service.tr("应用：$app", "App: $app")).append('\n')
            append(service.tr("按下：$step", "Press: $step"))
            if (consent.content.isNotBlank()) append("\n\n").append(consent.content.take(2000))
        }
    }

    private fun staleTarget(page: PhoneScreen): JSONObject {
        rememberOcr(page)
        return page.json().put("error", "stale_target")
    }

    private fun rememberOcr(page: PhoneScreen?) {
        publishedOcr = page?.takeIf { it.elements.values.any(Element::ocr) }
        if (publishedOcr == null) ocrIds.assign("", emptyList())
    }

    private suspend fun readOcr(
        service: LocalControl, screen: ScreenActions, page: PhoneScreen,
        displayId: Int, option: Boolean? = null,
    ): PhoneScreen {
        val virtual = displayId != Display.DEFAULT_DISPLAY
        if (!needsScreenOcr(page.elements.values, option)) return page
        if (Build.VERSION.SDK_INT < 34) return page.withOcr(emptyMap(), "requires_android_14")
        if (page.hasPassword) return page.withOcr(emptyMap(), "password_field")
        val area = screen.windowArea(page) ?: return page.withOcr(emptyMap(), "unavailable")
        val recognized = try {
            windowJpeg(service, page.window)?.let { recognizeScreenLines(it) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: RuntimeException) {
            null
        } ?: return page.withOcr(emptyMap(), "unavailable")
        if (virtual) display.verifyTask(displayId)
        check(screen.windowArea(page) == area) { "stale_target" }
        if (area.imagePoint(0, 0, recognized.width, recognized.height) == null) {
            return page.withOcr(emptyMap(), "unavailable")
        }
        val lines = recognized.lines.mapNotNull { line ->
            val (x, y) = area.imagePoint(line.x, line.y, recognized.width, recognized.height) ?: return@mapNotNull null
            Element("OCRText", "", line.text, "", x, y, editable = false, clickable = true,
                scrollable = false, enabled = true, checked = null, selected = false, ocr = true)
        }
        return page.withOcr(ocrIds.assign("${page.app}/${page.window}", lines), "ok")
    }

    private suspend fun read(screen: ScreenActions, displayId: Int): PhoneScreen {
        val virtual = displayId != Display.DEFAULT_DISPLAY
        if (virtual) display.verifyTask(displayId)
        val root = checkNotNull(screen.root()) { "window_unavailable" }
        val page = capture(root, ids)
        if (virtual) check(screen.root()?.windowId == page.window) { "stale_target" }
        return page
    }

    private suspend fun waitFor(screen: ScreenActions, args: JSONObject, virtual: Boolean): JSONObject {
        val text = args.optString("text")
        val resource = args.optString("resource")
        require(text.isNotBlank() || resource.isNotBlank())
        val deadline = SystemClock.elapsedRealtime() + args.optLong("timeoutMs", 5000).coerceIn(100, 30000)
        do {
            val root = screen.root()
            if (root != null) {
                val page = capture(root, ids)
                val match = page.elements.entries.firstOrNull { (_, node) ->
                    (text.isEmpty() || node.text.contains(text) || node.description.contains(text)) &&
                        (resource.isEmpty() || node.resource == resource)
                }
                if (match != null) {
                    if (virtual) check(screen.root()?.windowId == page.window) { "stale_target" }
                    rememberOcr(null)
                    return page.json().put("match", match.key)
                }
            }
            delay(150)
        } while (SystemClock.elapsedRealtime() < deadline)
        return failure("timeout")
    }

    private suspend fun dispatch(service: LocalControl, displayId: Int, path: Path, duration: Long) {
        val gesture = GestureDescription.Builder().setDisplayId(displayId)
            .addStroke(GestureDescription.StrokeDescription(path, 0, duration)).build()
        val timeout = maxOf(2000, duration + 1500)
        val completed = if (displayId != Display.DEFAULT_DISPLAY) {
            withContext(NonCancellable) { swipe(service, gesture, timeout) }
        } else swipe(service, gesture, timeout)
        check(completed) { "Gesture interrupted" }
    }

    private suspend fun swipe(service: AccessibilityService, gesture: GestureDescription, timeout: Long): Boolean =
        withTimeoutOrNull(timeout) {
            suspendCancellableCoroutine { continuation ->
                val callback = object : AccessibilityService.GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription) = continuation.resume(true)
                    override fun onCancelled(gestureDescription: GestureDescription) = continuation.resume(false)
                }
                if (!service.dispatchGesture(gesture, callback, null)) continuation.resume(false)
            }
        } ?: false

    private fun booleanArgument(args: JSONObject, key: String) =
        args.opt(key)?.let { it as? Boolean ?: error("invalid_arguments") }

    private fun flag(args: JSONObject, key: String) = booleanArgument(args, key) ?: false

    private companion object {
        fun confirmedToolTitle(tool: String): Int? = when (tool) {
            "notification_reply" -> R.string.pc_notification_reply_confirm
            "notification_open" -> R.string.pc_extra_open_notification
            "notification_dismiss" -> R.string.pc_extra_dismiss_notification
            "share_to_app" -> R.string.pc_phone_share_title
            "app_note" -> R.string.pc_extra_save_guide
            "file_write", "file_write_binary", "file_mkdir", "file_move", "file_delete",
            "archive_create", "archive_extract", "browser_click", "browser_type", "volume_set", "brightness_set",
            "sound_mode", "dnd_set", "flashlight", "alarm_set", "alarm_show", "system_panel", "call_app_set" -> R.string.pc_extra_confirm
            else -> null
        }

        val editorKeys = setOf("enter", "search", "delete")
        val globalKeys = mapOf(
            "back" to AccessibilityService.GLOBAL_ACTION_BACK,
            "home" to AccessibilityService.GLOBAL_ACTION_HOME,
            "recents" to AccessibilityService.GLOBAL_ACTION_RECENTS,
            "notifications" to AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS,
            "quick_settings" to AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS,
            "lock_screen" to AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN,
        )
    }
}
