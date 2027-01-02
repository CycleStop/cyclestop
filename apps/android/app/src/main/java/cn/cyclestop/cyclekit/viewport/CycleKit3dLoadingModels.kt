package cn.cyclestop.cyclekit.viewport

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

enum class CycleKit3dLoadingStageId(
    val wireValue: String,
    val rangeStart: Double,
    val rangeEnd: Double,
    val defaultLabelZh: String,
) {
    BOOT("boot", 0.00, 0.10, "正在准备 3D 视口…"),
    GPU_INIT("gpu_init", 0.10, 0.15, "正在初始化图形设备…"),
    WORLD_AND_RIDER("world_and_rider", 0.15, 0.38, "正在加载赛道地形与车手…"),
    MATERIALS_AND_BATCH("materials_and_batch", 0.38, 0.52, "正在构建材质与沿途景物…"),
    PIPELINE_COMPILE("pipeline_compile", 0.52, 0.84, "正在预编译沿途光影…"),
    SHADOW_REFLECTION("shadow_reflection", 0.84, 0.94, "正在预热阴影与反射通道…"),
    FIRST_FRAME("first_frame", 0.94, 1.00, "正在提交首帧画面…");

    companion object {
        fun fromWireValue(raw: String?): CycleKit3dLoadingStageId? {
            if (raw.isNullOrBlank()) return null
            return entries.firstOrNull { it.wireValue == raw.trim() }
        }
    }
}

data class CycleKit3dLoadingStatus(
    val generation: Int,
    val stage: CycleKit3dLoadingStageId,
    val stageProgress: Double,
    val overallProgress: Double,
    val labelZh: String,
    val elapsedMs: Long,
) {
    fun mergedMonotonically(previous: CycleKit3dLoadingStatus?): CycleKit3dLoadingStatus {
        if (previous == null || previous.generation != generation) return this
        if (overallProgress >= previous.overallProgress) return this
        return copy(
            overallProgress = previous.overallProgress,
            elapsedMs = maxOf(elapsedMs, previous.elapsedMs),
        )
    }
}

enum class CycleKit3dExpectedLoadTier(val wireValue: String) {
    FAST("fast"),
    STANDARD("standard"),
    COLD_HEAVY("cold_heavy"),
}

enum class CycleKit3dCacheWarmth(val wireValue: String) {
    COLD("cold"),
    WARM("warm"),
}

enum class CycleKit3dSceneComplexity(val wireValue: String) {
    LIGHT("light"),
    MEDIUM("medium"),
    HEAVY("heavy"),
}

data class CycleKit3dLoadExpectationSignal(
    val expectedLoadTier: CycleKit3dExpectedLoadTier,
    val estimatedMinMs: Int,
    val estimatedMaxMs: Int,
    val cacheWarmth: CycleKit3dCacheWarmth,
    val sceneComplexity: CycleKit3dSceneComplexity,
    val reasons: List<String>,
)

enum class CycleKit3dLoadingPhase {
    PHASE1_INTRO,
    PHASE2_PROGRESS,
    PHASE3_BRIEFING,
}

data class CycleKit3dLoadingStateMachineSnapshot(
    val phase: CycleKit3dLoadingPhase,
    val showProgressBar: Boolean,
    val showRouteBriefing: Boolean,
    val showMinimalEscape: Boolean,
    val canRevealNow: Boolean,
)

data class CycleKit3dLoadingHistorySnapshot(
    val warmKeys: List<String> = emptyList(),
    val emaBySceneKey: Map<String, Int> = emptyMap(),
    val samplesBySceneKey: Map<String, List<Int>> = emptyMap(),
)

object CycleKit3dLoadingFoundation {
    const val FAST_MIN_HOLD_MS = 600L
    const val PHASE1_END_MS = 2_000L
    const val PHASE3_DEFAULT_START_MS = 8_000L
    const val PHASE3_COLD_HEAVY_START_MS = 3_500L
    const val ESCAPE_HATCH_START_MS = 15_000L
    const val HARD_BUDGET_MS = 20_000L

    fun buildShaderWarmKey(
        appBuild: String,
        osVersion: String,
        gpuTier: String,
        worldId: String,
        qualityKey: String,
    ): String {
        fun clean(raw: String): String {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return "unknown"
            return trimmed.replace(':', '_').replace(' ', '_')
        }
        return listOf(appBuild, osVersion, gpuTier, worldId, qualityKey).joinToString(":") { clean(it) }
    }

    fun buildSceneQualityKey(worldId: String, qualityKey: String): String =
        "${worldId.trim()}:${qualityKey.trim()}"

    fun inferSceneComplexity(
        totalTrackMeters: Double?,
        hasHeavyVisuals: Boolean,
    ): CycleKit3dSceneComplexity {
        val track = totalTrackMeters ?: 0.0
        if (hasHeavyVisuals || track >= 30_000.0) return CycleKit3dSceneComplexity.HEAVY
        if (track >= 12_000.0) return CycleKit3dSceneComplexity.MEDIUM
        return CycleKit3dSceneComplexity.LIGHT
    }

    fun predictExpectation(
        sceneComplexity: CycleKit3dSceneComplexity,
        cacheWarmth: CycleKit3dCacheWarmth,
        isLowRamDevice: Boolean = false,
        isMobile: Boolean = true,
        hasHeavyVisuals: Boolean = false,
        effectiveEngine: String = "webgpu",
        emaStartupMs: Int? = null,
    ): CycleKit3dLoadExpectationSignal {
        val reasons = mutableListOf<String>()
        if (cacheWarmth == CycleKit3dCacheWarmth.COLD) reasons.add("COLD_SHADER_CACHE")
        if (sceneComplexity == CycleKit3dSceneComplexity.HEAVY) reasons.add("HEAVY_SCENE")
        if (hasHeavyVisuals) reasons.add("HEAVY_VISUAL_EFFECTS")
        if (isLowRamDevice) reasons.add("LOW_RAM_DEVICE")
        if (effectiveEngine != "webgpu") reasons.add("ENGINE_${effectiveEngine.uppercase()}")
        if (emaStartupMs != null) {
            if (emaStartupMs > 7_500) reasons.add("HIGH_EMA_STARTUP")
            else if (emaStartupMs <= 3_500) reasons.add("FAST_EMA_STARTUP")
        }

        val isColdHeavy =
            (cacheWarmth == CycleKit3dCacheWarmth.COLD && sceneComplexity == CycleKit3dSceneComplexity.HEAVY && (isMobile || hasHeavyVisuals)) ||
                (isLowRamDevice && sceneComplexity == CycleKit3dSceneComplexity.HEAVY) ||
                ((emaStartupMs ?: 0) > 7_500) ||
                (isMobile && cacheWarmth == CycleKit3dCacheWarmth.COLD && hasHeavyVisuals)

        if (isColdHeavy) {
            return CycleKit3dLoadExpectationSignal(
                expectedLoadTier = CycleKit3dExpectedLoadTier.COLD_HEAVY,
                estimatedMinMs = 8_000,
                estimatedMaxMs = 14_000,
                cacheWarmth = cacheWarmth,
                sceneComplexity = sceneComplexity,
                reasons = reasons,
            )
        }

        val isFast =
            (cacheWarmth == CycleKit3dCacheWarmth.WARM && !isLowRamDevice && sceneComplexity == CycleKit3dSceneComplexity.LIGHT) ||
                (emaStartupMs != null && emaStartupMs <= 3_500 && !hasHeavyVisuals)

        if (isFast) {
            return CycleKit3dLoadExpectationSignal(
                expectedLoadTier = CycleKit3dExpectedLoadTier.FAST,
                estimatedMinMs = 1_000,
                estimatedMaxMs = 3_500,
                cacheWarmth = cacheWarmth,
                sceneComplexity = sceneComplexity,
                reasons = reasons,
            )
        }

        return CycleKit3dLoadExpectationSignal(
            expectedLoadTier = CycleKit3dExpectedLoadTier.STANDARD,
            estimatedMinMs = 3_500,
            estimatedMaxMs = 8_000,
            cacheWarmth = cacheWarmth,
            sceneComplexity = sceneComplexity,
            reasons = reasons,
        )
    }

    fun resolveStateMachine(
        elapsedMs: Long,
        expectedLoadTier: CycleKit3dExpectedLoadTier,
        isReady: Boolean,
    ): CycleKit3dLoadingStateMachineSnapshot {
        val elapsed = elapsedMs.coerceAtLeast(0L)
        val phase3Start = if (expectedLoadTier == CycleKit3dExpectedLoadTier.COLD_HEAVY) {
            PHASE3_COLD_HEAVY_START_MS
        } else {
            PHASE3_DEFAULT_START_MS
        }
        val phase = when {
            elapsed >= phase3Start -> CycleKit3dLoadingPhase.PHASE3_BRIEFING
            elapsed >= PHASE1_END_MS -> CycleKit3dLoadingPhase.PHASE2_PROGRESS
            else -> CycleKit3dLoadingPhase.PHASE1_INTRO
        }
        return CycleKit3dLoadingStateMachineSnapshot(
            phase = phase,
            showProgressBar = phase != CycleKit3dLoadingPhase.PHASE1_INTRO,
            showRouteBriefing = phase == CycleKit3dLoadingPhase.PHASE3_BRIEFING,
            showMinimalEscape = elapsed >= ESCAPE_HATCH_START_MS,
            canRevealNow = isReady && elapsed >= FAST_MIN_HOLD_MS,
        )
    }

    fun stepAsymptoticDisplayProgress(
        currentDisplay: Double,
        realStatus: CycleKit3dLoadingStatus?,
        isReady: Boolean,
    ): Double {
        val current = if (currentDisplay.isFinite()) currentDisplay.coerceIn(0.0, 1.0) else 0.0
        if (isReady) return 1.0
        if (realStatus == null) {
            val ceiling = CycleKit3dLoadingStageId.BOOT.rangeEnd - 0.02
            val next = current + (ceiling - current) * 0.03
            return maxOf(current, minOf(ceiling, next))
        }
        val realOverall = realStatus.overallProgress.coerceIn(0.0, 1.0)
        val ceiling = maxOf(realOverall, minOf(0.98, realStatus.stage.rangeEnd - 0.02))
        val baseline = maxOf(current, realOverall)
        if (baseline >= ceiling) return baseline
        return maxOf(baseline, minOf(ceiling, baseline + (ceiling - baseline) * 0.03))
    }

    fun updateHistory(
        history: CycleKit3dLoadingHistorySnapshot,
        warmKey: String,
        sceneQualityKey: String,
        startupMs: Int,
    ): CycleKit3dLoadingHistorySnapshot {
        val safeMs = startupMs.coerceIn(100, 120_000)
        val nextWarm = history.warmKeys.toMutableList()
        if (warmKey.isNotBlank() && !nextWarm.contains(warmKey)) {
            nextWarm.add(warmKey)
            if (nextWarm.size > 64) {
                nextWarm.subList(0, nextWarm.size - 64).clear()
            }
        }
        val prevSamples = history.samplesBySceneKey[sceneQualityKey].orEmpty()
        val nextSamples = (prevSamples + safeMs).takeLast(3)
        val prevEma = history.emaBySceneKey[sceneQualityKey]
        val nextEma = if (prevEma != null && nextSamples.size > 1) {
            (prevEma * 0.5 + safeMs * 0.5).roundToInt()
        } else {
            safeMs
        }
        return CycleKit3dLoadingHistorySnapshot(
            warmKeys = nextWarm,
            emaBySceneKey = history.emaBySceneKey + (sceneQualityKey to nextEma),
            samplesBySceneKey = history.samplesBySceneKey + (sceneQualityKey to nextSamples),
        )
    }
}

object CycleKit3dLoadingHistoryStore {
    private const val PREFS_NAME = "cyclestop_loading_perf_history_v1"
    private const val KEY_JSON = "history_json"

    fun read(context: Context): CycleKit3dLoadingHistorySnapshot {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_JSON, null) ?: return CycleKit3dLoadingHistorySnapshot()
        return runCatching {
            val obj = JSONObject(raw)
            val warmArr = obj.optJSONArray("warmKeys")
            val warm = buildList {
                if (warmArr != null) {
                    for (i in 0 until warmArr.length()) {
                        val v = warmArr.optString(i, "")
                        if (v.isNotBlank()) add(v)
                    }
                }
            }
            val emaObj = obj.optJSONObject("emaBySceneKey")
            val ema = buildMap {
                if (emaObj != null) {
                    val keys = emaObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = emaObj.optInt(k, -1)
                        if (v > 0) put(k, v)
                    }
                }
            }
            val samplesObj = obj.optJSONObject("samplesBySceneKey")
            val samples = buildMap {
                if (samplesObj != null) {
                    val keys = samplesObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val arr = samplesObj.optJSONArray(k) ?: continue
                        val list = buildList {
                            for (i in 0 until arr.length()) {
                                val v = arr.optInt(i, -1)
                                if (v > 0) add(v)
                            }
                        }
                        if (list.isNotEmpty()) put(k, list)
                    }
                }
            }
            CycleKit3dLoadingHistorySnapshot(warm, ema, samples)
        }.getOrDefault(CycleKit3dLoadingHistorySnapshot())
    }

    fun record(context: Context, warmKey: String, sceneQualityKey: String, startupMs: Int) {
        val updated = CycleKit3dLoadingFoundation.updateHistory(
            history = read(context),
            warmKey = warmKey,
            sceneQualityKey = sceneQualityKey,
            startupMs = startupMs,
        )
        val obj = JSONObject().apply {
            put("warmKeys", JSONArray(updated.warmKeys))
            put(
                "emaBySceneKey",
                JSONObject().apply {
                    updated.emaBySceneKey.forEach { (k, v) -> put(k, v) }
                },
            )
            put(
                "samplesBySceneKey",
                JSONObject().apply {
                    updated.samplesBySceneKey.forEach { (k, list) -> put(k, JSONArray(list)) }
                },
            )
        }
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_JSON, obj.toString()).apply()
    }
}
