package org.cyclestop.rigsim.ui

import uniffi.rigsim_core.ScriptStep
import uniffi.rigsim_core.TrainerControlMode
import kotlin.math.roundToInt

/**
 * Pure formatting and layout math helpers for the inline Script Timeline card
 * and ERG override badge, kept framework-free for deterministic JVM unit tests.
 */
internal object ScriptTimelineFormatter {

    const val COASTING_BAR_HEIGHT_FRACTION: Float = 0.38f
    const val MIN_PEDALING_BAR_HEIGHT_FRACTION: Float = 0.24f

    fun extractErgOverrideWatts(controlMode: TrainerControlMode?): Int? {
        return (controlMode as? TrainerControlMode.Erg)?.targetWatts?.toInt()
    }

    fun formatMmSs(durationMs: Long): String {
        val totalSeconds = durationMs.coerceAtLeast(0L) / 1000L
        val minutes = totalSeconds / 60L
        val seconds = totalSeconds % 60L
        return "%d:%02d".format(minutes, seconds)
    }

    fun remainingStepSeconds(stepDurationMs: Long, stepElapsedMs: Long): Long {
        val remainingMs = (stepDurationMs - stepElapsedMs).coerceAtLeast(0L)
        if (remainingMs == 0L) return 0L
        return (remainingMs + 999L) / 1000L
    }

    fun formatStepDurationShort(durationMs: Long): String {
        val safeMs = durationMs.coerceAtLeast(0L)
        if (safeMs in 1L..999L) {
            return "${safeMs}ms"
        }
        val seconds = (safeMs + 500L) / 1000L
        return "${seconds}s"
    }

    fun formatStageSummary(stepIndex: Int, stepTotal: Int, step: ScriptStep): String {
        val safeTotal = stepTotal.coerceAtLeast(1)
        val displayIndex = (stepIndex + 1).coerceIn(1, safeTotal)
        return if (step.isPedaling) {
            "第 $displayIndex/$safeTotal 段 · ${step.basePowerWatts.roundToInt()}W / ${step.cadenceRpm.roundToInt()}rpm"
        } else {
            "第 $displayIndex/$safeTotal 段 · 停脚滑行 0W"
        }
    }

    fun formatLiveTimer(
        totalElapsedMs: Long,
        totalDurationMs: Long,
        stepElapsedMs: Long,
        stepDurationMs: Long,
    ): String {
        val elapsedStr = formatMmSs(totalElapsedMs)
        val totalStr = formatMmSs(totalDurationMs)
        val remSec = remainingStepSeconds(stepDurationMs, stepElapsedMs)
        return "已播 $elapsedStr / $totalStr · 本段剩 ${remSec}s"
    }

    fun formatSegmentCaption(step: ScriptStep): String {
        val dur = formatStepDurationShort(step.durationMs.toLong())
        return if (step.isPedaling) {
            "${step.basePowerWatts.roundToInt()}W $dur"
        } else {
            "停脚 $dur"
        }
    }

    fun maxPedalingPowerWatts(steps: List<ScriptStep>): Double {
        return steps
            .asSequence()
            .filter { it.isPedaling }
            .map { it.basePowerWatts }
            .maxOrNull()
            ?.coerceAtLeast(1.0)
            ?: 1.0
    }

    fun stepBarHeightFraction(step: ScriptStep, maxPowerWatts: Double): Float {
        if (!step.isPedaling) {
            return COASTING_BAR_HEIGHT_FRACTION
        }
        val denom = maxPowerWatts.coerceAtLeast(1.0)
        return (step.basePowerWatts / denom)
            .toFloat()
            .coerceIn(MIN_PEDALING_BAR_HEIGHT_FRACTION, 1.0f)
    }

    fun stepProgressFraction(stepElapsedMs: Long, stepDurationMs: Long): Float {
        if (stepDurationMs <= 0L) return 0f
        return (stepElapsedMs.toDouble() / stepDurationMs.toDouble())
            .toFloat()
            .coerceIn(0f, 1f)
    }
}
