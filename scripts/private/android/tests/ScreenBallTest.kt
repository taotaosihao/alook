package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Test
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertThrows

class ScreenBallTest {
    @Test fun shortPullReturnsToSameEdgeAndCrossingCenterSwitchesSides() {
        val range = DockRange(360, 720, 14, 64)
        for (left in listOf(true, false)) {
            assertEquals(left, range.dockLeft(left, 32))
            assertEquals(!left, range.dockLeft(left, 174))
        }
    }

    @Test fun dockHeightSurvivesRotationAndStaysOnScreen() {
        val portrait = DockRange(360, 720, 14, 64)
        val landscape = DockRange(720, 360, 14, 64)
        assertEquals(148, landscape.top(portrait.fraction(328)))
        assertEquals(296, landscape.top(portrait.fraction(800)))
        assertEquals(0, portrait.top(-1f))
        assertEquals(0, DockRange(12, 48, 14, 64).top(1f))
    }

    private fun node(text: String, description: String = "") =
        Element("View", "", text, description, 1, 2, false, false, false, true, null, false)

    @Test fun textPrefersLabelsAndSkipsDuplicateNodes() {
        assertEquals("标题\n返回", screenExcerpt(listOf(node(" 标题 ", "image"), node("标题"), node("", "返回"), node(""))))
    }

    @Test fun boundDoesNotSplitEmoji() {
        val prefix = "a".repeat(7999)
        assertEquals(prefix, screenExcerpt(listOf(node(prefix + "🙂"))))
    }

    @Test fun singleTapSkipsImageWhenTextIsAvailable() = runBlocking {
        var shots = 0
        val page = screenContent(false, { "一\n二\n三\n四" }) { shots++; null }
        assertEquals(ScreenContent("一\n二\n三\n四", null), page)
        assertEquals(0, shots)
    }

    @Test fun aMissingOrBrokenTreeCanStillProduceAnImage() = runBlocking {
        val image = byteArrayOf(1)
        assertEquals(ScreenContent("识别出的文字", null), screenContent(false, { "" }, { "识别出的文字" }) { image })
        assertEquals(image, screenContent(true, { error("tree unavailable") }, { error("OCR failed") }) { image }?.image)
        assertEquals(ScreenContent("hello", image), screenContent(true, { "hello" }) { image })
    }

    @Test fun aRejectedScreenshotKeepsTextWithoutReusingAnOldImage() = runBlocking {
        assertEquals(ScreenContent("text", null), screenContent(true, { "text" }) { throw SecurityException() })
        assertEquals(null, screenContent(true, { "" }) { null })
    }

    @Test fun cancellationDoesNotStartTheOtherSource() {
        assertThrows(CancellationException::class.java) {
            runBlocking { screenContent(true, { throw CancellationException() }) { null } }
        }
    }

    @Test fun screenBallTonePrioritizesReviewAndReflectsPhases() {
        assertEquals(AlookTone.WARNING, screenBallTone(reviewPending = true, reading = false, phase = ScreenTaskPhase.Running))
        assertEquals(AlookTone.WARNING, screenBallTone(reviewPending = false, reading = false, phase = ScreenTaskPhase.Approval))
        assertEquals(AlookTone.WARNING, screenBallTone(reviewPending = false, reading = false, phase = ScreenTaskPhase.Waiting))
        assertEquals(AlookTone.DANGER, screenBallTone(reviewPending = false, reading = false, phase = ScreenTaskPhase.Failed))
        assertEquals(AlookTone.SUCCESS, screenBallTone(reviewPending = false, reading = false, phase = ScreenTaskPhase.Done))
        assertEquals(AlookTone.ACTIVE, screenBallTone(reviewPending = false, reading = true, phase = null))
        assertEquals(AlookTone.ACTIVE, screenBallTone(reviewPending = false, reading = false, phase = ScreenTaskPhase.Running))
        assertEquals(AlookTone.NEUTRAL, screenBallTone(reviewPending = false, reading = false, phase = null))
    }

    @Test fun paletteTokensSeparateLightAndDarkSurfaces() {
        val light = alookPaletteFor(dark = false)
        val dark = alookPaletteFor(dark = true)
        assertEquals(0xFFFAF6EE.toInt(), light.canvas)
        assertEquals(0xFF141210.toInt(), dark.canvas)
        assertEquals(light.warning, light.toneForeground(AlookTone.WARNING))
        assertEquals(dark.success, dark.toneDot(AlookTone.SUCCESS))
    }

    @Test fun phoneTaskPrefixToggleIsReversible() {
        assertEquals("[手机任务] ", togglePhoneTaskPrefix(""))
        assertEquals("[手机任务] 打开微信", togglePhoneTaskPrefix("打开微信"))
        assertEquals("打开微信", togglePhoneTaskPrefix("[手机任务] 打开微信"))
        assertEquals("", togglePhoneTaskPrefix("  [手机任务]  "))
    }

    @Test fun sourceLabelAndReviewCountdownFormatCleanly() {
        assertEquals("mm", formatScreenSource("com.tencent.mm"))
        assertEquals("", formatScreenSource("   "))
        assertEquals("剩余 90 秒", formatReviewCountdown(90_000L))
        assertEquals("剩余 1 秒", formatReviewCountdown(1L))
        assertEquals("已超时", formatReviewCountdown(0L))
        assertEquals("已超时", formatReviewCountdown(-500L))
    }

    @Test fun floatingSheetHeightUsesOneThirdWithMinimumFloorAndCompactCounterFormats() {
        assertEquals(800, floatingSheetHeight(2400, 236))
        assertEquals(236, floatingSheetHeight(600, 236))
        assertEquals(236, floatingSheetHeight(0, 236))
        assertEquals("0/32k", formatCompactCounter(0))
        assertEquals("128/32k", formatCompactCounter(128))
    }

    @Test fun localeModeResolvesSystemAndManualOverridesAndEnglishCountdown() {
        assertEquals(true, AlookLocale.isChineseFor(AlookLanguageMode.ZH, "en"))
        assertEquals(false, AlookLocale.isChineseFor(AlookLanguageMode.EN, "zh"))
        assertEquals(true, AlookLocale.isChineseFor(AlookLanguageMode.SYSTEM, "zh"))
        assertEquals(true, AlookLocale.isChineseFor(AlookLanguageMode.SYSTEM, "zh-Hans"))
        assertEquals(false, AlookLocale.isChineseFor(AlookLanguageMode.SYSTEM, "en"))
        assertEquals("90s left", formatReviewCountdown(90_000L, zh = false))
        assertEquals("Timed out", formatReviewCountdown(0L, zh = false))
    }
}
