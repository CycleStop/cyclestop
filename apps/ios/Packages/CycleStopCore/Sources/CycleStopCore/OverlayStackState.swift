import Foundation

/// Shell-wide Z3/Z4 overlay identifiers tracked in `OverlayStackState`.
public enum ShellOverlayId: String, Sendable, Equatable, Hashable, CaseIterable {
    case topSheet
    case avatarSheet
    case launchSheet
    case stagingRoom
    case countdown
    case settingsModal
    case historyModal
    case feedbackModal
    case medalsSheet
    case nicknameDialog
    case meSubpage
}

/// Result of resolving a channel switch request against `OverlayStackState`.
public enum ChannelSwitchResolution: Sendable, Equatable {
    case noOpSameChannel
    case requireSquadExitConfirm(target: CycleKitChannel)
    case switchImmediately(target: CycleKitChannel)
}

/// Strict per-channel Overlay Ownership Stack (1:1 parity with Android `OverlayStackState.kt`).
///
/// Invariants:
/// 1. Channel-scoped overlays (native SwiftUI drawers or Web `notifyOverlayState`) are keyed per
///    `CycleKitChannel`; an inactive channel reporting `open = true` never hides `D1` on the active channel.
/// 2. Re-selecting the active channel never clears or corrupts its open overlay state.
/// 3. Any active shell overlay OR active-channel overlay hides `D1` (`isD1Hidden == true`).
/// 4. Native shell modals/sheets (all `ShellOverlayId` except `.meSubpage`, which renders inside
///    the embedded WebView) or an expanded `D1` lock embedded WebView focus/accessibility.
/// 5. Active `.stagingRoom` or `.countdown` guards all channel switches.
public struct OverlayStackState: Sendable, Equatable {
    public var shellOverlays: Set<ShellOverlayId>
    public var channelOverlays: [CycleKitChannel: Bool]

    public init(
        shellOverlays: Set<ShellOverlayId> = [],
        channelOverlays: [CycleKitChannel: Bool] = [:]
    ) {
        self.shellOverlays = shellOverlays
        self.channelOverlays = channelOverlays
    }

    public func isD1Hidden(activeChannel: CycleKitChannel) -> Bool {
        !shellOverlays.isEmpty || channelOverlays[activeChannel] == true
    }

    public func isWebViewOccluded(isRadialExpanded: Bool = false) -> Bool {
        isRadialExpanded || shellOverlays.contains { $0 != .meSubpage }
    }

    public var isSquadExitGuarded: Bool {
        shellOverlays.contains(.stagingRoom) || shellOverlays.contains(.countdown)
    }

    public func withShellOverlay(_ id: ShellOverlayId, open: Bool) -> OverlayStackState {
        var next = shellOverlays
        if open {
            next.insert(id)
        } else {
            next.remove(id)
        }
        guard next != shellOverlays else { return self }
        return OverlayStackState(shellOverlays: next, channelOverlays: channelOverlays)
    }

    public func withChannelOverlay(_ channel: CycleKitChannel, open: Bool) -> OverlayStackState {
        let current = channelOverlays[channel] == true
        guard current != open else { return self }
        var next = channelOverlays
        if open {
            next[channel] = true
        } else {
            next.removeValue(forKey: channel)
        }
        return OverlayStackState(shellOverlays: shellOverlays, channelOverlays: next)
    }

    public func resolveChannelSwitch(
        activeChannel: CycleKitChannel,
        targetChannel: CycleKitChannel
    ) -> ChannelSwitchResolution {
        if activeChannel == targetChannel {
            return .noOpSameChannel
        }
        if isSquadExitGuarded {
            return .requireSquadExitConfirm(target: targetChannel)
        }
        return .switchImmediately(target: targetChannel)
    }
}

/// Update notification badge policy for the Rail avatar crimson dot.
/// Strictly suppressed during active riding states and 8s squad countdowns.
public enum AppUpdateBadgePolicy {
    public static func shouldShowUpdateDot(
        hasUpdate: Bool,
        dismissed: Bool,
        isEngineActivityActive: Bool,
        isSquadCountdownActive: Bool
    ) -> Bool {
        hasUpdate && !dismissed && !isEngineActivityActive && !isSquadCountdownActive
    }
}
