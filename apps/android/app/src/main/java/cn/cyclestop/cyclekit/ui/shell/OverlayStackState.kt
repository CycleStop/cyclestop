package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.runtime.Immutable

/**
 * Navigation group for the 6-channel CycleStop tablet/desktop architecture.
 * Mirrors the cross-platform `ChannelGroup` contract for future iPadOS SwiftUI parity.
 */
enum class ChannelGroup {
    RIDE_DEPARTURE,
    TRAIN_ANALYZE,
}

/**
 * Authoritative 6-channel navigation model (`今日 · 课程 · 赛段 ｜ 日历 · 活动 · 功率`).
 */
enum class CycleKitChannel(
    val id: String,
    val label: String,
    val group: ChannelGroup,
    val isEmbeddedCloud: Boolean,
) {
    TODAY("today", "今日", ChannelGroup.RIDE_DEPARTURE, false),
    COURSES("courses", "课程", ChannelGroup.RIDE_DEPARTURE, false),
    SEGMENTS("segments", "赛段", ChannelGroup.RIDE_DEPARTURE, false),
    CALENDAR("calendar", "日历", ChannelGroup.TRAIN_ANALYZE, true),
    ACTIVITIES("activities", "活动", ChannelGroup.TRAIN_ANALYZE, true),
    PERFORMANCE("performance", "功率", ChannelGroup.TRAIN_ANALYZE, true);

    companion object {
        fun fromId(rawId: String?): CycleKitChannel? {
            val normalized = rawId?.trim()?.lowercase() ?: return null
            return entries.firstOrNull { it.id == normalized }
        }
    }
}

/**
 * Shell-wide Z3/Z4 overlay identifiers tracked in [OverlayStackState].
 */
enum class ShellOverlayId {
    TOP_SHEET,
    AVATAR_SHEET,
    LAUNCH_SHEET,
    STAGING_ROOM,
    COUNTDOWN,
    SETTINGS_MODAL,
    HISTORY_MODAL,
    FEEDBACK_MODAL,
    MEDALS_SHEET,
    NICKNAME_DIALOG,
    ME_SUBPAGE,
}

/**
 * Result of resolving a channel switch request against [OverlayStackState].
 */
sealed class ChannelSwitchResolution {
    /** Re-selecting the currently active channel is a no-op that preserves channel overlays. */
    data object NoOpSameChannel : ChannelSwitchResolution()

    /** Staging room or 8s countdown is active; caller must prompt exit confirmation first. */
    data class RequireSquadExitConfirm(val target: CycleKitChannel) : ChannelSwitchResolution()

    /** Safe to switch immediately to [target]. */
    data class SwitchImmediately(val target: CycleKitChannel) : ChannelSwitchResolution()
}

/**
 * Strict per-channel Overlay Ownership Stack (Codex R3 audit closure).
 *
 * Invariants:
 * 1. Channel-scoped overlays (native Compose drawers or Web `notifyOverlayState`) are keyed per
 *    [CycleKitChannel]; an inactive channel reporting `open = true` never hides D1 on the active channel.
 * 2. Re-selecting the active channel never clears or corrupts its open overlay state.
 * 3. Any active shell overlay OR active-channel overlay hides `D1` (`isD1Hidden == true`).
 * 4. Native shell modals/sheets (all [ShellOverlayId] except [ShellOverlayId.ME_SUBPAGE], which is
 *    rendered inside the WebView itself) or an expanded `D1` occlude the embedded WebView focus lock.
 * 5. Active [ShellOverlayId.STAGING_ROOM] or [ShellOverlayId.COUNTDOWN] guards all channel switches.
 */
@Immutable
data class OverlayStackState(
    val shellOverlays: Set<ShellOverlayId> = emptySet(),
    val channelOverlays: Map<CycleKitChannel, Boolean> = emptyMap(),
) {
    fun isD1Hidden(activeChannel: CycleKitChannel): Boolean =
        shellOverlays.isNotEmpty() || channelOverlays[activeChannel] == true

    /**
     * Whether native Compose chrome is visually covering the embedded WebView and should lock
     * WebView focus/accessibility (`setOverlayOccluded(true)`).
     *
     * Note: [ShellOverlayId.ME_SUBPAGE] renders inside the WebView itself, so it hides D1 without
     * blocking WebView touch/focus.
     */
    fun isWebViewOccluded(isRadialExpanded: Boolean = false): Boolean =
        isRadialExpanded || shellOverlays.any { it != ShellOverlayId.ME_SUBPAGE }

    fun isSquadExitGuarded(): Boolean =
        ShellOverlayId.STAGING_ROOM in shellOverlays || ShellOverlayId.COUNTDOWN in shellOverlays

    fun withShellOverlay(id: ShellOverlayId, open: Boolean): OverlayStackState {
        val next = if (open) shellOverlays + id else shellOverlays - id
        return if (next == shellOverlays) this else copy(shellOverlays = next)
    }

    fun withChannelOverlay(channel: CycleKitChannel, open: Boolean): OverlayStackState {
        val current = channelOverlays[channel] == true
        if (current == open) return this
        val next = if (open) {
            channelOverlays + (channel to true)
        } else {
            channelOverlays - channel
        }
        return copy(channelOverlays = next)
    }

    fun resolveChannelSwitch(
        activeChannel: CycleKitChannel,
        targetChannel: CycleKitChannel,
    ): ChannelSwitchResolution = when {
        activeChannel == targetChannel -> ChannelSwitchResolution.NoOpSameChannel
        isSquadExitGuarded() -> ChannelSwitchResolution.RequireSquadExitConfirm(targetChannel)
        else -> ChannelSwitchResolution.SwitchImmediately(targetChannel)
    }
}

/**
 * Update notification badge policy for the Rail avatar crimson dot.
 * Strictly suppressed during active riding states and 8s squad countdowns.
 */
object AppUpdateBadgePolicy {
    fun shouldShowUpdateDot(
        hasUpdate: Boolean,
        dismissed: Boolean,
        isEngineActivityActive: Boolean,
        isSquadCountdownActive: Boolean,
    ): Boolean = hasUpdate && !dismissed && !isEngineActivityActive && !isSquadCountdownActive
}
