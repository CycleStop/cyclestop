import CycleStopCore
import SwiftUI

// MARK: - Completed Step / Sector Metrics Accumulator Structs

struct CompletedStepAverage: Equatable {
    let avgPowerW: Int?
    let avgHrBpm: Int?
    let avgCadenceRpm: Int?
}

struct CompletedSectorRecord: Equatable {
    let timerSeconds: Double
    let avgPowerW: Int?
    let avgHrBpm: Int?
    let avgCadenceRpm: Int?
    let vamMPerH: Double

    init(
        timerSeconds: Double,
        avgPowerW: Int?,
        avgHrBpm: Int?,
        avgCadenceRpm: Int? = nil,
        vamMPerH: Double = 0
    ) {
        self.timerSeconds = timerSeconds
        self.avgPowerW = avgPowerW
        self.avgHrBpm = avgHrBpm
        self.avgCadenceRpm = avgCadenceRpm
        self.vamMPerH = vamMPerH
    }
}

// MARK: - Left-Anchored Collapsible Workout Step Rail (Diana Delta Spec v2 §3.3)

/// Aligned strictly to the same width (`236pt` / `252pt`) and `12pt` radius as `CourseHeaderCapsule`,
/// using pure vector `CycleStopIcon` chevrons/checks/hearts and `0.76` light glass surface.
struct CollapsibleWorkoutStepRail: View {
    let steps: [CatalogWorkoutStep]
    let activeStepIndex: Int
    let activeStepRemainingS: Int?
    let ftpWatts: Int
    let intensityPercent: Int
    let completedAverages: [Int: CompletedStepAverage]
    var railWidth: CGFloat = 236
    var maxListHeight: CGFloat = 224
    @Binding var isExpanded: Bool

    private var scale: Double {
        Double(LaunchPreparationMath.clampIntensityPercent(intensityPercent)) / 100.0
    }

    private var nextStep: CatalogWorkoutStep? {
        let nextIdx = activeStepIndex + 1
        return nextIdx < steps.count ? steps[nextIdx] : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    isExpanded.toggle()
                }
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        CycleStopIcon(
                            isExpanded ? .chevronDown : .chevronRight,
                            size: 13,
                            strokeWidth: 2.0,
                            color: CycleStopCockpitColors.ink
                        )
                        Text("阶段队列")
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                        Spacer(minLength: 4)
                        Text("\(min(activeStepIndex, steps.count))/\(steps.count)")
                            .csFont(.metric(11, weight: .bold))
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                    }

                    if !isExpanded {
                        Text(collapsedNextLine)
                            .csFont(.metric(10.5, weight: .medium))
                            .foregroundStyle(CycleStopCockpitColors.muted)
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: CSSpacing.minTouchTarget, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isExpanded {
                Rectangle()
                    .fill(CockpitVisualTokens.divider)
                    .frame(height: 1)

                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 5) {
                            ForEach(Array(steps.enumerated()), id: \.element.id) { idx, st in
                                let isActive = idx == activeStepIndex
                                let isComplete = idx < activeStepIndex
                                stepRow(step: st, index: idx, isActive: isActive, isComplete: isComplete)
                                    .id(idx)
                            }
                        }
                        .padding(8)
                    }
                    .frame(height: min(CGFloat(steps.count) * 52 + 12, maxListHeight))
                    .onChange(of: activeStepIndex) { _, nextIdx in
                        withAnimation(.easeInOut(duration: 0.2)) {
                            proxy.scrollTo(nextIdx, anchor: .center)
                        }
                    }
                    .onAppear {
                        proxy.scrollTo(activeStepIndex, anchor: .center)
                    }
                }
            }
        }
        .frame(width: railWidth)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.md)
    }

    private var collapsedNextLine: String {
        if let next = nextStep {
            let dur = SegmentsCatalogModel.formatDurationClock(next.durationSeconds)
            let target = stepTargetText(next)
            return "下一段：\(next.name) · \(dur) · \(target)"
        }
        if activeStepIndex < steps.count {
            let cur = steps[activeStepIndex]
            return "当前末段：\(cur.name) · \(stepTargetText(cur))"
        }
        return "全部阶段已完成"
    }

    private func stepRow(step: CatalogWorkoutStep, index: Int, isActive: Bool, isComplete: Bool) -> some View {
        let measured = completedAverages[index]
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                if isComplete {
                    CycleStopIcon(.check, size: 11, strokeWidth: 2.2, color: CycleStopCockpitColors.green)
                } else if isActive {
                    Circle()
                        .fill(CockpitVisualTokens.goldActive)
                        .frame(width: 6, height: 6)
                }
                Text(step.name)
                    .csFont(.ui(11.5, weight: isActive ? .bold : .semibold))
                    .foregroundStyle(isActive ? CockpitVisualTokens.goldActive : (isComplete ? CycleStopCockpitColors.muted : CycleStopCockpitColors.ink))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(SegmentsCatalogModel.formatDurationClock(isActive ? (activeStepRemainingS ?? step.durationSeconds) : step.durationSeconds))
                    .csFont(.metric(10.5, weight: .bold))
                    .foregroundStyle(isActive ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted)
            }

            HStack(spacing: 5) {
                if isComplete, let avg = measured {
                    Text(avg.avgPowerW.map { "\($0) W" } ?? stepTargetText(step))
                        .foregroundStyle(CycleStopCockpitColors.ink.opacity(0.84))
                    Text("·")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                    CycleStopIcon(.heartFilled, size: 9, color: CycleStopCockpitColors.muted)
                    Text("\(avg.avgHrBpm.map(String.init) ?? "—") · \(avg.avgCadenceRpm.map { "\($0) rpm" } ?? "—")")
                        .foregroundStyle(CycleStopCockpitColors.muted)
                } else {
                    Text(stepTargetText(step))
                        .foregroundStyle(isActive ? CycleStopCockpitColors.ink : CycleStopCockpitColors.muted)
                }
            }
            .csFont(.metric(10, weight: .medium))
            .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(isActive ? CockpitVisualTokens.goldActiveBg : Color.white.opacity(isComplete ? 0.02 : 0.04))
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                .stroke(
                    isActive
                        ? CockpitVisualTokens.goldActiveBorder
                        : (isComplete ? CockpitVisualTokens.completedBorder : Color.clear),
                    lineWidth: 1
                )
        )
    }

    private func stepTargetText(_ step: CatalogWorkoutStep) -> String {
        if step.modePreset == "free_ride" && step.targetPowerFraction <= 0 {
            return "自主配速"
        }
        let rStart = (step.rampStartFraction ?? step.targetPowerFraction) * scale
        let rEnd = (step.rampEndFraction ?? step.targetPowerFraction) * scale
        let w1 = Int((rStart * Double(ftpWatts)).rounded())
        let w2 = Int((rEnd * Double(ftpWatts)).rounded())
        return w1 == w2 ? "\(w1) W" : "\(w1)–\(w2) W"
    }
}

// MARK: - Left-Anchored Collapsible Sector Rail (Diana Delta Spec v2 §3.3, Segment Mode)

struct CollapsibleSectorRail: View {
    let sectors: [CatalogSegmentSector]
    let routeSMeters: Double
    let activeSectorIndex: Int?
    let activeSectorTimerS: Double
    let activeSectorVam: Double
    let activeSectorAvgPowerW: Double?
    let activeSectorAvgHrBpm: Double?
    var activeSectorAvgCadenceRpm: Double? = nil
    let completedSectors: [Int: CompletedSectorRecord]
    var railWidth: CGFloat = 236
    var maxListHeight: CGFloat = 224
    @Binding var isExpanded: Bool

    private func sectorStatus(_ sector: CatalogSegmentSector) -> String {
        if let active = activeSectorIndex {
            if sector.index < active { return "completed" }
            if sector.index == active { return "active" }
            return "upcoming"
        }
        if routeSMeters >= sector.endMeters && sector.endMeters > 0 { return "completed" }
        if routeSMeters >= sector.startMeters && routeSMeters < sector.endMeters { return "active" }
        return "upcoming"
    }

    private var completedCount: Int {
        sectors.filter { sectorStatus($0) == "completed" }.count
    }

    private var nextSector: CatalogSegmentSector? {
        if let active = sectors.first(where: { sectorStatus($0) == "active" }) {
            let nextIdx = active.index + 1
            return sectors.first(where: { $0.index == nextIdx }) ?? active
        }
        return sectors.first(where: { sectorStatus($0) == "upcoming" }) ?? sectors.last
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    isExpanded.toggle()
                }
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        CycleStopIcon(
                            isExpanded ? .chevronDown : .chevronRight,
                            size: 13,
                            strokeWidth: 2.0,
                            color: CycleStopCockpitColors.ink
                        )
                        Text("分段")
                            .csFont(.ui(12, weight: .bold))
                            .foregroundStyle(CycleStopCockpitColors.ink)
                        Spacer(minLength: 4)
                        Text("\(completedCount)/\(sectors.count)")
                            .csFont(.metric(11, weight: .bold))
                            .foregroundStyle(CockpitVisualTokens.goldActive)
                    }

                    if !isExpanded {
                        Text(collapsedPreviewText)
                            .csFont(.metric(10.5, weight: .medium))
                            .foregroundStyle(CycleStopCockpitColors.muted)
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: CSSpacing.minTouchTarget, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isExpanded && !sectors.isEmpty {
                Rectangle()
                    .fill(CockpitVisualTokens.divider)
                    .frame(height: 1)

                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 5) {
                        ForEach(sectors) { sector in
                            sectorRow(sector)
                        }
                    }
                    .padding(8)
                }
                .frame(height: min(CGFloat(sectors.count) * 58 + 12, maxListHeight))
            }
        }
        .frame(width: railWidth)
        .csCockpitSurface(.lightGlass, radius: CycleStopRadii.md)
    }

    private var collapsedPreviewText: String {
        guard let next = nextSector else { return "暂无分段信息" }
        let distStr = next.distanceMeters >= 1000
            ? String(format: "%.1f km", next.distanceMeters / 1000.0)
            : "\(Int(next.distanceMeters.rounded()))m"
        return "下一段：\(next.name) · \(distStr) · \(CockpitVisualTokens.signedGradeText(next.avgGradePercent))"
    }

    private func sectorRow(_ sector: CatalogSegmentSector) -> some View {
        let status = sectorStatus(sector)
        let isActive = status == "active"
        let isDone = status == "completed"
        let statusLabel = isDone ? "已完成" : (isActive ? "进行中" : "待进入")
        let distStr = sector.distanceMeters >= 1000
            ? String(format: "%.2f km", sector.distanceMeters / 1000.0)
            : "\(Int(sector.distanceMeters.rounded())) m"

        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                if isDone {
                    CycleStopIcon(.check, size: 10.5, strokeWidth: 2.2, color: CycleStopCockpitColors.green)
                }
                Text("S\(sector.index + 1) \(sector.name)")
                    .csFont(.ui(11.5, weight: isActive ? .bold : .semibold))
                    .foregroundStyle(isActive ? CockpitVisualTokens.goldActive : (isDone ? CycleStopCockpitColors.muted : CycleStopCockpitColors.ink))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(statusLabel)
                    .csFont(.ui(9.5, weight: .bold))
                    .foregroundStyle(isDone ? CycleStopCockpitColors.green : (isActive ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted))
            }

            HStack(spacing: 5) {
                Text(distStr)
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text("·")
                    .foregroundStyle(CycleStopCockpitColors.muted)
                Text(CockpitVisualTokens.signedGradeText(sector.avgGradePercent))
                    .foregroundStyle(CockpitVisualTokens.climbProColor(forGradePercent: sector.avgGradePercent))
                    .fontWeight(.bold)
            }
            .csFont(.metric(10, weight: .medium))

            if isActive {
                let pText = activeSectorAvgPowerW.map { "\(Int($0.rounded())) W" } ?? "— W"
                let hrText = activeSectorAvgHrBpm.map { "\(Int($0.rounded())) bpm" } ?? "— bpm"
                let cadText = activeSectorAvgCadenceRpm.map { "\(Int($0.rounded())) rpm" } ?? "— rpm"
                HStack(spacing: 4) {
                    Text("\(CockpitVisualTokens.formatSegmentClock(activeSectorTimerS, decimal: true)) · \(pText) ·")
                    CycleStopIcon(.heartFilled, size: 8.5, color: CycleStopCockpitColors.muted)
                    Text("\(hrText) · \(cadText)")
                }
                .csFont(.metric(9.5, weight: .semibold))
                .foregroundStyle(CycleStopCockpitColors.ink.opacity(0.86))
                .lineLimit(1)
            } else if isDone, let rec = completedSectors[sector.index] {
                let pText = rec.avgPowerW.map { "\($0) W" } ?? "— W"
                let hrText = rec.avgHrBpm.map { "\($0) bpm" } ?? "— bpm"
                let cadText = rec.avgCadenceRpm.map { "\($0) rpm" } ?? "— rpm"
                HStack(spacing: 4) {
                    Text("\(CockpitVisualTokens.formatSegmentClock(rec.timerSeconds, decimal: true)) · \(pText) ·")
                    CycleStopIcon(.heartFilled, size: 8.5, color: CycleStopCockpitColors.muted)
                    Text("\(hrText) · \(cadText)")
                }
                .csFont(.metric(9.5, weight: .medium))
                .foregroundStyle(CycleStopCockpitColors.muted)
                .lineLimit(1)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(isActive ? CockpitVisualTokens.goldActiveBg : Color.white.opacity(isDone ? 0.02 : 0.04))
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                .stroke(
                    isActive
                        ? CockpitVisualTokens.goldActiveBorder
                        : (isDone ? CockpitVisualTokens.completedBorder : Color.clear),
                    lineWidth: 1
                )
        )
    }
}
