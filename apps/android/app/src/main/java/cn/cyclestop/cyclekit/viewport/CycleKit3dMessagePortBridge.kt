package cn.cyclestop.cyclekit.viewport

import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.ResolvedAndroidGraphicsPlan
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState

/**
 * Minimal transport abstraction over Android `WebMessagePortCompat` so `CycleKit3dMessagePortBridge`
 * lifecycle and thermal tier downgrade behavior can be verified in pure JVM unit tests.
 */
interface CycleKit3dMessagePortChannel {
    fun postMessage(json: String)
    fun close()
}

/**
 * Stateful WebMessagePort bridge backing `CycleKit3dViewportSurface` and `CycleKit3dViewportScreen`.
 *
 * Lifecycle invariant (P0-6):
 * - Quality tier changes (e.g. thermal downgrade TIER_2 -> TIER_1) ONLY send a new `config`
 *   JSON over the active channel via [sendQualityConfig]; they NEVER call [detach].
 * - [detach] is invoked ONLY when the host Composable leaves composition, when the `AndroidView`
 *   releases its `WebView`, or when `onRenderProcessGone` tears down a crashed WebView.
 */
class CycleKit3dMessagePortBridge(
    poseMinIntervalMs: Long = 50L,
    nowMs: () -> Long = { System.currentTimeMillis() },
    private val dispatchToMain: (() -> Unit) -> Unit = { it() },
    private val scheduleTailFlush: (Long, () -> Unit) -> Unit = { _, _ -> },
    private val cancelTailFlush: () -> Unit = {}
) {
    @Volatile
    private var activeChannel: CycleKit3dMessagePortChannel? = null

    @Volatile
    private var viewportReady: Boolean = true

    @Volatile
    private var pendingPreReadyPose: CycleKit3dPoseFrame? = null

    val poseRelay: LatestWinsPoseRelay = LatestWinsPoseRelay(
        minIntervalMs = poseMinIntervalMs,
        nowMs = nowMs
    ) { frame ->
        postJson(frame.toJsonString())
    }

    private fun schedulePendingPose() {
        val remainingMs = poseRelay.pendingDelayMs() ?: return
        scheduleTailFlush(remainingMs) {
            if (!poseRelay.flushIfReady()) schedulePendingPose()
        }
    }

    val isAttached: Boolean
        get() = activeChannel != null

    fun attachChannel(channel: CycleKit3dMessagePortChannel) {
        detach()
        activeChannel = channel
    }

    fun setViewportReady(ready: Boolean) {
        viewportReady = ready
        if (ready) {
            val latest = pendingPreReadyPose
            pendingPreReadyPose = null
            if (latest != null && activeChannel != null) {
                offerPose(latest)
            }
        }
    }

    fun offerPose(frame: CycleKit3dPoseFrame) {
        if (!viewportReady) {
            // Pause 20Hz WebMessagePort pose traffic while 3D WebView is compiling shaders;
            // keep only the single freshest pose and flush it immediately once `ready` arrives.
            pendingPreReadyPose = frame
            return
        }
        val emittedImmediately = poseRelay.offer(frame)
        cancelTailFlush()
        if (!emittedImmediately) {
            schedulePendingPose()
        }
    }

    fun postJson(json: String): Boolean {
        val channel = activeChannel ?: return false
        dispatchToMain {
            runCatching {
                channel.postMessage(json)
            }
        }
        return true
    }

    fun sendQualityConfig(
        worldId: String,
        qualityTier: CycleKit3dQualityTier,
        cameraMode: String? = null,
        riderAppearance: RiderAppearanceState? = null,
        graphics: GraphicsPreferences? = null,
        resolvedPlan: ResolvedAndroidGraphicsPlan? = null,
        appVersion: String? = null,
        buildNumber: String? = null,
        coastalSummer: String? = null,
        hillSpring: String? = null,
        lakeSeason: String? = null,
        activeRiderPack: RiderPackRuntimeBinding? = null
    ): Boolean {
        if (qualityTier == CycleKit3dQualityTier.TIER_0_2D_HUD) return false
        return postJson(
            CycleKit3dConfigMessage(
                worldId = worldId,
                tier = qualityTier,
                cameraMode = cameraMode,
                riderAppearance = riderAppearance,
                graphics = graphics,
                resolvedPlan = resolvedPlan,
                appVersion = appVersion,
                buildNumber = buildNumber,
                coastalSummer = coastalSummer,
                hillSpring = hillSpring,
                lakeSeason = lakeSeason,
                activeRiderPack = activeRiderPack
            ).toJsonString()
        )
    }

    fun detach() {
        cancelTailFlush()
        pendingPreReadyPose = null
        val old = activeChannel
        activeChannel = null
        if (old != null) {
            runCatching { old.close() }
        }
    }
}
