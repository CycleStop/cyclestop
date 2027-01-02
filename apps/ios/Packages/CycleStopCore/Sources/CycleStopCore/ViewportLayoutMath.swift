import Foundation

// MARK: - P0-01 Unified Ordered Sheet Presentation Stack

/// Canonical identifiers for all shell-level adaptive sheets and modals hosted by `MainShellView`.
public enum ShellSheetId: String, Sendable, Equatable, Hashable, CaseIterable, Identifiable {
    case avatarAccount
    case localRideHistory
    case riderGarage
    case settingsModal
    case aboutAcknowledgements
    case openPacks
    case medalsWall
    case segmentExplore
    case companionScene
    case rideAgain
    case launchPreparation
    case squadStaging
    case topPulseAndDevices

    public var id: String { rawValue }
}

/// Single-owner ordered presentation stack governing Z-order, hit-testing, and accessibility focus
/// across all CycleStop iPadOS sheets and modals.
///
/// Invariants:
/// - Pushing an entry places it strictly at the top (idempotent: never creates duplicates).
/// - Popping removes ONLY the topmost sheet, preserving parent sheet views and their in-memory drafts.
/// - Only the topmost entry (`isTop(_:)`) should receive touch events and accessibility focus.
public struct SheetPresentationStack: Sendable, Equatable {
    public private(set) var entries: [ShellSheetId]

    public init(entries: [ShellSheetId] = []) {
        var unique: [ShellSheetId] = []
        for entry in entries where !unique.contains(entry) {
            unique.append(entry)
        }
        self.entries = unique
    }

    public var isEmpty: Bool { entries.isEmpty }
    public var count: Int { entries.count }
    public var top: ShellSheetId? { entries.last }

    public func contains(_ id: ShellSheetId) -> Bool {
        entries.contains(id)
    }

    public func isTop(_ id: ShellSheetId) -> Bool {
        entries.last == id
    }

    /// Strictly increasing Z-index derived from stack order (stays safely below RideCockpit=50 / RideResult=60).
    public func zIndex(for id: ShellSheetId) -> Double {
        guard let idx = entries.firstIndex(of: id) else {
            return 10.0
        }
        return 10.0 + Double(idx) * 3.0
    }

    /// Pushes `id` onto the top of the stack. If already present, promotes it to the top without duplicating.
    public mutating func push(_ id: ShellSheetId) {
        if entries.last == id { return }
        entries.removeAll { $0 == id }
        entries.append(id)
    }

    /// Pops only the topmost sheet, returning the removed identifier (if any).
    @discardableResult
    public mutating func pop() -> ShellSheetId? {
        guard !entries.isEmpty else { return nil }
        return entries.removeLast()
    }

    /// Dismisses `id` ONLY when it is currently at the top of the stack (prevents delayed
    /// backdrop/close animations from accidentally removing an underlying parent sheet).
    @discardableResult
    public mutating func dismissTopIfMatching(_ id: ShellSheetId) -> Bool {
        guard entries.last == id else { return false }
        entries.removeLast()
        return true
    }

    /// Dismisses a specific sheet identifier without disturbing unrelated parent sheets.
    @discardableResult
    public mutating func dismiss(_ id: ShellSheetId) -> Bool {
        guard let idx = entries.firstIndex(of: id) else { return false }
        entries.remove(at: idx)
        return true
    }

    /// Replaces `existing` with `next` cleanly (promoting `next` to the top without duplicating).
    public mutating func replace(_ existing: ShellSheetId, with next: ShellSheetId) {
        entries.removeAll { $0 == existing || $0 == next }
        entries.append(next)
    }

    /// Clears all presented sheets.
    public mutating func dismissAll() {
        entries.removeAll()
    }
}

// MARK: - P1-01 & P1-05 Shared Short-Page Vertical Space Distribution Math

/// Measured responsive layout parameters for Segment L2 World Detail (`SegmentsScreen`).
public struct SegmentDetailLayoutMetrics: Sendable, Equatable {
    public let leftColumnWidth: Double
    public let posterHeight: Double
    public let telemetryStageHeight: Double
    public let sectionSpacing: Double
    public let topPadding: Double
    public let bottomPadding: Double

    public init(
        leftColumnWidth: Double,
        posterHeight: Double,
        telemetryStageHeight: Double,
        sectionSpacing: Double,
        topPadding: Double,
        bottomPadding: Double
    ) {
        self.leftColumnWidth = leftColumnWidth
        self.posterHeight = posterHeight
        self.telemetryStageHeight = telemetryStageHeight
        self.sectionSpacing = sectionSpacing
        self.topPadding = topPadding
        self.bottomPadding = bottomPadding
    }
}

/// Measured responsive layout parameters for Ride Settlement (`RideResultScreen`).
public struct RideResultLayoutMetrics: Sendable, Equatable {
    public let heroBannerHeight: Double
    public let sectionSpacing: Double
    public let topPadding: Double
    public let bottomPadding: Double
    public let shouldCenterVertically: Bool

    public init(
        heroBannerHeight: Double,
        sectionSpacing: Double,
        topPadding: Double,
        bottomPadding: Double,
        shouldCenterVertically: Bool
    ) {
        self.heroBannerHeight = heroBannerHeight
        self.sectionSpacing = sectionSpacing
        self.topPadding = topPadding
        self.bottomPadding = bottomPadding
        self.shouldCenterVertically = shouldCenterVertically
    }
}

/// Pure, unit-tested viewport distribution helpers shared by Segment L2 Detail (P1-01)
/// and Short Ride Settlement (P1-05), eliminating large bottom dead zones on 11"/13" iPads
/// while automatically falling back to smooth scrolling for tall content or compact windows.
public enum ViewportLayoutMath {
    public static func resolveSegmentDetailLayout(
        viewportWidth: Double,
        viewportHeight: Double,
        bottomSafeInset: Double = 0,
        segmentCount: Int
    ) -> SegmentDetailLayoutMetrics {
        let safeW = Swift.max(320, viewportWidth.isFinite ? viewportWidth : 1024)
        let safeH = Swift.max(400, viewportHeight.isFinite ? viewportHeight : 768)
        let safeBottom = Swift.max(0, bottomSafeInset.isFinite ? bottomSafeInset : 0)
        let count = Swift.max(1, segmentCount)

        let leftColW = SheetViewportMath.clamp(safeW * 0.30, min: 326, max: 392)
        let baseBottomPad = Swift.max(36, safeBottom + 24)
        let baseTopPad = 20.0
        let usableH = Swift.max(360, safeH - baseTopPad - baseBottomPad)

        // Intrinsic vertical baseline for the right column (header + scrub HUD + grade legend + metric/CTA bar)
        // and left column (nav bar + section header + visible segment rows).
        let rightIntrinsic = 112.0 + 54.0 + 22.0 + 78.0 + 42.0 // ~308pt excluding chart stage
        let leftIntrinsic = 44.0 + 24.0 + Double(Swift.min(count, 4)) * 66.0 + 36.0
        let basePoster = 172.0
        let baseStage = 204.0

        let rightSurplus = Swift.max(0, usableH - (rightIntrinsic + baseStage))
        let leftSurplus = Swift.max(0, usableH - (leftIntrinsic + basePoster))

        // Cap media/chart growth so poster & elevation profile stay crisp without stretching awkwardly.
        let stageH = SheetViewportMath.clamp(baseStage + rightSurplus * 0.42, min: 204, max: 340)
        let posterH = SheetViewportMath.clamp(basePoster + leftSurplus * 0.36, min: 172, max: 260)
        let spacing = SheetViewportMath.clamp(14.0 + Swift.min(rightSurplus, leftSurplus) * 0.025, min: 14, max: 22)

        // After expanding chart/poster within readability caps, distribute remaining breathing room evenly
        // (never pushing the launch CTA to the bottom edge via Spacer).
        let estimatedRightTotal = rightIntrinsic + stageH + (spacing - 14.0) * 3.0
        let estimatedLeftTotal = leftIntrinsic + posterH + (spacing - 14.0) * 3.0
        let dominantContentH = Swift.max(estimatedRightTotal, estimatedLeftTotal)
        let remainingSurplus = count <= 4 ? Swift.max(0, usableH - dominantContentH) : 0
        let extraTop = SheetViewportMath.clamp(remainingSurplus * 0.36, min: 0, max: 96)

        return SegmentDetailLayoutMetrics(
            leftColumnWidth: leftColW,
            posterHeight: posterH,
            telemetryStageHeight: stageH,
            sectionSpacing: spacing,
            topPadding: baseTopPad + extraTop,
            bottomPadding: baseBottomPad
        )
    }

    public static func resolveRideResultLayout(
        viewportHeight: Double,
        bottomSafeInset: Double = 0,
        isSegmentRide: Bool,
        effortCount: Int = 0,
        hasSafetyAlert: Bool = false
    ) -> RideResultLayoutMetrics {
        let safeH = Swift.max(400, viewportHeight.isFinite ? viewportHeight : 820)
        let safeBottom = Swift.max(0, bottomSafeInset.isFinite ? bottomSafeInset : 0)
        let baseTop = 24.0
        let baseBottom = Swift.max(24.0, safeBottom + 16.0)
        let usableH = Swift.max(360, safeH - baseTop - baseBottom)

        // Intrinsic height estimate excluding hero banner (KPI grid + FIT card + Intervals toggle + action bar)
        let kpiAndActionsIntrinsic = 156.0 + 160.0 + 58.0 + 52.0 + 48.0 // ~474pt
        let segmentCardIntrinsic = isSegmentRide ? (96.0 + Double(Swift.max(0, effortCount)) * 40.0 + 16.0) : 0.0
        let alertIntrinsic = hasSafetyAlert ? 84.0 : 0.0
        let baseHero = 172.0
        let baselineTotal = baseHero + kpiAndActionsIntrinsic + segmentCardIntrinsic + alertIntrinsic

        let surplus = Swift.max(0, usableH - baselineTotal)
        let heroH = SheetViewportMath.clamp(baseHero + surplus * 0.22, min: 172, max: 236)
        let spacing = SheetViewportMath.clamp(16.0 + surplus * 0.028, min: 16, max: 24)

        let expandedTotal = baselineTotal + (heroH - baseHero) + (spacing - 16.0) * (isSegmentRide ? 4.0 : 3.0)
        let remaining = Swift.max(0, usableH - expandedTotal)
        let extraVertical = SheetViewportMath.clamp(remaining * 0.42, min: 0, max: 112)

        return RideResultLayoutMetrics(
            heroBannerHeight: heroH,
            sectionSpacing: spacing,
            topPadding: baseTop + extraVertical,
            bottomPadding: baseBottom + extraVertical * 0.6,
            shouldCenterVertically: remaining > 24
        )
    }
}

// MARK: - P1-02 Fullscreen 3D Ride Cockpit Vertical Budget Math

/// Pure geometric budget for the standard workout 5-zone 3D HUD so that:
/// 1. Bottom control dock clearance is mathematically guaranteed `>= 22pt` across mini (744pt), Air 11" (820pt), and Pro 13" (1032pt).
/// 2. Left step queue and right dual-ring gauge share the middle vertical band independently without overflowing.
/// 3. The 3D camera receives an exact `cameraBottomInsetFraction` so the cyclist's rear wheel sits cleanly above the workout timeline.
public struct CockpitWorkoutHudLayout: Sendable, Equatable {
    public let bottomClearance: Double
    public let timelineCanvasHeight: Double
    public let gaugeWidth: Double
    public let leftColumnWidth: Double
    public let maxStepListHeight: Double
    public let maxSquadListHeight: Double
    public let bottomOccupiedHeight: Double
    public let middleBandHeight: Double
    public let cameraBottomInsetFraction: Double
    public let shouldForceMinimalForHeight: Bool
    public let shouldCollapseSideRailsForHeight: Bool

    public init(
        bottomClearance: Double,
        timelineCanvasHeight: Double,
        gaugeWidth: Double,
        leftColumnWidth: Double,
        maxStepListHeight: Double,
        maxSquadListHeight: Double,
        bottomOccupiedHeight: Double,
        middleBandHeight: Double,
        cameraBottomInsetFraction: Double,
        shouldForceMinimalForHeight: Bool = false,
        shouldCollapseSideRailsForHeight: Bool = false
    ) {
        self.bottomClearance = bottomClearance
        self.timelineCanvasHeight = timelineCanvasHeight
        self.gaugeWidth = gaugeWidth
        self.leftColumnWidth = leftColumnWidth
        self.maxStepListHeight = maxStepListHeight
        self.maxSquadListHeight = maxSquadListHeight
        self.bottomOccupiedHeight = bottomOccupiedHeight
        self.middleBandHeight = middleBandHeight
        self.cameraBottomInsetFraction = cameraBottomInsetFraction
        self.shouldForceMinimalForHeight = shouldForceMinimalForHeight
        self.shouldCollapseSideRailsForHeight = shouldCollapseSideRailsForHeight
    }
}

public enum CockpitHudLayoutMath {
    public static let minBottomClearanceFloor: Double = 22.0
    public static let controlDockEstimatedHeight: Double = 56.0
    public static let timelineChromeOverhead: Double = 34.0
    public static let courseHeaderEstimatedHeight: Double = 132.0
    public static let stepRailHeaderHeight: Double = 46.0
    public static let topToolbarHeight: Double = 48.0 // 44pt button + 4pt outer toolbar padding
    public static let minStandardHudHeightPt: Double = 540.0
    public static let minExpandedSideRailHeightPt: Double = 660.0

    public static func resolveWorkoutHudLayout(
        viewportWidth: Double,
        viewportHeight: Double,
        topSafeInset: Double = 0,
        bottomSafeInset: Double = 0,
        hasSquadCard: Bool = false,
        stepCount: Int = 6
    ) -> CockpitWorkoutHudLayout {
        let safeW = Swift.max(320, viewportWidth.isFinite ? viewportWidth : 1180)
        let safeH = Swift.max(320, viewportHeight.isFinite ? viewportHeight : 820)
        let topInset = Swift.max(12.0, Swift.max(0, topSafeInset) + 6.0)
        let bottomClearance = Swift.max(minBottomClearanceFloor, Swift.max(0, bottomSafeInset) + 8.0)

        let leftColumnW: Double = safeW >= 1080 ? 252.0 : 236.0
        // Codex P2-3: Unified mobile course bar compact breakpoint (`>= 700pt` -> `68pt` inner canvas,
        // `< 700pt` -> `56pt` compact fallback), 1:1 aligned with Android `FullWorkoutOverviewBar`.
        let timelineH: Double = safeH >= 700 ? 68.0 : 56.0
        let timelineCardH = timelineH + timelineChromeOverhead

        // Locked bottom band: bottomClearance + controlDock + 8pt gap + timelineCard + 8pt gap
        let bottomOccupied = bottomClearance + controlDockEstimatedHeight + 8.0 + timelineCardH + 8.0
        let middleBand = Swift.max(0.0, safeH - topInset - bottomOccupied)
        let forceMinimalForHeight = safeH < minStandardHudHeightPt
        let collapseRailsForHeight = safeH < minExpandedSideRailHeightPt

        // Left rail step list budget (strictly bounded inside middleBand minus CourseHeaderCapsule & rail header)
        let availableForSteps = Swift.max(0.0, middleBand - courseHeaderEstimatedHeight - 8.0 - stepRailHeaderHeight - 8.0)
        let naturalStepsH = Double(Swift.max(1, stepCount)) * 52.0 + 12.0
        let maxStepListH = collapseRailsForHeight
            ? Swift.min(naturalStepsH, Swift.min(96.0, availableForSteps))
            : Swift.min(naturalStepsH, SheetViewportMath.clamp(availableForSteps, min: Swift.min(96.0, availableForSteps), max: 224.0))

        // Right column gauge + optional squad card budget inside the same middleBand
        let baseGaugeW: Double = {
            if safeW >= 1080 && safeH >= 900 { return 236.0 }
            if safeW >= 1080 && !hasSquadCard { return 236.0 }
            if safeW >= 1080 && safeH >= 800 { return 212.0 }
            return 196.0
        }()
        let gaugeTotalH = baseGaugeW + 36.0 // targetCapsule(25) + gap(10) + border
        let squadChromeH = 104.0 // header(44) + outer padding(16) + divider + leave row(44)
        let availableForSquadRows = Swift.max(0.0, middleBand - topToolbarHeight - 8.0 - gaugeTotalH - 8.0 - squadChromeH)
        let maxSquadListH = SheetViewportMath.clamp(availableForSquadRows, min: Swift.min(56.0, availableForSquadRows), max: 148.0)

        // Camera vertical shift fraction (clamped to [0.10, 0.34]) so cyclist rear wheel sits cleanly above timeline
        let rawInsetFrac = bottomOccupied / safeH
        let cameraBottomInset = SheetViewportMath.clamp(rawInsetFrac, min: 0.10, max: 0.34)

        return CockpitWorkoutHudLayout(
            bottomClearance: bottomClearance,
            timelineCanvasHeight: timelineH,
            gaugeWidth: baseGaugeW,
            leftColumnWidth: leftColumnW,
            maxStepListHeight: maxStepListH,
            maxSquadListHeight: maxSquadListH,
            bottomOccupiedHeight: bottomOccupied,
            middleBandHeight: middleBand,
            cameraBottomInsetFraction: cameraBottomInset,
            shouldForceMinimalForHeight: forceMinimalForHeight,
            shouldCollapseSideRailsForHeight: collapseRailsForHeight
        )
    }

    public static func resolveCameraBottomInsetFraction(
        isMinimalMode: Bool,
        isSegmentSim: Bool,
        workoutLayout: CockpitWorkoutHudLayout
    ) -> Double {
        if isMinimalMode {
            return 0.0
        }
        if isSegmentSim {
            return 0.11
        }
        return workoutLayout.cameraBottomInsetFraction
    }
}

// MARK: - P1-03 3D Viewport Explicit Loading & First-Frame Visibility State Machine

/// Explicit 3D WebGL viewport lifecycle state separating transport handshake (`boot_ready`)
/// from real first rendered frame visibility (`firstFrameVisible`).
public enum CycleKit3dViewportLoadState: Sendable, Equatable {
    case loading
    case firstFrameVisible
    case degraded(reason: String)
    case failed(reason: String)

    /// Cover artwork and progress affordance remain visible until a real 3D frame has rendered.
    public var showsCoverOverlay: Bool {
        switch self {
        case .firstFrameVisible:
            return false
        case .loading, .degraded, .failed:
            return true
        }
    }

    public var statusHeadlineZh: String {
        switch self {
        case .loading:
            return "正在加载 3D 骑行场景…"
        case .firstFrameVisible:
            return "3D 场景已就绪"
        case .degraded:
            return "3D 场景仍在准备中"
        case .failed:
            return "3D 场景加载受限"
        }
    }

    public var detailMessageZh: String? {
        switch self {
        case .loading, .firstFrameVisible:
            return nil
        case .degraded(let reason), .failed(let reason):
            return reason
        }
    }
}

// MARK: - P1-04 Unified Local Ride History & FIT Record Projection

/// Unified read model merging local `LocalRideRecord` metadata and `PendingFitUploadItem` `.fit` files
/// for `LocalRideHistorySheet` (available offline and when logged out).
public struct LocalRideHistoryEntry: Sendable, Equatable, Identifiable {
    public let id: String
    public let activityId: String
    public let title: String
    public let recordedAtIso: String
    public let durationSeconds: Int
    public let distanceMeters: Double
    public let avgPowerW: Int
    public let loadPoints: Int
    public let fitFilePath: String
    public let fitByteSize: Int
    public let uploadStatus: FitUploadStatus
    public let statusMessage: String?
    public let cloudActivityId: String?
    public let hasLocalFitFile: Bool

    public init(
        id: String,
        activityId: String,
        title: String,
        recordedAtIso: String,
        durationSeconds: Int,
        distanceMeters: Double,
        avgPowerW: Int,
        loadPoints: Int,
        fitFilePath: String,
        fitByteSize: Int,
        uploadStatus: FitUploadStatus,
        statusMessage: String?,
        cloudActivityId: String?,
        hasLocalFitFile: Bool
    ) {
        self.id = id
        self.activityId = activityId
        self.title = title
        self.recordedAtIso = recordedAtIso
        self.durationSeconds = durationSeconds
        self.distanceMeters = distanceMeters
        self.avgPowerW = avgPowerW
        self.loadPoints = loadPoints
        self.fitFilePath = fitFilePath
        self.fitByteSize = fitByteSize
        self.uploadStatus = uploadStatus
        self.statusMessage = statusMessage
        self.cloudActivityId = cloudActivityId
        self.hasLocalFitFile = hasLocalFitFile
    }
}

public enum LocalRideHistoryBuilder {
    /// Exact deduplicated union count of local ride records and tracked upload items keyed by `activityId`.
    public static func uniqueRecordCount(
        localRecords: [LocalRideRecord],
        uploadItems: [PendingFitUploadItem]
    ) -> Int {
        var ids: Set<String> = []
        for item in uploadItems where !item.activityId.isEmpty {
            ids.insert(item.activityId)
        }
        for rec in localRecords where !rec.id.isEmpty {
            ids.insert(rec.id)
        }
        return ids.count
    }

    public static func buildEntries(
        localRecords: [LocalRideRecord],
        uploadItems: [PendingFitUploadItem],
        fitExists: (String) -> Bool
    ) -> [LocalRideHistoryEntry] {
        var recordsById: [String: LocalRideRecord] = [:]
        for rec in localRecords where !rec.id.isEmpty {
            if recordsById[rec.id] == nil {
                recordsById[rec.id] = rec
            }
        }

        var seenIds: Set<String> = []
        var result: [LocalRideHistoryEntry] = []

        // 1. All upload-tracked rides (strictly deduplicated by activityId even if legacy JSON had duplicates)
        for item in uploadItems where !item.activityId.isEmpty {
            guard seenIds.insert(item.activityId).inserted else { continue }
            let rec = recordsById[item.activityId]
            let exists = !item.fitFilePath.isEmpty && fitExists(item.fitFilePath)
            result.append(
                LocalRideHistoryEntry(
                    id: item.activityId,
                    activityId: item.activityId,
                    title: item.title.isEmpty ? (rec?.title ?? "本地骑行记录") : item.title,
                    recordedAtIso: item.endedAtIso.isEmpty ? (rec?.startedAtIso ?? "") : item.endedAtIso,
                    durationSeconds: rec?.durationSeconds ?? 0,
                    distanceMeters: rec?.distanceMeters ?? 0,
                    avgPowerW: rec?.avgPowerW ?? 0,
                    loadPoints: rec?.loadPoints ?? 0,
                    fitFilePath: item.fitFilePath,
                    fitByteSize: item.fitByteSize,
                    uploadStatus: item.status,
                    statusMessage: item.statusMessage,
                    cloudActivityId: item.cloudActivityId,
                    hasLocalFitFile: exists
                )
            )
        }

        // 2. Any local metadata records not in uploadItems (strictly deduplicated by id)
        for rec in localRecords where !rec.id.isEmpty {
            guard seenIds.insert(rec.id).inserted else { continue }
            result.append(
                LocalRideHistoryEntry(
                    id: rec.id,
                    activityId: rec.id,
                    title: rec.title,
                    recordedAtIso: rec.startedAtIso,
                    durationSeconds: rec.durationSeconds,
                    distanceMeters: rec.distanceMeters,
                    avgPowerW: rec.avgPowerW,
                    loadPoints: rec.loadPoints,
                    fitFilePath: "",
                    fitByteSize: 0,
                    uploadStatus: .pendingLocal,
                    statusMessage: "仅本机摘要记录",
                    cloudActivityId: nil,
                    hasLocalFitFile: false
                )
            )
        }

        return result.sorted { lhs, rhs in
            lhs.recordedAtIso > rhs.recordedAtIso
        }
    }
}
