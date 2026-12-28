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

    @Test fun aScreenshotIsReadLaterAndAFailureLeavesNoText() = runBlocking {
        assertEquals("识别出的文字", recognizedText({ byteArrayOf(1) }) { " 识别出的文字\n" })
        assertEquals("", recognizedText({ null }) { error("not reached") })
        assertEquals("", recognizedText({ throw SecurityException() }) { "" })
        assertEquals("", recognizedText({ byteArrayOf(1) }) { error("OCR failed") })
    }

    @Test fun closingTheHandleStopsReading() {
        assertThrows(CancellationException::class.java) {
            runBlocking { recognizedText({ throw CancellationException() }) { "" } }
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

    @Test fun reviewCountdownFormatsCleanly() {
        assertEquals("剩余 90 秒", formatReviewCountdown(90_000L))
        assertEquals("剩余 1 秒", formatReviewCountdown(1L))
        assertEquals("已超时", formatReviewCountdown(0L))
        assertEquals("已超时", formatReviewCountdown(-500L))
    }

    @Test fun sheetGrowsForAConversationAndStaysAboveTheKeyboard() {
        assertEquals(864, floatingSheetHeight(2400, 2200, 330, conversing = false))
        assertEquals(1392, floatingSheetHeight(2400, 2200, 330, conversing = true))
        assertEquals(330, floatingSheetHeight(600, 560, 330, conversing = false))
        assertEquals(280, floatingSheetHeight(600, 280, 330, conversing = true))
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
