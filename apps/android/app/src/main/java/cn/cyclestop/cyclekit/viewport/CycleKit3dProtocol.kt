package cn.cyclestop.cyclekit.viewport

import cn.cyclestop.cyclekit.Distribution

import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.ui.theme.EngineCapabilities
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.ResolvedAndroidGraphicsPlan
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale

data class CycleKit3dWorldPreset(
    val worldId: String,
    val label: String,
    val category: String
)

enum class CycleKit3dQualityTier(
    val tierNumber: Int,
    val label: String,
    val fpsCap: Int,
    val dprCap: Double,
    val shadowMapCap: Int
) {
    TIER_0_2D_HUD(0, "Tier 0 · 2D 码表", 60, 1.0, 0),
    TIER_1_LIGHT(1, "Tier 1 · 轻量 3D (30fps)", 30, 1.0, 0),
    TIER_2_STANDARD(2, "Tier 2 · 标准 3D (60fps)", 60, 1.25, 1024),
    TIER_3_HIGH(3, "Tier 3 · 高画质 3D (60fps)", 60, 1.42, 1536)
}

data class CycleKit3dPoseFrame(
    val seq: Long,
    val speedMps: Double,
    val powerW: Int,
    val cadenceRpm: Int,
    val gradePct: Double,
    val distanceM: Double,
    val elapsedS: Double,
    val tsMs: Long,
    val routeSMeters: Double? = null,
    val segmentId: String? = null,
    val turnaroundProgress: Double? = null
) {
    fun toJsonString(): String = JSONObject().apply {
        put("type", "pose")
        put("seq", seq)
        put("speedMps", speedMps)
        put("powerW", powerW)
        put("cadenceRpm", cadenceRpm)
        put("gradePct", gradePct)
        put("distanceM", distanceM)
        if (routeSMeters != null && routeSMeters.isFinite() &&
            (routeSMeters > 0.0 || (routeSMeters == 0.0 && !segmentId.isNullOrBlank()))
        ) {
            put("routeSMeters", routeSMeters)
        }
        if (!segmentId.isNullOrBlank()) {
            put("segmentId", segmentId)
            if (turnaroundProgress != null && turnaroundProgress.isFinite()) {
                put("turnaroundProgress", turnaroundProgress.coerceIn(0.0, 1.0))
            }
        }
        put("elapsedS", elapsedS)
        put("tsMs", tsMs)
    }.toString()
}

data class CycleKit3dConfigMessage(
    val worldId: String,
    val tier: CycleKit3dQualityTier,
    val cameraMode: String? = null,
    val riderAppearance: RiderAppearanceState? = null,
    val graphics: GraphicsPreferences? = null,
    val resolvedPlan: ResolvedAndroidGraphicsPlan? = null,
    val appVersion: String? = null,
    val buildNumber: String? = null,
    val coastalSummer: String? = null,
    val hillSpring: String? = null,
    val lakeSeason: String? = null,
    val activeRiderPack: RiderPackRuntimeBinding? = null
) {
    fun toJsonString(): String = JSONObject().apply {
        put("type", "config")
        put("worldId", worldId)
        val effectiveTier = resolvedPlan?.qualityTier ?: tier.tierNumber.coerceAtLeast(1)
        val effectiveFpsCap = resolvedPlan?.effectiveFpsCap ?: tier.fpsCap
        val effectiveDprCap = resolvedPlan?.dprCap ?: tier.dprCap
        val effectiveShadowMapCap = resolvedPlan?.shadowMapCap ?: tier.shadowMapCap
        put("qualityTier", effectiveTier)
        put("fpsCap", effectiveFpsCap)
        put("dprCap", effectiveDprCap)
        put("shadowMapCap", effectiveShadowMapCap)
        if (resolvedPlan != null) {
            put("maxPixels", resolvedPlan.maxPixels)
            put("deviceMaxPixels", resolvedPlan.maxPixels)
            put("sceneDetail", resolvedPlan.effectiveSceneDetail.wireValue)
            put("shadows", resolvedPlan.effectiveEffects.shadows)
            put("windParticles", resolvedPlan.effectiveEffects.windParticles)
            put("waterReflections", resolvedPlan.effectiveEffects.waterReflections)
            put("msaa", resolvedPlan.effectiveEffects.msaa)
            put("dynamicResolution", resolvedPlan.dynamicResolution)
            put("renderEngine", resolvedPlan.requestedEngine.normalized)
            put("restrictionReasons", JSONArray(resolvedPlan.restrictionReasons))
            put("targetBufferWidth", resolvedPlan.targetBufferWidth)
            put("targetBufferHeight", resolvedPlan.targetBufferHeight)
        }
        if (graphics != null) {
            // P1-11: Use canonical `preset` key matching mobile-3d/protocol.ts 1:1.
            put("preset", graphics.preset.storageValue)
            put("basePreset", (resolvedPlan?.basePreset ?: graphics.basePreset).storageValue)
            put("resolutionPreset", graphics.resolutionPreset.storageValue)
            put("showFps", graphics.showFps)
        }
        if (coastalSummer == "sunny" || coastalSummer == "shower") {
            put(Distribution.SUMMER, coastalSummer)
        }
        if (hillSpring == "clear" || hillSpring == "after") {
            put(Distribution.SPRING, hillSpring)
        }
        if (lakeSeason == "spring" || lakeSeason == "winter") {
            put(Distribution.SEASON, lakeSeason)
        }
        if (!appVersion.isNullOrBlank()) put("appVersion", appVersion)
        if (!buildNumber.isNullOrBlank()) put("buildNumber", buildNumber)
        put("platform", "android")
        if (!cameraMode.isNullOrBlank()) {
            put("cameraMode", CycleKit3dProtocol.normalizeCameraMode(cameraMode))
        }
        if (riderAppearance != null) {
            put("riderAppearance", riderAppearance.toJson())
        }
        if (activeRiderPack != null && activeRiderPack.isViewportAssemblySupported) {
            put("riderPack", activeRiderPack.toJson())
        }
    }.toString()
}

data class CycleKit3dStats(
    val fps: Double = 0.0,
    val frameTimeMs: Double = 0.0,
    val drawCalls: Int = 0,
    val triangles: Int = 0,
    val worldId: String = CycleKit3dProtocol.DEFAULT_WORLD_ID,
    val tier: Int = 3,
    val rebuildCount: Int = 0,
    val glslErrors: Int = 0,
    val rendererName: String = "",
    val lastGlslError: String = "",
    val requestedEngine: String = "auto",
    val effectiveEngine: String? = null,
    val engineFallbackTriggered: Boolean = false,
    val engineCapabilities: EngineCapabilities = EngineCapabilities.FULL,
    val targetBufferWidth: Int? = null,
    val targetBufferHeight: Int? = null,
    val actualBufferWidth: Int? = null,
    val actualBufferHeight: Int? = null,
    val effectiveFpsCap: Int? = null,
    val p95FrameMs: Int? = null,
    val longFrameCountOver100ms: Int = 0,
    val dynamicScaleActive: Boolean = false,
    val restrictionReasons: List<String> = emptyList()
)

typealias CycleKit3dViewportStats = CycleKit3dStats
typealias ThermalGuardState = ThermalAndDisplaySnapshot

sealed class CycleKit3dInboundMessage {
    data class Ready(
        val worldId: String,
        val tier: Int,
        val renderer: String,
        val availableWorlds: List<String>,
        val supportsGatesV1: Boolean = false,
        val requestedEngine: String = "auto",
        val effectiveEngine: String? = null,
        val engineFallbackTriggered: Boolean = false,
        val engineCapabilities: EngineCapabilities = EngineCapabilities.FULL,
        val targetBufferWidth: Int? = null,
        val targetBufferHeight: Int? = null,
        val actualBufferWidth: Int? = null,
        val actualBufferHeight: Int? = null,
        val effectiveFpsCap: Int? = null,
        val restrictionReasons: List<String> = emptyList(),
        val startupMs: Long? = null,
        val stageTimingsMs: Map<String, Long> = emptyMap()
    ) : CycleKit3dInboundMessage()

    data class BootReady(val supportsGatesV1: Boolean = false) : CycleKit3dInboundMessage()

    data class LoadingStatus(val status: CycleKit3dLoadingStatus) : CycleKit3dInboundMessage()

    data class Rebuilding(val generation: Int, val reason: String) : CycleKit3dInboundMessage()

    data class Stats(val stats: CycleKit3dStats) : CycleKit3dInboundMessage()

    data class RenderSummary(val summaryJson: JSONObject) : CycleKit3dInboundMessage()

    data class ContextLost(val rebuildAttempt: Int) : CycleKit3dInboundMessage()

    data class ContextRebuilt(val rebuildCount: Int, val elapsedMs: Long) : CycleKit3dInboundMessage()

    data class Error(
        val code: String,
        val message: String,
        val worldId: String? = null,
        val tier: Int? = null
    ) : CycleKit3dInboundMessage() {
        fun isCurrent(world: String, quality: CycleKit3dQualityTier): Boolean =
            (worldId == null || worldId == world) && (tier == null || quality.tierNumber == tier)

        fun recovery(world: String, quality: CycleKit3dQualityTier): CycleKit3dQualityTier? {
            if (!isCurrent(world, quality)) return null
            return when (code) {
                "SCENE_FAILURE", "VIEWPORT_MOUNT_ERROR" ->
                    if (quality.tierNumber > 1) CycleKit3dQualityTier.TIER_1_LIGHT else CycleKit3dQualityTier.TIER_0_2D_HUD
                "CONTEXT_LOST_LIMIT", "WEB_MESSAGE_UNSUPPORTED" -> CycleKit3dQualityTier.TIER_0_2D_HUD
                else -> null
            }
        }
    }
}

object CycleKit3dProtocol {
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val ASSET_BASE_URL = "https://$ASSET_HOST/assets/cyclekit-3d/"
    const val ENTRY_URL = "${ASSET_BASE_URL}index.html"
    const val PORT_INIT_MESSAGE = "cyclekit-3d-port-init"
    const val DEFAULT_WORLD_ID = cn.cyclestop.cyclekit.Distribution.FEATURED_WORLD
    val CANONICAL_WORLDS = WorldPresets.CANONICAL_WORLDS

    private val VALID_CAMERA_MODES = setOf("chase", "cockpit", "scenic", "auto")
    private val GLSL_DIAGNOSTIC_REGEX = Regex(
        """WebGLProgram|SHADER_ERROR|ERROR:\s*0:|Shader Error|AdrenoVK""",
        RegexOption.IGNORE_CASE
    )
    private val GLSL_COMPILER_LINE_REGEX = Regex(
        """ERROR:\s*0:|SHADER_ERROR|AdrenoVK""",
        RegexOption.IGNORE_CASE
    )

    fun normalizeCameraMode(cameraMode: String?): String {
        val candidate = cameraMode?.trim()?.lowercase() ?: return "chase"
        return if (candidate in VALID_CAMERA_MODES) candidate else "chase"
    }

    /**
     * Builds the initial WebView entry URL with `?world=&tier=&camera=` so the 3D engine
     * boots directly into the target world, quality tier, and camera mode on frame 0
     * with zero double cold-load / canvas rebuild.
     */
    fun buildEntryUrl(
        worldId: String,
        tier: CycleKit3dQualityTier,
        cameraMode: String = "chase",
        distanceScenery: Boolean = false,
        riderAppearance: RiderAppearanceState? = null,
        graphics: GraphicsPreferences? = null,
        resolvedPlan: ResolvedAndroidGraphicsPlan? = null,
        appVersion: String? = null,
        buildNumber: String? = null,
        coastalSummer: String? = null,
        hillSpring: String? = null,
        lakeSeason: String? = null
    ): String {
        val safeWorld = worldId.trim().ifEmpty { DEFAULT_WORLD_ID }
        val encodedWorld = URLEncoder.encode(safeWorld, StandardCharsets.UTF_8.name())
        val safeTier = (resolvedPlan?.qualityTier ?: tier.tierNumber).coerceIn(1, 3)
        val safeCamera = normalizeCameraMode(cameraMode)
        val sb = StringBuilder("$ENTRY_URL?world=$encodedWorld&tier=$safeTier&camera=$safeCamera")
        if (distanceScenery) sb.append("&projection=distance")
        if (riderAppearance != null) {
            sb.append("&raBody=").append(URLEncoder.encode(riderAppearance.bodyProfileId, StandardCharsets.UTF_8.name()))
            sb.append("&raKit=").append(URLEncoder.encode(riderAppearance.kitId, StandardCharsets.UTF_8.name()))
            sb.append("&raHelmet=").append(URLEncoder.encode(riderAppearance.helmetId, StandardCharsets.UTF_8.name()))
            sb.append("&raShoe=").append(URLEncoder.encode(riderAppearance.shoeId, StandardCharsets.UTF_8.name()))
            sb.append("&raLens=").append(URLEncoder.encode(riderAppearance.lensId, StandardCharsets.UTF_8.name()))
            sb.append("&raSock=").append(URLEncoder.encode(riderAppearance.sockTone, StandardCharsets.UTF_8.name()))
            sb.append("&raBike=").append(URLEncoder.encode(riderAppearance.bikeModelId, StandardCharsets.UTF_8.name()))
        }
        if (coastalSummer == "sunny" || coastalSummer == "shower") {
            sb.append("&${Distribution.SUMMER}=").append(coastalSummer)
        }
        if (hillSpring == "clear" || hillSpring == "after") {
            sb.append("&${Distribution.SPRING}=").append(hillSpring)
        }
        if (lakeSeason == "spring" || lakeSeason == "winter") {
            sb.append("&${Distribution.SEASON}=").append(lakeSeason)
        }
        if (resolvedPlan != null || graphics != null) {
            sb.append("&platform=android")
        }
        if (resolvedPlan != null) {
            sb.append("&engine=").append(URLEncoder.encode(resolvedPlan.requestedEngine.normalized, StandardCharsets.UTF_8.name()))
            sb.append("&sceneDetail=").append(resolvedPlan.effectiveSceneDetail.wireValue)
            sb.append("&fpsCap=").append(resolvedPlan.effectiveFpsCap)
            sb.append("&maxPixels=").append(resolvedPlan.maxPixels)
            sb.append("&deviceMaxPixels=").append(resolvedPlan.maxPixels)
            sb.append("&dprCap=").append(String.format(Locale.US, "%.2f", resolvedPlan.dprCap))
            sb.append("&shadowMapCap=").append(resolvedPlan.shadowMapCap)
            sb.append("&shadows=").append(if (resolvedPlan.effectiveEffects.shadows) "1" else "0")
            sb.append("&wind=").append(if (resolvedPlan.effectiveEffects.windParticles) "1" else "0")
            sb.append("&waterRefl=").append(if (resolvedPlan.effectiveEffects.waterReflections) "1" else "0")
            sb.append("&msaa=").append(if (resolvedPlan.effectiveEffects.msaa) "1" else "0")
            sb.append("&dynRes=").append(if (resolvedPlan.dynamicResolution) "1" else "0")
        }
        if (graphics != null) {
            sb.append("&preset=").append(graphics.preset.storageValue)
            sb.append("&basePreset=").append((resolvedPlan?.basePreset ?: graphics.basePreset).storageValue)
            sb.append("&resPreset=").append(graphics.resolutionPreset.storageValue)
        }
        if (!appVersion.isNullOrBlank()) {
            sb.append("&appVersion=").append(URLEncoder.encode(appVersion, StandardCharsets.UTF_8.name()))
        }
        if (!buildNumber.isNullOrBlank()) {
            sb.append("&buildNumber=").append(URLEncoder.encode(buildNumber, StandardCharsets.UTF_8.name()))
        }
        return sb.toString()
    }

    fun buildFlushRenderSummaryJson(): String = JSONObject().apply {
        put("type", "control")
        put("action", "flushRenderSummary")
    }.toString()

    fun buildControlMessage(action: String): String = JSONObject().apply {
        put("type", "control")
        put("action", action)
    }.toString()

    fun buildSetCameraMessage(cameraMode: String): String = JSONObject().apply {
        put("type", "control")
        put("action", "setCamera")
        put("cameraMode", normalizeCameraMode(cameraMode))
    }.toString()

    fun buildSquadPeersMessageJson(
        selfSlot: Int?,
        active: Boolean,
        peers: List<SquadPeer3d>,
        localSegmentId: String? = null
    ): String = JSONObject().apply {
        put("type", "squad_peers")
        put("selfSlot", selfSlot ?: JSONObject.NULL)
        put("active", active)
        put("localSegmentId", localSegmentId?.takeIf { it.isNotBlank() } ?: JSONObject.NULL)
        val arr = JSONArray()
        for (peer in peers.take(5)) {
            arr.put(
                JSONObject().apply {
                    put("peerId", peer.peerId)
                    put("userId", peer.userId)
                    put("displayName", peer.displayName)
                    put("slot", peer.slot)
                    put("online", peer.online)
                    put("stale", peer.stale)
                    put("ready", peer.ready)
                    put("trainerReady", peer.trainerReady)
                    put("rideKind", peer.rideKind.wireValue)
                    put("activeSegmentId", peer.activeSegmentId)
                    put("sMeters", peer.sMeters)
                    put("speedMps", peer.speedMps)
                    put("powerWatts", peer.powerWatts)
                    put("wkg", peer.wkg)
                    put("cadenceRpm", peer.cadenceRpm)
                    put("isCoasting", peer.isCoasting)
                    put("phase", peer.phase.wireValue)
                    put("activityState", peer.activityState.wireValue)
                    put("segmentElapsedSec", peer.segmentElapsedSec)
                    put("completed", peer.completed)
                    put("finalSegmentSec", peer.finalSegmentSec ?: JSONObject.NULL)
                    put("cleanEffort", peer.cleanEffort)
                    put("seq", peer.seq)
                    put("lastStateAtMs", peer.lastStateAtMs)
                    put("isSelf", peer.isSelf)
                    put("isLocalPacer", peer.isLocalPacer)
                    put("color", peer.color)
                    if (peer.targetWkg != null) {
                        put("targetWkg", peer.targetWkg)
                    }
                }
            )
        }
        put("peers", arr)
    }.toString()

    /**
     * Extracts the first actionable GLSL / WebGLProgram diagnostic line from a WebView console
     * message or error payload so on-device Adreno/ANGLE issues are visible in 1 second.
     */
    fun extractGlslDiagnosticLine(rawMessage: String?): String? {
        if (rawMessage.isNullOrBlank()) return null
        if (!GLSL_DIAGNOSTIC_REGEX.containsMatchIn(rawMessage)) return null
        val lines = rawMessage
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .split('\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        if (lines.isEmpty()) return null
        val materialLine = lines.firstOrNull {
            it.startsWith("Material Name:", ignoreCase = true) ||
                it.startsWith("Material Type:", ignoreCase = true)
        }
        val primary = lines.firstOrNull { GLSL_COMPILER_LINE_REGEX.containsMatchIn(it) } ?: lines.first()
        val combined = if (materialLine != null && materialLine != primary) {
            "$primary ($materialLine)"
        } else {
            primary
        }
        return combined.take(240)
    }

    private fun parseReasonArray(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "").trim()
                if (item.isNotEmpty()) add(item)
            }
        }
    }

    fun parseInboundMessage(rawJson: String): CycleKit3dInboundMessage? {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        return when (obj.optString("type")) {
            "boot_ready" -> CycleKit3dInboundMessage.BootReady(
                supportsGatesV1 = obj.optBoolean("gatesV1", false)
            )

            "loading_status" -> {
                val stage = CycleKit3dLoadingStageId.fromWireValue(obj.optString("stage", ""))
                    ?: return null
                val stageProgress = obj.optDouble("stageProgress", 0.0).let {
                    if (it.isFinite()) it.coerceIn(0.0, 1.0) else 0.0
                }
                val fallbackOverall = stage.rangeStart + (stage.rangeEnd - stage.rangeStart) * stageProgress
                val overall = if (obj.has("overallProgress")) {
                    obj.optDouble("overallProgress", fallbackOverall).let {
                        if (it.isFinite()) it.coerceIn(0.0, 1.0) else fallbackOverall
                    }
                } else {
                    fallbackOverall
                }
                CycleKit3dInboundMessage.LoadingStatus(
                    CycleKit3dLoadingStatus(
                        generation = obj.optInt("generation", 1).coerceAtLeast(1),
                        stage = stage,
                        stageProgress = stageProgress,
                        overallProgress = overall,
                        labelZh = obj.optString("labelZh", "").trim().ifEmpty { stage.defaultLabelZh },
                        elapsedMs = obj.optLong("elapsedMs", 0L).coerceAtLeast(0L),
                    )
                )
            }

            "rebuilding" -> CycleKit3dInboundMessage.Rebuilding(
                generation = obj.optInt("generation", 1).coerceAtLeast(1),
                reason = obj.optString("reason", "rebuilding"),
            )

            "ready" -> {
                val arr = obj.optJSONArray("availableWorlds")
                val worlds = buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val id = arr.optString(i)
                            if (id.isNotBlank()) add(id)
                        }
                    }
                }
                val timingsObj = obj.optJSONObject("stageTimingsMs")
                val stageTimings = buildMap {
                    if (timingsObj != null) {
                        val keys = timingsObj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            val v = timingsObj.optLong(k, -1L)
                            if (v >= 0L) put(k, v)
                        }
                    }
                }
                CycleKit3dInboundMessage.Ready(
                    worldId = obj.optString("worldId", DEFAULT_WORLD_ID),
                    tier = obj.optInt("tier", 3),
                    renderer = obj.optString("renderer", "unknown"),
                    availableWorlds = worlds,
                    supportsGatesV1 = obj.optBoolean("gatesV1", false),
                    requestedEngine = obj.optString("requestedEngine", "auto"),
                    effectiveEngine = obj.optString("effectiveEngine", "").ifBlank { null },
                    engineFallbackTriggered = obj.optBoolean("engineFallbackTriggered", false),
                    engineCapabilities = EngineCapabilities.fromJson(obj.optJSONObject("engineCapabilities")),
                    targetBufferWidth = if (obj.has("targetBufferWidth")) obj.optInt("targetBufferWidth").takeIf { it > 0 } else null,
                    targetBufferHeight = if (obj.has("targetBufferHeight")) obj.optInt("targetBufferHeight").takeIf { it > 0 } else null,
                    actualBufferWidth = if (obj.has("actualBufferWidth")) obj.optInt("actualBufferWidth").takeIf { it > 0 } else null,
                    actualBufferHeight = if (obj.has("actualBufferHeight")) obj.optInt("actualBufferHeight").takeIf { it > 0 } else null,
                    effectiveFpsCap = if (obj.has("effectiveFpsCap")) obj.optInt("effectiveFpsCap").takeIf { it > 0 } else null,
                    restrictionReasons = parseReasonArray(obj.optJSONArray("restrictionReasons")),
                    startupMs = if (obj.has("startupMs")) obj.optLong("startupMs", -1L).takeIf { it >= 0L } else null,
                    stageTimingsMs = stageTimings
                )
            }

            "stats" -> CycleKit3dInboundMessage.Stats(
                CycleKit3dStats(
                    fps = obj.optDouble("fps", 0.0),
                    frameTimeMs = obj.optDouble("frameTimeMs", 0.0),
                    drawCalls = obj.optInt("drawCalls", 0),
                    triangles = obj.optInt("triangles", 0),
                    worldId = obj.optString("worldId", DEFAULT_WORLD_ID),
                    tier = obj.optInt("tier", 3),
                    rebuildCount = obj.optInt("rebuildCount", 0),
                    glslErrors = obj.optInt("glslErrors", 0),
                    lastGlslError = obj.optString("lastGlslError", ""),
                    requestedEngine = obj.optString("requestedEngine", "auto"),
                    effectiveEngine = obj.optString("effectiveEngine", "").ifBlank { null },
                    engineFallbackTriggered = obj.optBoolean("engineFallbackTriggered", false),
                    engineCapabilities = EngineCapabilities.fromJson(obj.optJSONObject("engineCapabilities")),
                    targetBufferWidth = if (obj.has("targetBufferWidth")) obj.optInt("targetBufferWidth").takeIf { it > 0 } else null,
                    targetBufferHeight = if (obj.has("targetBufferHeight")) obj.optInt("targetBufferHeight").takeIf { it > 0 } else null,
                    actualBufferWidth = if (obj.has("actualBufferWidth")) obj.optInt("actualBufferWidth").takeIf { it > 0 } else null,
                    actualBufferHeight = if (obj.has("actualBufferHeight")) obj.optInt("actualBufferHeight").takeIf { it > 0 } else null,
                    effectiveFpsCap = if (obj.has("effectiveFpsCap")) obj.optInt("effectiveFpsCap").takeIf { it > 0 } else null,
                    p95FrameMs = if (obj.has("p95FrameMs")) obj.optInt("p95FrameMs").takeIf { it >= 0 } else null,
                    longFrameCountOver100ms = obj.optInt("longFrameCountOver100ms", 0).coerceAtLeast(0),
                    dynamicScaleActive = obj.optBoolean("dynamicScaleActive", false),
                    restrictionReasons = parseReasonArray(obj.optJSONArray("restrictionReasons"))
                )
            )

            "render_summary" -> {
                val rawSummary = obj.optJSONObject("summary") ?: obj
                val sanitized = cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver.sanitizeRenderSummaryObject(rawSummary)
                CycleKit3dInboundMessage.RenderSummary(sanitized)
            }

            "context_lost" -> CycleKit3dInboundMessage.ContextLost(
                rebuildAttempt = obj.optInt("rebuildAttempt", 1)
            )

            "context_rebuilt" -> CycleKit3dInboundMessage.ContextRebuilt(
                rebuildCount = obj.optInt("rebuildCount", 1),
                elapsedMs = obj.optLong("elapsedMs", 0L)
            )

            "error" -> CycleKit3dInboundMessage.Error(
                code = obj.optString("code", "UNKNOWN_3D_ERROR"),
                message = obj.optString("message", ""),
                worldId = obj.optString("worldId").takeIf { it.isNotBlank() },
                tier = obj.optInt("tier").takeIf { it in 1..3 }
            )

            else -> null
        }
    }
}

data class CycleKit3dGatePlanMessage(
    val sessionEpoch: String,
    val seq: Int,
    val routeId: String,
    val routeRevision: String,
    val leg: Int = 0,
    val effort: Int = 1,
    val startM: Double,
    val endM: Double,
    val sectorEndsM: List<Double>
) {
    fun toJsonString(): String = JSONObject().apply {
        put("v", 1)
        put("type", "gatePlan")
        put("sessionEpoch", sessionEpoch)
        put("seq", seq.coerceAtLeast(0))
        put("routeId", routeId)
        put("routeRevision", routeRevision)
        put("leg", leg.coerceAtLeast(0))
        put("effort", effort.coerceAtLeast(1))
        put("startM", startM.coerceAtLeast(0.0))
        put("endM", endM.coerceAtLeast(startM + 1.0))
        val arr = JSONArray()
        var prev = startM.coerceAtLeast(0.0)
        for (s in sectorEndsM) {
            if (s.isFinite() && s > prev + 0.5 && s <= endM + 0.5) {
                arr.put(s)
                prev = s
            }
        }
        put("sectorEndsM", arr)
    }.toString()
}

data class CycleKit3dGateStepMessage(
    val sessionEpoch: String,
    val seq: Int,
    val poseSeq: Long,
    val ageMs: Int = 0,
    val workoutRevision: String,
    val stepOrdinal: Int,
    val occurrence: Int = 0,
    val durationMs: Int,
    val remainingMs: Int,
    val running: Boolean,
    val nextKind: String,
    val phase: String,
    val targetRatio: Double?,
    val rampEndRatio: Double? = null,
    val transitionId: String? = null,
    val transitionRideM: Double? = null,
    val cause: String? = null
) {
    fun toJsonString(): String = JSONObject().apply {
        put("v", 1)
        put("type", "gateStep")
        put("sessionEpoch", sessionEpoch)
        put("seq", seq.coerceAtLeast(0))
        put("poseSeq", poseSeq.coerceAtLeast(0L))
        put("ageMs", ageMs.coerceAtLeast(0))
        put("workoutRevision", workoutRevision)
        put("stepOrdinal", stepOrdinal.coerceAtLeast(0))
        put("occurrence", occurrence.coerceAtLeast(0))
        put("durationMs", durationMs.coerceAtLeast(0))
        put("remainingMs", remainingMs.coerceAtLeast(0))
        put("running", running)
        put("nextKind", nextKind)
        put("phase", phase)
        put("targetRatio", targetRatio ?: JSONObject.NULL)
        if (rampEndRatio != null && rampEndRatio.isFinite() && rampEndRatio >= 0.0) {
            put("rampEndRatio", rampEndRatio)
        }
        if (!transitionId.isNullOrBlank()) {
            put("transitionId", transitionId)
        }
        if (transitionRideM != null && transitionRideM.isFinite() && transitionRideM >= 0.0) {
            put("transitionRideM", transitionRideM)
        }
        if (!cause.isNullOrBlank()) {
            put("cause", cause)
        }
    }.toString()
}

object CycleKit3dGateProtocolBuilder {
    fun buildGatePlan(
        sessionEpoch: String,
        seq: Int,
        route: CatalogRoute,
        leg: Int = 0,
        effort: Int = 1
    ): CycleKit3dGatePlanMessage {
        val startM = route.segmentStartMeters.coerceAtLeast(0.0)
        val endM = if (route.segmentEndMeters > startM) {
            route.segmentEndMeters
        } else {
            startM + route.distanceMeters.coerceAtLeast(100.0)
        }
        val sectors = route.sectors.sortedBy { it.index }.map { it.endMeters }
        return CycleKit3dGatePlanMessage(
            sessionEpoch = sessionEpoch,
            seq = seq,
            routeId = route.segmentId.ifBlank { route.id },
            routeRevision = route.revision.coerceAtLeast(1).toString(),
            leg = leg,
            effort = effort,
            startM = startM,
            endM = endM,
            sectorEndsM = sectors
        )
    }

    fun inferGatePhase(
        rawPhase: String,
        name: String,
        stepIndex: Int,
        totalSteps: Int,
        startRatio: Double,
        endRatio: Double
    ): String {
        val p = rawPhase.trim().lowercase(Locale.US)
        val n = name.trim().lowercase(Locale.US)
        if (p.contains("warm") || n.contains("warm") || n.contains("热身")) return "warmup"
        if (p.contains("cool") || n.contains("cool") || n.contains("冷身") || n.contains("放松")) return "cooldown"
        if (p.contains("free") || n.contains("free") || n.contains("自由")) return "free"
        if (p.contains("recover") || p.contains("rest") || n.contains("recover") || n.contains("rest") || n.contains("恢复")) {
            return "recovery"
        }
        if (stepIndex == 0 && endRatio > startRatio + 0.05) return "warmup"
        if (stepIndex == totalSteps - 1 && endRatio < startRatio - 0.05) return "cooldown"
        return if (startRatio <= 0.62 && endRatio <= 0.62) "recovery" else "work"
    }

    fun buildGateStep(
        sessionEpoch: String,
        seq: Int,
        poseSeq: Long,
        workoutId: String,
        steps: List<CatalogWorkoutStep>,
        stepIndex: Int,
        remainingS: Double,
        running: Boolean,
        intensityPercent: Int = 100,
        ageMs: Int = 0,
        transitionId: String? = null,
        transitionRideM: Double? = null,
        cause: String? = null
    ): CycleKit3dGateStepMessage? {
        if (stepIndex < 0 || stepIndex >= steps.size) return null
        val current = steps[stepIndex]
        val durSec = current.durationSeconds.coerceAtLeast(1)
        val clampedRem = if (remainingS.isFinite()) remainingS.coerceIn(0.0, durSec.toDouble()) else 0.0
        val scale = if (intensityPercent > 0) intensityPercent / 100.0 else 1.0
        val rev = if (workoutId.isBlank()) "workout:1" else "$workoutId:1"

        if (stepIndex + 1 >= steps.size) {
            return CycleKit3dGateStepMessage(
                sessionEpoch = sessionEpoch,
                seq = seq,
                poseSeq = poseSeq,
                ageMs = ageMs,
                workoutRevision = rev,
                stepOrdinal = stepIndex,
                durationMs = durSec * 1000,
                remainingMs = Math.round(clampedRem * 1000.0).toInt(),
                running = running,
                nextKind = "end",
                phase = "complete",
                targetRatio = null,
                transitionId = transitionId,
                transitionRideM = transitionRideM,
                cause = cause
            )
        }

        val next = steps[stepIndex + 1]
        val mode = next.modePreset?.trim()?.lowercase(Locale.US).orEmpty()
        val isFree = mode == "free_ride" || mode == "free" || next.phase.uppercase(Locale.US) == "FREE_RIDE"
        if (isFree) {
            return CycleKit3dGateStepMessage(
                sessionEpoch = sessionEpoch,
                seq = seq,
                poseSeq = poseSeq,
                ageMs = ageMs,
                workoutRevision = rev,
                stepOrdinal = stepIndex,
                durationMs = durSec * 1000,
                remainingMs = Math.round(clampedRem * 1000.0).toInt(),
                running = running,
                nextKind = "free",
                phase = "free",
                targetRatio = null,
                transitionId = transitionId,
                transitionRideM = transitionRideM,
                cause = cause
            )
        }

        val startRaw = next.rampStartFraction ?: next.targetPowerFraction
        val endRaw = next.rampEndFraction ?: startRaw
        val startRatio = (startRaw * scale).coerceAtLeast(0.0)
        val endRatio = (endRaw * scale).coerceAtLeast(0.0)
        val hasRamp = kotlin.math.abs(endRatio - startRatio) > 0.005
        val phase = inferGatePhase(
            rawPhase = next.phase,
            name = next.name,
            stepIndex = stepIndex + 1,
            totalSteps = steps.size,
            startRatio = startRatio,
            endRatio = endRatio
        )
        return CycleKit3dGateStepMessage(
            sessionEpoch = sessionEpoch,
            seq = seq,
            poseSeq = poseSeq,
            ageMs = ageMs,
            workoutRevision = rev,
            stepOrdinal = stepIndex,
            durationMs = durSec * 1000,
            remainingMs = Math.round(clampedRem * 1000.0).toInt(),
            running = running,
            nextKind = "target",
            phase = phase,
            targetRatio = startRatio,
            rampEndRatio = if (hasRamp) endRatio else null,
            transitionId = transitionId,
            transitionRideM = transitionRideM,
            cause = cause
        )
    }
}
