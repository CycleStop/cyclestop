package cn.cyclestop.cyclekit.ui.theme

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

// MARK: - Cross-Platform Graphics Preferences Schema v1.1.1 (1:1 Diana Spec)

enum class BaseGraphicsPreset(
    val storageValue: String,
    val labelZh: String,
    val qualityTierNumber: Int
) {
    LOW("low", "流畅", 1),
    STANDARD("standard", "标准", 2),
    HIGH("high", "高画质", 3);

    companion object {
        fun fromStorageValue(raw: String?, fallback: BaseGraphicsPreset = STANDARD): BaseGraphicsPreset {
            return when (raw?.trim()?.lowercase()) {
                "low", "smooth" -> LOW
                "standard", "medium" -> STANDARD
                "high" -> HIGH
                else -> fallback
            }
        }
    }
}

enum class GraphicsPreset(
    val storageValue: String,
    val labelZh: String
) {
    AUTO("auto", "自动"),
    LOW("low", "流畅"),
    STANDARD("standard", "标准"),
    HIGH("high", "高画质"),
    CUSTOM("custom", "自定义");

    companion object {
        fun fromStorageValue(raw: String?, fallback: GraphicsPreset = AUTO): GraphicsPreset {
            return when (raw?.trim()?.lowercase()) {
                "auto" -> AUTO
                "low", "smooth" -> LOW
                "standard", "medium" -> STANDARD
                "high" -> HIGH
                "custom" -> CUSTOM
                else -> fallback
            }
        }
    }
}

enum class SceneDetailPreference(
    val storageValue: String,
    val labelZh: String
) {
    FOLLOW_PRESET("follow_preset", "跟随预设"),
    LOW("low", "低"),
    MEDIUM("medium", "中"),
    HIGH("high", "高");

    companion object {
        fun fromStorageValue(raw: String?): SceneDetailPreference {
            return when (raw?.trim()?.lowercase()) {
                "low" -> LOW
                "medium" -> MEDIUM
                "high" -> HIGH
                else -> FOLLOW_PRESET
            }
        }
    }
}

enum class EffectiveSceneDetail(val wireValue: String) {
    LOW("low"),
    MEDIUM("medium"),
    HIGH("high")
}

enum class ResolutionPreset(
    val storageValue: String,
    val labelZh: String
) {
    AUTO("auto", "自动"),
    POWER_SAVER("power_saver", "省电"),
    BALANCED("balanced", "均衡"),
    CRISP("crisp", "清晰");

    companion object {
        fun fromStorageValue(raw: String?): ResolutionPreset {
            return when (raw?.trim()?.lowercase()) {
                "power_saver" -> POWER_SAVER
                "balanced" -> BALANCED
                "crisp" -> CRISP
                else -> AUTO
            }
        }
    }
}

enum class TargetFpsPreference(
    val numericFps: Int?,
    val labelZh: String
) {
    AUTO(null, "自动 · 优先 60"),
    FPS_30(30, "30 FPS"),
    FPS_60(60, "60 FPS"),
    FPS_90(90, "90 FPS"),
    FPS_120(120, "120 FPS");

    fun toJsonValue(): Any = numericFps ?: "auto"

    companion object {
        /** Strictly exposed UI options (90/120 protocol-reserved only, never shown in UI). */
        val UI_OPTIONS: List<TargetFpsPreference> = listOf(AUTO, FPS_30, FPS_60)

        fun fromRaw(raw: Any?): TargetFpsPreference {
            return when (raw) {
                is Number -> when (raw.toInt()) {
                    30 -> FPS_30
                    60 -> FPS_60
                    90 -> FPS_90
                    120 -> FPS_120
                    else -> AUTO
                }
                is String -> when (raw.trim().lowercase()) {
                    "30" -> FPS_30
                    "60" -> FPS_60
                    "90" -> FPS_90
                    "120" -> FPS_120
                    else -> AUTO
                }
                else -> AUTO
            }
        }
    }
}

data class RenderEnginePreference(val rawValue: String) {
    val normalized: String = normalizeRaw(rawValue)

    val summaryLabelZh: String
        get() = when (normalized) {
            "webgpu_compat" -> "WebGPU 兼容"
            "webgl2" -> "WebGL2"
            else -> "自动"
        }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is RenderEnginePreference) return false
        return normalized == other.normalized
    }

    override fun hashCode(): Int = normalized.hashCode()

    companion object {
        val AUTO = RenderEnginePreference("auto")
        val WEBGPU_COMPAT = RenderEnginePreference("webgpu_compat")
        val WEBGL2 = RenderEnginePreference("webgl2")

        fun normalizeRaw(raw: String?): String {
            return when (raw?.trim()?.lowercase()) {
                "webgpu_compat", "webgpu-compat", "compatibility" -> "webgpu_compat"
                "webgl2" -> "webgl2"
                else -> "auto"
            }
        }
    }
}

data class EngineCapabilities(
    val shadowsSupported: Boolean = true,
    val windParticlesSupported: Boolean = true,
    val waterReflectionsSupported: Boolean = true,
    val msaaSupported: Boolean = true
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("shadowsSupported", shadowsSupported)
        put("windParticlesSupported", windParticlesSupported)
        put("waterReflectionsSupported", waterReflectionsSupported)
        put("msaaSupported", msaaSupported)
    }

    companion object {
        val FULL = EngineCapabilities(true, true, true, true)
        val COMPAT = EngineCapabilities(false, true, false, false)

        fun fromJson(obj: JSONObject?): EngineCapabilities {
            if (obj == null) return FULL
            return EngineCapabilities(
                shadowsSupported = obj.optBoolean("shadowsSupported", true),
                windParticlesSupported = obj.optBoolean("windParticlesSupported", true),
                waterReflectionsSupported = obj.optBoolean("waterReflectionsSupported", true),
                msaaSupported = obj.optBoolean("msaaSupported", true)
            )
        }
    }
}

data class GraphicsEffects(
    val shadows: Boolean,
    val windParticles: Boolean,
    val waterReflections: Boolean,
    val msaa: Boolean
)

enum class GraphicsEffectKey {
    SHADOWS,
    WIND_PARTICLES,
    WATER_REFLECTIONS,
    MSAA
}

data class GraphicsPreferences(
    val preset: GraphicsPreset = GraphicsPreset.AUTO,
    val basePreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD,
    val targetFps: TargetFpsPreference = TargetFpsPreference.AUTO,
    val resolutionPreset: ResolutionPreset = ResolutionPreset.AUTO,
    val dynamicResolution: Boolean = true,
    val sceneDetail: SceneDetailPreference = SceneDetailPreference.FOLLOW_PRESET,
    val shadows: Boolean = true,
    val windParticles: Boolean = true,
    val waterReflections: Boolean = false,
    val msaa: Boolean = true,
    val showFps: Boolean = false,
    val renderEngine: RenderEnginePreference = RenderEnginePreference.AUTO
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("preset", preset.storageValue)
        put("basePreset", basePreset.storageValue)
        put("targetFps", targetFps.toJsonValue())
        put("resolutionPreset", resolutionPreset.storageValue)
        put("dynamicResolution", dynamicResolution)
        put("sceneDetail", sceneDetail.storageValue)
        put("shadows", shadows)
        put("windParticles", windParticles)
        put("waterReflections", waterReflections)
        put("msaa", msaa)
        put("showFps", showFps)
        put("renderEngine", renderEngine.normalized)
    }

    fun toJsonString(): String = toJson().toString()

    companion object {
        fun fromJsonString(
            raw: String?,
            legacyQuality: Preferred3dQuality? = null,
            resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD
        ): GraphicsPreferences {
            if (raw.isNullOrBlank()) {
                if (legacyQuality != null) {
                    val base = BaseGraphicsPreset.fromStorageValue(legacyQuality.storageValue, resolvedAutoPreset)
                    val defs = GraphicsSettingsResolver.effectDefaults(base)
                    return GraphicsPreferences(
                        preset = GraphicsPreset.fromStorageValue(base.storageValue),
                        basePreset = base,
                        shadows = defs.shadows,
                        windParticles = defs.windParticles,
                        waterReflections = defs.waterReflections,
                        msaa = defs.msaa
                    )
                }
                return GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset)
            }
            return try {
                val obj = JSONObject(raw)
                val legacyBase = legacyQuality?.let {
                    BaseGraphicsPreset.fromStorageValue(it.storageValue, resolvedAutoPreset)
                }
                val legacyPreset = legacyBase?.let { GraphicsPreset.fromStorageValue(it.storageValue) }
                val preset = if (obj.has("preset") && obj.optString("preset", "").isNotBlank()) {
                    GraphicsPreset.fromStorageValue(obj.optString("preset", ""), legacyPreset ?: GraphicsPreset.AUTO)
                } else {
                    legacyPreset ?: GraphicsPreset.AUTO
                }
                val inferredBase = when (preset) {
                    GraphicsPreset.LOW -> BaseGraphicsPreset.LOW
                    GraphicsPreset.HIGH -> BaseGraphicsPreset.HIGH
                    GraphicsPreset.STANDARD -> BaseGraphicsPreset.STANDARD
                    else -> legacyBase ?: resolvedAutoPreset
                }
                val basePreset = if (obj.has("basePreset") && obj.optString("basePreset", "").isNotBlank()) {
                    BaseGraphicsPreset.fromStorageValue(obj.optString("basePreset", ""), inferredBase)
                } else {
                    inferredBase
                }
                val defs = GraphicsSettingsResolver.effectDefaults(if (preset == GraphicsPreset.AUTO) resolvedAutoPreset else basePreset)
                GraphicsPreferences(
                    preset = preset,
                    basePreset = basePreset,
                    targetFps = TargetFpsPreference.fromRaw(obj.opt("targetFps")),
                    resolutionPreset = ResolutionPreset.fromStorageValue(obj.optString("resolutionPreset", "auto")),
                    dynamicResolution = obj.optBoolean("dynamicResolution", true),
                    sceneDetail = SceneDetailPreference.fromStorageValue(obj.optString("sceneDetail", "follow_preset")),
                    shadows = if (obj.has("shadows")) obj.optBoolean("shadows", defs.shadows) else defs.shadows,
                    windParticles = if (obj.has("windParticles")) obj.optBoolean("windParticles", defs.windParticles) else defs.windParticles,
                    waterReflections = if (obj.has("waterReflections")) obj.optBoolean("waterReflections", defs.waterReflections) else defs.waterReflections,
                    msaa = if (obj.has("msaa")) obj.optBoolean("msaa", defs.msaa) else defs.msaa,
                    showFps = obj.optBoolean("showFps", false),
                    renderEngine = RenderEnginePreference(obj.optString("renderEngine", "auto"))
                )
            } catch (_: Throwable) {
                GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset)
            }
        }
    }
}

enum class GraphicsSnapshotType(val wireValue: String) {
    LIVE("live"),
    LAST_TRIAL("last_trial"),
    NONE("none");

    companion object {
        fun fromWire(raw: String?): GraphicsSnapshotType = when (raw) {
            "live" -> LIVE
            "last_trial" -> LAST_TRIAL
            else -> NONE
        }
    }
}

data class GraphicsRuntimeSnapshot(
    val sessionActive: Boolean = false,
    val snapshotType: GraphicsSnapshotType = GraphicsSnapshotType.NONE,
    val sampledAt: String? = null,
    val resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD,
    val requestedEngine: RenderEnginePreference = RenderEnginePreference.AUTO,
    val effectiveEngine: String? = null,
    val engineFallbackTriggered: Boolean = false,
    val engineCapabilities: EngineCapabilities = EngineCapabilities.FULL,
    val targetBufferWidth: Int? = null,
    val targetBufferHeight: Int? = null,
    val actualBufferWidth: Int? = null,
    val actualBufferHeight: Int? = null,
    val effectiveFpsCap: Int? = null,
    val measuredFps: Double? = null,
    val p95FrameMs: Int? = null,
    val longFrameCountOver100ms: Int = 0,
    val restrictionReasons: List<String> = emptyList(),
    val dynamicScaleActive: Boolean = false
) {
    fun toJsonString(): String = JSONObject().apply {
        put("sessionActive", sessionActive)
        put("snapshotType", snapshotType.wireValue)
        if (sampledAt != null) put("sampledAt", sampledAt)
        put("resolvedAutoPreset", resolvedAutoPreset.storageValue)
        put("requestedEngine", requestedEngine.normalized)
        if (effectiveEngine != null) put("effectiveEngine", effectiveEngine)
        put("engineFallbackTriggered", engineFallbackTriggered)
        put("engineCapabilities", engineCapabilities.toJson())
        if (targetBufferWidth != null) put("targetBufferWidth", targetBufferWidth)
        if (targetBufferHeight != null) put("targetBufferHeight", targetBufferHeight)
        if (actualBufferWidth != null) put("actualBufferWidth", actualBufferWidth)
        if (actualBufferHeight != null) put("actualBufferHeight", actualBufferHeight)
        if (effectiveFpsCap != null) put("effectiveFpsCap", effectiveFpsCap)
        if (measuredFps != null) put("measuredFps", measuredFps)
        if (p95FrameMs != null) put("p95FrameMs", p95FrameMs)
        put("longFrameCountOver100ms", longFrameCountOver100ms)
        put("restrictionReasons", JSONArray(restrictionReasons))
        put("dynamicScaleActive", dynamicScaleActive)
    }.toString()

    companion object {
        fun fromJsonString(raw: String?, resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD): GraphicsRuntimeSnapshot {
            if (raw.isNullOrBlank()) return GraphicsRuntimeSnapshot(resolvedAutoPreset = resolvedAutoPreset)
            return try {
                val o = JSONObject(raw)
                val reasons = mutableListOf<String>()
                val arr = o.optJSONArray("restrictionReasons")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val s = arr.optString(i, "")
                        if (s.isNotBlank()) reasons.add(s)
                    }
                }
                val rawType = GraphicsSnapshotType.fromWire(o.optString("snapshotType", "none"))
                GraphicsRuntimeSnapshot(
                    sessionActive = false,
                    snapshotType = if (rawType == GraphicsSnapshotType.LIVE) GraphicsSnapshotType.LAST_TRIAL else rawType,
                    sampledAt = o.optString("sampledAt", "").ifBlank { null },
                    resolvedAutoPreset = BaseGraphicsPreset.fromStorageValue(o.optString("resolvedAutoPreset", ""), resolvedAutoPreset),
                    requestedEngine = RenderEnginePreference(o.optString("requestedEngine", "auto")),
                    effectiveEngine = o.optString("effectiveEngine", "").ifBlank { null },
                    engineFallbackTriggered = o.optBoolean("engineFallbackTriggered", false),
                    engineCapabilities = EngineCapabilities.fromJson(o.optJSONObject("engineCapabilities")),
                    targetBufferWidth = if (o.has("targetBufferWidth")) o.optInt("targetBufferWidth").takeIf { it > 0 } else null,
                    targetBufferHeight = if (o.has("targetBufferHeight")) o.optInt("targetBufferHeight").takeIf { it > 0 } else null,
                    actualBufferWidth = if (o.has("actualBufferWidth")) o.optInt("actualBufferWidth").takeIf { it > 0 } else null,
                    actualBufferHeight = if (o.has("actualBufferHeight")) o.optInt("actualBufferHeight").takeIf { it > 0 } else null,
                    effectiveFpsCap = if (o.has("effectiveFpsCap")) o.optInt("effectiveFpsCap").takeIf { it > 0 } else null,
                    measuredFps = if (o.has("measuredFps")) o.optDouble("measuredFps").takeIf { it.isFinite() } else null,
                    p95FrameMs = if (o.has("p95FrameMs")) o.optInt("p95FrameMs").takeIf { it >= 0 } else null,
                    longFrameCountOver100ms = o.optInt("longFrameCountOver100ms", 0).coerceAtLeast(0),
                    restrictionReasons = reasons,
                    dynamicScaleActive = o.optBoolean("dynamicScaleActive", false)
                )
            } catch (_: Throwable) {
                GraphicsRuntimeSnapshot(resolvedAutoPreset = resolvedAutoPreset)
            }
        }
    }
}

enum class EffectBlockReason {
    COMPAT_OR_ENGINE,
    PRESET_LOW
}

data class EffectInterlockState(
    val capabilities: EngineCapabilities,
    val compatRestricted: Boolean,
    val shadowsBlocked: Boolean,
    val windParticlesBlocked: Boolean,
    val waterReflectionsBlocked: Boolean,
    val msaaBlocked: Boolean,
    val msaaBlockReason: EffectBlockReason?,
    val effectiveEffects: GraphicsEffects
)

data class ResolutionTierEstimate(
    val preset: ResolutionPreset,
    val width: Int,
    val height: Int,
    val maxPixels: Int,
    val dprCap: Double,
    val cappedByBudget: Boolean,
    val disabled: Boolean,
    val duplicateOf: ResolutionPreset?
)

data class ResolvedAndroidGraphicsPlan(
    val basePreset: BaseGraphicsPreset,
    val qualityTier: Int,
    val effectiveSceneDetail: EffectiveSceneDetail,
    val requestedEngine: RenderEnginePreference,
    val effectiveFpsCap: Int,
    val targetBufferWidth: Int,
    val targetBufferHeight: Int,
    val maxPixels: Int,
    val dprCap: Double,
    val dynamicResolution: Boolean,
    val effectiveEffects: GraphicsEffects,
    val shadowMapCap: Int,
    val restrictionReasons: List<String>
)

enum class FpsPillTone {
    STEADY,
    WARN,
    LOW
}

object GraphicsSettingsResolver {
    const val MOBILE_POWER_SAVER_MAX_PIXELS = 960_000
    const val MOBILE_BALANCED_MAX_PIXELS = 1_650_000
    const val MOBILE_CRISP_MAX_PIXELS = 2_400_000

    fun effectDefaults(base: BaseGraphicsPreset): GraphicsEffects = when (base) {
        BaseGraphicsPreset.LOW -> GraphicsEffects(false, false, false, false)
        // C2: standard defaults waterReflections = false
        BaseGraphicsPreset.STANDARD -> GraphicsEffects(true, true, false, true)
        BaseGraphicsPreset.HIGH -> GraphicsEffects(true, true, true, true)
    }

    fun defaultSceneDetail(base: BaseGraphicsPreset): EffectiveSceneDetail = when (base) {
        BaseGraphicsPreset.LOW -> EffectiveSceneDetail.LOW
        BaseGraphicsPreset.STANDARD -> EffectiveSceneDetail.MEDIUM
        BaseGraphicsPreset.HIGH -> EffectiveSceneDetail.HIGH
    }

    fun recommendedResolution(base: BaseGraphicsPreset): ResolutionPreset = when (base) {
        BaseGraphicsPreset.LOW -> ResolutionPreset.POWER_SAVER
        BaseGraphicsPreset.STANDARD -> ResolutionPreset.BALANCED
        BaseGraphicsPreset.HIGH -> ResolutionPreset.CRISP
    }

    fun defaultPreferences(resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD): GraphicsPreferences {
        val defs = effectDefaults(resolvedAutoPreset)
        return GraphicsPreferences(
            preset = GraphicsPreset.AUTO,
            basePreset = resolvedAutoPreset,
            targetFps = TargetFpsPreference.AUTO,
            resolutionPreset = ResolutionPreset.AUTO,
            dynamicResolution = true,
            sceneDetail = SceneDetailPreference.FOLLOW_PRESET,
            shadows = defs.shadows,
            windParticles = defs.windParticles,
            waterReflections = defs.waterReflections,
            msaa = defs.msaa,
            showFps = false,
            renderEngine = RenderEnginePreference.AUTO
        )
    }

    fun activeBasePreset(graphics: GraphicsPreferences, resolvedAutoPreset: BaseGraphicsPreset): BaseGraphicsPreset {
        return when (graphics.preset) {
            GraphicsPreset.AUTO -> resolvedAutoPreset
            GraphicsPreset.CUSTOM -> graphics.basePreset
            GraphicsPreset.LOW -> BaseGraphicsPreset.LOW
            GraphicsPreset.STANDARD -> BaseGraphicsPreset.STANDARD
            GraphicsPreset.HIGH -> BaseGraphicsPreset.HIGH
        }
    }

    fun applyPresetSelection(
        current: GraphicsPreferences,
        next: GraphicsPreset,
        resolvedAutoPreset: BaseGraphicsPreset
    ): GraphicsPreferences {
        if (next == GraphicsPreset.CUSTOM) return current
        val nextBase = when (next) {
            GraphicsPreset.AUTO -> resolvedAutoPreset
            GraphicsPreset.LOW -> BaseGraphicsPreset.LOW
            GraphicsPreset.STANDARD -> BaseGraphicsPreset.STANDARD
            GraphicsPreset.HIGH -> BaseGraphicsPreset.HIGH
            GraphicsPreset.CUSTOM -> current.basePreset
        }
        val defs = effectDefaults(nextBase)
        return current.copy(
            preset = next,
            basePreset = nextBase,
            sceneDetail = SceneDetailPreference.FOLLOW_PRESET,
            shadows = defs.shadows,
            windParticles = defs.windParticles,
            waterReflections = defs.waterReflections,
            msaa = defs.msaa
        )
    }

    fun applySceneDetail(
        current: GraphicsPreferences,
        detail: SceneDetailPreference,
        resolvedAutoPreset: BaseGraphicsPreset
    ): GraphicsPreferences {
        if (detail == SceneDetailPreference.FOLLOW_PRESET) {
            return current.copy(sceneDetail = SceneDetailPreference.FOLLOW_PRESET)
        }
        return current.copy(
            preset = GraphicsPreset.CUSTOM,
            basePreset = activeBasePreset(current, resolvedAutoPreset),
            sceneDetail = detail
        )
    }

    fun applyEffectToggle(
        current: GraphicsPreferences,
        key: GraphicsEffectKey,
        enabled: Boolean,
        resolvedAutoPreset: BaseGraphicsPreset
    ): GraphicsPreferences {
        val base = activeBasePreset(current, resolvedAutoPreset)
        return when (key) {
            GraphicsEffectKey.SHADOWS -> current.copy(preset = GraphicsPreset.CUSTOM, basePreset = base, shadows = enabled)
            GraphicsEffectKey.WIND_PARTICLES -> current.copy(preset = GraphicsPreset.CUSTOM, basePreset = base, windParticles = enabled)
            GraphicsEffectKey.WATER_REFLECTIONS -> current.copy(preset = GraphicsPreset.CUSTOM, basePreset = base, waterReflections = enabled)
            GraphicsEffectKey.MSAA -> current.copy(preset = GraphicsPreset.CUSTOM, basePreset = base, msaa = enabled)
        }
    }

    fun resetPresetGroupToAuto(
        current: GraphicsPreferences,
        resolvedAutoPreset: BaseGraphicsPreset
    ): GraphicsPreferences = applyPresetSelection(current, GraphicsPreset.AUTO, resolvedAutoPreset)

    fun resetEffectsToBasePreset(
        current: GraphicsPreferences,
        resolvedAutoPreset: BaseGraphicsPreset
    ): GraphicsPreferences {
        val defs = effectDefaults(activeBasePreset(current, resolvedAutoPreset))
        return current.copy(
            shadows = defs.shadows,
            windParticles = defs.windParticles,
            waterReflections = defs.waterReflections,
            msaa = defs.msaa
        )
    }

    fun resetAllToAuto(resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD): GraphicsPreferences =
        defaultPreferences(resolvedAutoPreset)

    fun defaultAutoPresetForMaxPixels(deviceMaxPixels: Int): BaseGraphicsPreset {
        return when {
            deviceMaxPixels <= MOBILE_POWER_SAVER_MAX_PIXELS -> BaseGraphicsPreset.LOW
            else -> BaseGraphicsPreset.STANDARD
        }
    }

    fun inferNextRideCapabilities(requestedEngine: RenderEnginePreference): EngineCapabilities {
        return if (requestedEngine == RenderEnginePreference.WEBGPU_COMPAT) {
            EngineCapabilities.COMPAT
        } else {
            EngineCapabilities.FULL
        }
    }

    fun inferCapabilities(
        requestedEngine: RenderEnginePreference,
        effectiveEngine: String?,
        reported: EngineCapabilities? = null,
        sessionActive: Boolean = true
    ): EngineCapabilities {
        // P1-01: When idle (no live ride session), C1 interlock depends ONLY on requestedEngine,
        // never locked or unlocked by a historical last_trial snapshot!
        if (!sessionActive) {
            return inferNextRideCapabilities(requestedEngine)
        }
        if (requestedEngine == RenderEnginePreference.WEBGPU_COMPAT || effectiveEngine?.lowercase() == "webgpu_compat") {
            return EngineCapabilities.COMPAT
        }
        return reported ?: EngineCapabilities.FULL
    }

    fun resolveEffectInterlock(
        graphics: GraphicsPreferences,
        runtime: GraphicsRuntimeSnapshot
    ): EffectInterlockState {
        val isLiveSession = runtime.sessionActive && runtime.snapshotType != GraphicsSnapshotType.LAST_TRIAL
        val caps = if (isLiveSession) {
            inferCapabilities(
                requestedEngine = graphics.renderEngine,
                effectiveEngine = runtime.effectiveEngine,
                reported = runtime.engineCapabilities,
                sessionActive = true
            )
        } else {
            inferNextRideCapabilities(graphics.renderEngine)
        }
        val presetLowBlock = graphics.preset == GraphicsPreset.LOW ||
            (graphics.preset == GraphicsPreset.AUTO && runtime.resolvedAutoPreset == BaseGraphicsPreset.LOW)
        val shadowsBlocked = !caps.shadowsSupported
        val windBlocked = !caps.windParticlesSupported
        val waterBlocked = !caps.waterReflectionsSupported
        val msaaBlockedByEngine = !caps.msaaSupported
        val msaaBlocked = msaaBlockedByEngine || presetLowBlock
        val msaaReason = when {
            msaaBlockedByEngine -> EffectBlockReason.COMPAT_OR_ENGINE
            presetLowBlock -> EffectBlockReason.PRESET_LOW
            else -> null
        }
        val compatRestricted = shadowsBlocked || waterBlocked || msaaBlockedByEngine
        return EffectInterlockState(
            capabilities = caps,
            compatRestricted = compatRestricted,
            shadowsBlocked = shadowsBlocked,
            windParticlesBlocked = windBlocked,
            waterReflectionsBlocked = waterBlocked,
            msaaBlocked = msaaBlocked,
            msaaBlockReason = msaaReason,
            effectiveEffects = GraphicsEffects(
                shadows = graphics.shadows && !shadowsBlocked,
                windParticles = graphics.windParticles && !windBlocked,
                waterReflections = graphics.waterReflections && !waterBlocked,
                msaa = graphics.msaa && !msaaBlocked
            )
        )
    }

    fun computeResolutionEstimates(
        viewportWidthDp: Double,
        viewportHeightDp: Double,
        density: Double,
        deviceMaxPixels: Int = MOBILE_CRISP_MAX_PIXELS,
        activeBasePreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD
    ): Map<ResolutionPreset, ResolutionTierEstimate> {
        val cssW = max(1.0, viewportWidthDp.roundToInt().toDouble())
        val cssH = max(1.0, viewportHeightDp.roundToInt().toDouble())
        val nativeDpr = max(1.0, if (density.isFinite()) density else 2.0)
        val area = cssW * cssH
        val nativePixels = (cssW * nativeDpr).roundToInt() * (cssH * nativeDpr).roundToInt()
        val ceiling = deviceMaxPixels.coerceIn(MOBILE_POWER_SAVER_MAX_PIXELS, MOBILE_CRISP_MAX_PIXELS)

        fun calc(preset: ResolutionPreset, budget: Int, dprCap: Double): ResolutionTierEstimate {
            val tierMax = min(budget, ceiling)
            val dprBudget = sqrt(tierMax.toDouble() / area)
            val rawCap = min(nativeDpr, dprCap)
            val effDpr = max(0.2, min(rawCap, dprBudget))
            var w = max(1, (cssW * effDpr).roundToInt())
            var h = max(1, (cssH * effDpr).roundToInt())
            if (w * h > tierMax) {
                val shrink = sqrt(tierMax.toDouble() / (w * h).toDouble())
                w = max(1, floor(w * shrink).toInt())
                h = max(1, floor(h * shrink).toInt())
            }
            val capped = (w * h < nativePixels && dprBudget < rawCap - 0.005) || budget > ceiling
            return ResolutionTierEstimate(preset, w, h, tierMax, dprCap, capped, false, null)
        }

        val ps = calc(ResolutionPreset.POWER_SAVER, MOBILE_POWER_SAVER_MAX_PIXELS, 1.25)
        var bal = calc(ResolutionPreset.BALANCED, MOBILE_BALANCED_MAX_PIXELS, 1.6)
        var cr = calc(ResolutionPreset.CRISP, MOBILE_CRISP_MAX_PIXELS, 2.0)

        if (bal.width == ps.width && bal.height == ps.height) {
            bal = bal.copy(disabled = true, duplicateOf = ResolutionPreset.POWER_SAVER)
        }
        if (cr.width == bal.width && cr.height == bal.height) {
            cr = cr.copy(disabled = true, duplicateOf = bal.duplicateOf ?: ResolutionPreset.BALANCED)
        }

        val rec = when (recommendedResolution(activeBasePreset)) {
            ResolutionPreset.POWER_SAVER -> ps
            ResolutionPreset.CRISP -> cr
            else -> bal
        }
        val autoEst = ResolutionTierEstimate(
            preset = ResolutionPreset.AUTO,
            width = rec.width,
            height = rec.height,
            maxPixels = rec.maxPixels,
            dprCap = rec.dprCap,
            cappedByBudget = rec.cappedByBudget,
            disabled = false,
            duplicateOf = null
        )
        return mapOf(
            ResolutionPreset.AUTO to autoEst,
            ResolutionPreset.POWER_SAVER to ps,
            ResolutionPreset.BALANCED to bal,
            ResolutionPreset.CRISP to cr
        )
    }

    fun resolveEffectivePlan(
        graphics: GraphicsPreferences,
        runtime: GraphicsRuntimeSnapshot,
        viewportWidthDp: Double,
        viewportHeightDp: Double,
        density: Double,
        deviceMaxPixels: Int = MOBILE_CRISP_MAX_PIXELS,
        thermalDowngradeActive: Boolean = false,
        memoryPressureActive: Boolean = false,
        hostRefreshCapHz: Int = 60
    ): ResolvedAndroidGraphicsPlan {
        val base = activeBasePreset(graphics, runtime.resolvedAutoPreset)
        val sceneDetail = when (graphics.sceneDetail) {
            SceneDetailPreference.FOLLOW_PRESET -> defaultSceneDetail(base)
            SceneDetailPreference.LOW -> EffectiveSceneDetail.LOW
            SceneDetailPreference.MEDIUM -> EffectiveSceneDetail.MEDIUM
            SceneDetailPreference.HIGH -> EffectiveSceneDetail.HIGH
        }
        val interlock = resolveEffectInterlock(graphics, runtime)
        val reasons = LinkedHashSet<String>()
        if (interlock.compatRestricted) reasons.add("COMPAT_FEATURE_CAP")

        var ceiling = deviceMaxPixels
        if (memoryPressureActive) {
            ceiling = min(ceiling, MOBILE_POWER_SAVER_MAX_PIXELS)
            reasons.add("MEMORY_PRESSURE")
        }
        if (graphics.renderEngine == RenderEnginePreference.WEBGPU_COMPAT) {
            ceiling = min(ceiling, MOBILE_POWER_SAVER_MAX_PIXELS)
        }

        val estimates = computeResolutionEstimates(viewportWidthDp, viewportHeightDp, density, ceiling, base)
        val chosen = estimates[graphics.resolutionPreset] ?: estimates.getValue(ResolutionPreset.AUTO)
        if (chosen.cappedByBudget) reasons.add("PIXEL_BUDGET_CAP")

        val requestedFps = min(60, graphics.targetFps.numericFps ?: 60)
        val hostCap = hostRefreshCapHz.coerceIn(15, 60)
        var effectiveFpsCap = min(requestedFps, hostCap)
        if (hostCap < requestedFps) reasons.add("HOST_REFRESH_CAP")
        if (thermalDowngradeActive && effectiveFpsCap > 30) {
            effectiveFpsCap = 30
            reasons.add("THERMAL_THROTTLE")
        }

        val shadowMapCap = if (!interlock.effectiveEffects.shadows) {
            0
        } else {
            when (sceneDetail) {
                EffectiveSceneDetail.HIGH -> 1536
                EffectiveSceneDetail.MEDIUM -> 1024
                EffectiveSceneDetail.LOW -> 512
            }
        }

        val tier = when {
            chosen.maxPixels <= MOBILE_POWER_SAVER_MAX_PIXELS -> 1
            chosen.maxPixels <= MOBILE_BALANCED_MAX_PIXELS -> 2
            else -> 3
        }

        return ResolvedAndroidGraphicsPlan(
            basePreset = base,
            qualityTier = tier,
            effectiveSceneDetail = sceneDetail,
            requestedEngine = graphics.renderEngine,
            effectiveFpsCap = effectiveFpsCap,
            targetBufferWidth = chosen.width,
            targetBufferHeight = chosen.height,
            maxPixels = chosen.maxPixels,
            dprCap = chosen.dprCap,
            dynamicResolution = graphics.dynamicResolution,
            effectiveEffects = interlock.effectiveEffects,
            shadowMapCap = shadowMapCap,
            restrictionReasons = reasons.toList()
        )
    }

    fun formatEngineHudTag(effectiveEngine: String?): String {
        val raw = effectiveEngine?.trim().orEmpty()
        if (raw.isEmpty()) return "--"
        return when (val lower = raw.lowercase()) {
            "webgpu" -> "WGPU"
            "webgpu_compat", "webgpu-compat", "webgpu compatibility" -> "WGPU-C"
            "webgl2" -> "GL2"
            else -> {
                if (lower.startsWith("webgl")) "GL2"
                else {
                    val cleaned = raw.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' || it == '-' }
                    if (cleaned.length in 2..6) cleaned else "--"
                }
            }
        }
    }

    fun formatEngineLabelZh(effectiveEngine: String?, fallbackTriggered: Boolean = false): String {
        val raw = effectiveEngine?.trim().orEmpty()
        if (raw.isEmpty()) return "首次进入骑行后自动检测"
        return when (raw.lowercase()) {
            "webgpu" -> "WebGPU"
            "webgpu_compat", "webgpu-compat" -> if (fallbackTriggered) "WebGPU 兼容（已自动回退）" else "WebGPU 兼容"
            "webgl2" -> if (fallbackTriggered) "WebGL2（已自动回退）" else "WebGL2"
            else -> raw
        }
    }

    fun formatRestrictionReasonZh(code: String): String = when (code) {
        "NO_HW_ADAPTER" -> "无硬件 WebGPU 适配器，已自动回退 WebGL2"
        "ADAPTER_FALLBACK" -> "图形驱动兼容受限，已自动回退保底引擎"
        "THERMAL_THROTTLE" -> "设备温控保护生效，已自动限制帧率或画布"
        "MEMORY_PRESSURE" -> "内存安全保护生效，已限制绘制像素上限"
        "PIXEL_BUDGET_CAP" -> "受本机像素安全上限约束"
        "DYNAMIC_RES_DOWNSCALE" -> "动态分辨率稳帧生效，已临时微调 3D 画布"
        "HOST_REFRESH_CAP" -> "受当前屏幕/窗口可用刷新率上限约束"
        "COMPAT_FEATURE_CAP" -> "兼容模式限制，已暂停阴影、水面反射与抗锯齿"
        else -> "受设备安全策略限制"
    }

    fun resolveFpsPillTone(measuredFps: Double?, effectiveFpsCap: Int?): FpsPillTone {
        if (measuredFps == null || !measuredFps.isFinite()) return FpsPillTone.STEADY
        val cap = (effectiveFpsCap ?: 60).takeIf { it > 0 } ?: 60
        if (cap <= 35) {
            return when {
                measuredFps >= 28.0 -> FpsPillTone.STEADY
                measuredFps >= 22.0 -> FpsPillTone.WARN
                else -> FpsPillTone.LOW
            }
        }
        return when {
            measuredFps >= 50.0 -> FpsPillTone.STEADY
            measuredFps >= 30.0 -> FpsPillTone.WARN
            else -> FpsPillTone.LOW
        }
    }

    private val ALLOWED_RESTRICTION_REASONS = setOf(
        "NO_HW_ADAPTER",
        "ADAPTER_FALLBACK",
        "THERMAL_THROTTLE",
        "MEMORY_PRESSURE",
        "PIXEL_BUDGET_CAP",
        "DYNAMIC_RES_DOWNSCALE",
        "HOST_REFRESH_CAP",
        "COMPAT_FEATURE_CAP"
    )
    private val ALLOWED_GPU_TIERS = setOf(
        "apple-m-series", "apple-m-series-compat",
        "apple-a-series", "apple-a-series-compat",
        "apple-gpu", "apple-gpu-compat",
        "qualcomm-adreno", "qualcomm-adreno-compat",
        "arm-mali", "arm-mali-compat",
        "img-powervr", "img-powervr-compat",
        "nvidia-desktop", "nvidia-desktop-compat",
        "amd-desktop", "amd-desktop-compat",
        "intel-igpu", "intel-igpu-compat",
        "software-fallback",
        "unknown", "unknown-compat"
    )
    private val ALLOWED_ENGINES = setOf("webgpu", "webgpu_compat", "webgl2")
    private val ALLOWED_PLATFORMS = setOf("macos", "windows", "ipados", "android")
    private val SAFE_WORLD_ID_REGEX = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$")
    private val SAFE_VERSION_REGEX = Regex("^[A-Za-z0-9._-]{1,32}$")
    private val SAFE_CODE_REGEX = Regex("^[A-Z0-9_]{2,48}$")
    private val SAFE_ISO_REGEX = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|[+-]\\d{2}:\\d{2})$")

    private fun clampDouble(v: Double, lo: Double, hi: Double): Double =
        if (!v.isFinite()) lo else v.coerceIn(lo, hi)

    /**
     * P1-10: Strict whitelist reconstructor for `ride_render_summary`.
     * Drops unknown keys (e.g. forged `extra` blobs), strips paths/PII from worldId/gpuTier/fallbackReason,
     * validates restrictionReasons against the 8-member enum, and bounds all numeric fields.
     */
    fun sanitizeRenderSummaryJson(raw: String): JSONObject? {
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        return sanitizeRenderSummaryObject(obj)
    }

    fun sanitizeRenderSummaryObject(obj: JSONObject): JSONObject {
        val rawWorld = obj.optString("worldId", "").trim()
        val safeWorld = if (SAFE_WORLD_ID_REGEX.matches(rawWorld) && !rawWorld.contains("..")) rawWorld else "unknown-world"

        val rawGpu = obj.optString("gpuTier", "").trim().lowercase()
        val safeGpu = if (rawGpu in ALLOWED_GPU_TIERS) rawGpu else "unknown"

        val rawEngine = obj.optString("actualEngine", "").trim().lowercase()
        val safeEngine = if (rawEngine in ALLOWED_ENGINES) rawEngine else "webgl2"

        val rawFallback = obj.optString("fallbackReason", "").trim().uppercase()
        val safeFallback = rawFallback.takeIf { SAFE_CODE_REGEX.matches(it) }

        val rawPlatform = obj.optString("platform", "").trim().lowercase()
        val safePlatform = if (rawPlatform in ALLOWED_PLATFORMS) rawPlatform else "android"

        val rawVersion = obj.optString("appVersion", "").trim()
        val safeVersion = if (SAFE_VERSION_REGEX.matches(rawVersion)) rawVersion else "unknown"

        val rawBuild = obj.optString("buildNumber", "").trim()
        val safeBuild = if (SAFE_VERSION_REGEX.matches(rawBuild)) rawBuild else "0"

        val rawIso = obj.optString("recordedAtIso", "").trim()
        val safeIso = if (SAFE_ISO_REGEX.matches(rawIso)) rawIso else "1970-01-01T00:00:00Z"

        val rawDetail = obj.optString("sceneDetail", "").trim().lowercase()
        val safeDetail = if (rawDetail in setOf("low", "medium", "high")) rawDetail else "medium"

        val effectsSrc = obj.optJSONObject("effects")
        val safeEffects = JSONObject().apply {
            put("shadows", effectsSrc?.optBoolean("shadows", false) ?: false)
            put("windParticles", effectsSrc?.optBoolean("windParticles", false) ?: false)
            put("waterReflections", effectsSrc?.optBoolean("waterReflections", false) ?: false)
            put("msaa", effectsSrc?.optBoolean("msaa", false) ?: false)
        }

        val safeReasons = JSONArray()
        val seenReasons = LinkedHashSet<String>()
        val reasonsSrc = obj.optJSONArray("restrictionReasons")
        if (reasonsSrc != null) {
            for (i in 0 until reasonsSrc.length()) {
                val code = reasonsSrc.optString(i, "").trim().uppercase()
                if (code in ALLOWED_RESTRICTION_REASONS && seenReasons.add(code)) {
                    safeReasons.put(code)
                }
            }
        }

        val safeTopFrames = JSONArray()
        val topSrc = obj.optJSONArray("topLongFrames")
        if (topSrc != null) {
            for (i in 0 until min(3, topSrc.length())) {
                val item = topSrc.optJSONObject(i) ?: continue
                safeTopFrames.put(
                    JSONObject().apply {
                        put("distM", clampDouble(item.optDouble("distM", 0.0), 0.0, 1_000_000.0))
                        put("dtMs", clampDouble(item.optDouble("dtMs", 0.0), 0.0, 60_000.0))
                        put("telemetryGapMs", clampDouble(item.optDouble("telemetryGapMs", 0.0), 0.0, 60_000.0))
                    }
                )
            }
        }

        return JSONObject().apply {
            put("schemaVersion", 1)
            put("eventName", "ride_render_summary")
            put("recordedAtIso", safeIso)
            put("requestedEngine", RenderEnginePreference(obj.optString("requestedEngine", "auto")).normalized)
            put("actualEngine", safeEngine)
            if (safeFallback != null) put("fallbackReason", safeFallback)
            put("qualityPreset", GraphicsPreset.fromStorageValue(obj.optString("qualityPreset", "standard")).storageValue)
            put("basePreset", BaseGraphicsPreset.fromStorageValue(obj.optString("basePreset", "standard")).storageValue)
            put("sceneDetail", safeDetail)
            put("resolutionPreset", ResolutionPreset.fromStorageValue(obj.optString("resolutionPreset", "auto")).storageValue)
            put("dynamicResolution", obj.optBoolean("dynamicResolution", true))
            put("effects", safeEffects)
            put("worldId", safeWorld)
            put("platform", safePlatform)
            put("appVersion", safeVersion)
            put("buildNumber", safeBuild)
            put("gpuTier", safeGpu)
            put("totalFrames", obj.optInt("totalFrames", 0).coerceIn(0, 10_000_000))
            put("fpsP50", clampDouble(obj.optDouble("fpsP50", 0.0), 0.0, 300.0))
            put("fpsP10", clampDouble(obj.optDouble("fpsP10", 0.0), 0.0, 300.0))
            put("p95FrameMs", clampDouble(obj.optDouble("p95FrameMs", 0.0), 0.0, 60_000.0))
            put("below30FpsRatio", clampDouble(obj.optDouble("below30FpsRatio", 0.0), 0.0, 1.0))
            put("longFrameCountOver100ms", obj.optInt("longFrameCountOver100ms", 0).coerceIn(0, 1_000_000))
            put("longFrameCountOver250ms", obj.optInt("longFrameCountOver250ms", 0).coerceIn(0, 1_000_000))
            put("maxFrameMs", clampDouble(obj.optDouble("maxFrameMs", 0.0), 0.0, 60_000.0))
            if (obj.has("worstLongFrameRouteSMeters") && !obj.isNull("worstLongFrameRouteSMeters")) {
                put("worstLongFrameRouteSMeters", clampDouble(obj.optDouble("worstLongFrameRouteSMeters", 0.0), 0.0, 1_000_000.0))
            }
            if (obj.has("worstLongFrameMs") && !obj.isNull("worstLongFrameMs")) {
                put("worstLongFrameMs", clampDouble(obj.optDouble("worstLongFrameMs", 0.0), 0.0, 60_000.0))
            }
            put("topLongFrames", safeTopFrames)
            put("targetBufferWidth", obj.optInt("targetBufferWidth", 0).coerceIn(0, 16_384))
            put("targetBufferHeight", obj.optInt("targetBufferHeight", 0).coerceIn(0, 16_384))
            put("actualBufferWidth", obj.optInt("actualBufferWidth", 0).coerceIn(0, 16_384))
            put("actualBufferHeight", obj.optInt("actualBufferHeight", 0).coerceIn(0, 16_384))
            put("effectiveFpsCap", obj.optInt("effectiveFpsCap", 60).coerceIn(15, 240))
            put("dynamicScaleActive", obj.optBoolean("dynamicScaleActive", false))
            put("restrictionReasons", safeReasons)
        }
    }
}

// MARK: - In-Ride Settings Drawer & DualRingGauge Coexistence Layout (Diana v1.1.1 §1.5.2)

enum class InRideSettingsDrawerPlacement {
    RIGHT_ABOVE_GAUGE,
    LEFT_OF_GAUGE,
    NARROW_RIGHT_ABOVE_GAUGE,
    NARROW_OVERLAY_TOP_RIGHT
}

data class InRideSettingsDrawerLayout(
    val placement: InRideSettingsDrawerPlacement,
    val widthDp: Double,
    val topOffsetDp: Double,
    val trailingOffsetDp: Double,
    val maxHeightDp: Double,
    val availableAboveGaugeDp: Double,
    val hidesGauge: Boolean = false,
    val overlaysGauge: Boolean = false,
    val hidesSquadCard: Boolean = true
)

data class CockpitViewportModeDecision(
    val effectiveMinimalMode: Boolean,
    val use2dHudFallback: Boolean,
    val isLoadingCoverActive: Boolean,
)

data class LoadingCoverExitPresentation(
    val buttonLabelZh: String,
    val requiresConfirmation: Boolean,
    val dialogTitleZh: String,
    val dialogBodyZh: String,
    val confirmLabelZh: String,
)

/**
 * Distinguishes pre-start prep navigation from an active ride session on the 15s 3D loading
 * escape bar (Codex R2 P1-1): once a ride activity is active, the exit action MUST clearly
 * disclose ending the ride (and leaving any active squad room) and require explicit confirmation
 * before invoking graceful trainer release and ride settlement.
 */
object LoadingCoverExitPolicy {
    fun resolve(
        isActivityActive: Boolean,
        isInSquadRoom: Boolean,
    ): LoadingCoverExitPresentation {
        if (!isActivityActive) {
            return LoadingCoverExitPresentation(
                buttonLabelZh = "返回准备页",
                requiresConfirmation = false,
                dialogTitleZh = "",
                dialogBodyZh = "",
                confirmLabelZh = "返回准备页",
            )
        }
        return if (isInSquadRoom) {
            LoadingCoverExitPresentation(
                buttonLabelZh = "结束骑行",
                requiresConfirmation = true,
                dialogTitleZh = "结束当前骑行并退出小队房？",
                dialogBodyZh = "3D 场景仍在加载中。确认后将安全释放骑行台阻力、退出当前小队房间并结束本次骑行记录；如需继续骑行，建议选择「切换极简视图」。",
                confirmLabelZh = "确认结束并退房",
            )
        } else {
            LoadingCoverExitPresentation(
                buttonLabelZh = "结束骑行",
                requiresConfirmation = true,
                dialogTitleZh = "结束当前骑行？",
                dialogBodyZh = "3D 场景仍在加载中。确认后将安全释放骑行台阻力并结束本次骑行记录；如需继续骑行，建议选择「切换极简视图」。",
                confirmLabelZh = "确认安全结束",
            )
        }
    }
}

/**
 * Unified Android 3D loading-cover & 15s minimal-view escape state policy (Codex P1-1 & R2 P2).
 * Ensures tapping "切换极简视图" immediately exits the loading cover into an operable 2D cockpit,
 * a late `viewport3dReady = true` after escaping never flips back to 3D or re-shows cover, and an
 * explicit manual tap on "3D 座舱" clears `hudMinimalMode` while still honoring split-screen policy.
 */
object CockpitLoadingEscapePolicy {
    fun resolve(
        splitScreenForcedMinimal: Boolean,
        hudMinimalMode: Boolean,
        requested2dFallback: Boolean,
        downgradedByThermalOrCrash: Boolean,
        viewport3dReady: Boolean,
        settingsOpen: Boolean,
    ): CockpitViewportModeDecision {
        val effectiveMinimal = splitScreenForcedMinimal || hudMinimalMode
        val use2d = downgradedByThermalOrCrash || requested2dFallback
        val coverActive = !use2d && !viewport3dReady && !settingsOpen && !effectiveMinimal
        return CockpitViewportModeDecision(
            effectiveMinimalMode = effectiveMinimal,
            use2dHudFallback = use2d,
            isLoadingCoverActive = coverActive,
        )
    }
}

object InRideSettingsDrawerLayoutMath {
    const val COURSE_TIER1_MIN_ABOVE_GAUGE_DP = 380.0
    const val WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP = 960.0
    const val COMPACT_SIDE_BY_SIDE_MAX_WIDTH_DP = 1023.0
    const val COMPACT_DRAWER_WIDTH_DP = 276.0
    const val DEFAULT_DRAWER_WIDTH_DP = 292.0
    const val GAUGE_TO_DRAWER_GAP_DP = 12.0
    const val VERTICAL_GAP_DP = 8.0

    /**
     * Single source of truth for the active TopEnd HUD width (dp) so the in-ride settings drawer
     * always reserves the exact actual HUD width with >= 12dp horizontal separation (Codex P1-2).
     */
    fun resolveTopRightHudMaxWidthDp(
        compositionModeName: String?,
        hasActiveHudPack: Boolean,
        fallbackGaugeWidthDp: Double,
    ): Double {
        if (!hasActiveHudPack) return fallbackGaugeWidthDp
        return when (compositionModeName) {
            "WATCHMAKER_DUAL_RING", "CHRONO_DUAL_RING" -> 252.0
            "DIGITS_STEALTH", "DIGITS_PROBLOCK" -> 292.0
            "ACTION_WING" -> 236.0
            "ACTION_AERO" -> 232.0
            else -> 320.0
        }
    }

    fun resolve(
        viewportWidthDp: Double,
        viewportHeightDp: Double,
        topToolbarBottomDp: Double,
        topToolbarHeightDp: Double,
        middleBandHeightDp: Double,
        gaugeWidthDp: Double,
        gaugeTotalHeightDp: Double,
        sideInsetDp: Double,
        isSegmentMode: Boolean,
        isMinimalMode: Boolean,
        bottomDockReservedHeightDp: Double = 160.0,
        unifiedTopRightHud: Boolean = false,
    ): InRideSettingsDrawerLayout {
        val vw = max(320.0, viewportWidthDp)
        val vh = max(320.0, viewportHeightDp)
        val drawerWidth = if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP && vw <= COMPACT_SIDE_BY_SIDE_MAX_WIDTH_DP) {
            COMPACT_DRAWER_WIDTH_DP
        } else {
            DEFAULT_DRAWER_WIDTH_DP
        }
        val topOffset = topToolbarBottomDp + VERTICAL_GAP_DP
        val availableAboveGauge = max(
            0.0,
            middleBandHeightDp - topToolbarHeightDp - VERTICAL_GAP_DP - gaugeTotalHeightDp - VERTICAL_GAP_DP
        )

        // Unified top-right HUD (segment, minimal, or Build 904 course HUD pack): drawer MUST sit
        // strictly LEFT_OF_GAUGE with >= GAUGE_TO_DRAWER_GAP_DP clearance (never RIGHT_ABOVE_GAUGE).
        if (isSegmentMode || isMinimalMode || unifiedTopRightHud) {
            val maxHeight = max(180.0, vh - topOffset - bottomDockReservedHeightDp - VERTICAL_GAP_DP)
            val leftSpaceAvailable = vw - sideInsetDp * 2.0 - gaugeWidthDp - GAUGE_TO_DRAWER_GAP_DP
            return if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP || leftSpaceAvailable >= 240.0) {
                val fittedWidth = if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP) {
                    min(drawerWidth, max(240.0, floor(leftSpaceAvailable)))
                } else {
                    min(COMPACT_DRAWER_WIDTH_DP, floor(leftSpaceAvailable))
                }
                InRideSettingsDrawerLayout(
                    placement = InRideSettingsDrawerPlacement.LEFT_OF_GAUGE,
                    widthDp = fittedWidth,
                    topOffsetDp = topOffset,
                    trailingOffsetDp = sideInsetDp + gaugeWidthDp + GAUGE_TO_DRAWER_GAP_DP,
                    maxHeightDp = maxHeight,
                    availableAboveGaugeDp = availableAboveGauge,
                    hidesGauge = false,
                    overlaysGauge = false,
                    hidesSquadCard = true
                )
            } else {
                InRideSettingsDrawerLayout(
                    placement = InRideSettingsDrawerPlacement.NARROW_OVERLAY_TOP_RIGHT,
                    widthDp = min(drawerWidth, max(240.0, vw - sideInsetDp * 2.0)),
                    topOffsetDp = topOffset,
                    trailingOffsetDp = sideInsetDp,
                    maxHeightDp = maxHeight,
                    availableAboveGaugeDp = availableAboveGauge,
                    hidesGauge = false,
                    overlaysGauge = true,
                    hidesSquadCard = true
                )
            }
        }

        if (availableAboveGauge >= COURSE_TIER1_MIN_ABOVE_GAUGE_DP) {
            return InRideSettingsDrawerLayout(
                placement = InRideSettingsDrawerPlacement.RIGHT_ABOVE_GAUGE,
                widthDp = drawerWidth,
                topOffsetDp = topOffset,
                trailingOffsetDp = sideInsetDp,
                maxHeightDp = availableAboveGauge,
                availableAboveGaugeDp = availableAboveGauge,
                hidesGauge = false,
                overlaysGauge = false,
                hidesSquadCard = true
            )
        }

        val leftSpaceAvailable = vw - sideInsetDp * 2.0 - gaugeWidthDp - GAUGE_TO_DRAWER_GAP_DP
        val sideMaxHeight = max(0.0, middleBandHeightDp - topToolbarHeightDp - VERTICAL_GAP_DP * 2.0)
        if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP || (availableAboveGauge < 180.0 && leftSpaceAvailable >= 240.0)) {
            val fittedWidth = if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH_DP) {
                drawerWidth
            } else {
                min(COMPACT_DRAWER_WIDTH_DP, floor(leftSpaceAvailable))
            }
            return InRideSettingsDrawerLayout(
                placement = InRideSettingsDrawerPlacement.LEFT_OF_GAUGE,
                widthDp = fittedWidth,
                topOffsetDp = topOffset,
                trailingOffsetDp = sideInsetDp + gaugeWidthDp + GAUGE_TO_DRAWER_GAP_DP,
                maxHeightDp = sideMaxHeight,
                availableAboveGaugeDp = availableAboveGauge,
                hidesGauge = false,
                overlaysGauge = false,
                hidesSquadCard = true
            )
        }

        // P1-08: Never impose a minHeight that exceeds availableAboveGauge (0 overlap with DualRingGauge).
        return InRideSettingsDrawerLayout(
            placement = InRideSettingsDrawerPlacement.NARROW_RIGHT_ABOVE_GAUGE,
            widthDp = min(drawerWidth, max(240.0, vw - sideInsetDp * 2.0)),
            topOffsetDp = topOffset,
            trailingOffsetDp = sideInsetDp,
            maxHeightDp = max(0.0, availableAboveGauge),
            availableAboveGaugeDp = availableAboveGauge,
            hidesGauge = false,
            overlaysGauge = false,
            hidesSquadCard = true
        )
    }
}
