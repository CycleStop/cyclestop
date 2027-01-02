import CycleStopCore
import SwiftUI

/// Native Tier A Channel 1 · 「今日」 (1:1 Kinetic Editorial alignment with Desktop & Android):
/// - Wrapped in `CSSafeStageContainer` so full-bleed Hero artwork & warm directional scrim reach the physical bottom edge
///   (zero Home Indicator white strip), while foreground elements respect `csBottomSafeInset`.
/// - Vertically centered editorial stage eliminating bottom void; strict 3-button action hub (`开始骑行` + `赛段探索` + `再次重温`),
///   with companion scene picker embedded inside `CSWorkoutWaveformCard`.
/// - Unified single frosted-glass 7-day `CSTodayScheduleStrip` anchored cleanly above the bottom safe margin.
struct TodayScreen: View {
    let workouts: [CatalogWorkout]
    let sceneGroups: [SceneGroup]
    let todaySnapshot: TodayStatusSnapshot?
    let localRecords: [LocalRideRecord]
    let heroArt: HomeHeroArt
    var activeSkinPresentation: ResolvedSkinV2Presentation? = nil
    var activeSkinAttribution: String? = nil
    let effectiveFtpWatts: Int
    let selectedCompanionSceneId: String
    let isAuthenticated: Bool
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let onOpenPulseSheet: () -> Void
    let onOpenDevicesSheet: () -> Void
    let onStartWorkoutLaunch: (CatalogWorkout, String) -> Void
    let onOpenSegmentExplore: () -> Void
    let onOpenRideAgain: () -> Void
    let onOpenCompanionScenePicker: () -> Void
    let onNavigateToCourses: () -> Void
    let onNavigateToCalendar: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.csBottomSafeInset) private var shellBottomSafeInset
    @State private var activeSessionIndex: Int = 0

    private var resolvedHeroScrimGradient: LinearGradient {
        guard let pres = activeSkinPresentation,
              pres.scrimStops.count >= 2 else {
            return palette.heroScrimGradient
        }
        let stops = pres.scrimStops.map { item in
            Gradient.Stop(
                color: Color(packRgba: item.color),
                location: CGFloat(min(max(item.position, 0.0), 1.0))
            )
        }
        let rad = ((pres.scrimAngleDeg ?? 90.0) - 90.0) * .pi / 180.0
        let dx = cos(rad) * 0.5
        let dy = sin(rad) * 0.5
        let startPt = UnitPoint(x: 0.5 - dx, y: 0.5 - dy)
        let endPt = UnitPoint(x: 0.5 + dx, y: 0.5 + dy)
        return LinearGradient(gradient: Gradient(stops: stops), startPoint: startPt, endPoint: endPt)
    }

    private var todayIso: String { TodayHomeModel.isoDateString() }
    private var eyebrowDate: String { TodayHomeModel.formatHomeEyebrowDate() }

    private var todaySessions: [TodaySessionCardItem] {
        TodayHomeModel.buildTodaySessions(todaySnapshot: todaySnapshot, todayIso: todayIso)
    }

    private var sevenDayStrip: [SevenDayAnchorItem] {
        TodayHomeModel.buildSevenDayStrip(todaySnapshot: todaySnapshot)
    }

    private var scenario: TodayScenarioState {
        TodayHomeModel.resolveScenario(
            todaySessions: todaySessions,
            hasPendingUploadRide: false,
            isOnline: true,
            isAuthenticated: isAuthenticated
        )
    }

    private var activeCompanionGroup: SceneGroup? {
        sceneGroups.first { $0.sceneId == selectedCompanionSceneId }
            ?? sceneGroups.first { $0.sceneId == "longjing" }
            ?? sceneGroups.first
    }

    private var featuredWorkout: CatalogWorkout {
        workouts.first { $0.title.contains("甜区") }
            ?? workouts.first { $0.primaryZone == 3 || $0.primaryZone == 4 }
            ?? workouts.first
            ?? CatalogWorkout(
                id: "sweet-spot-3x12",
                title: "甜区训练 3×12′",
                category: "SWEET_SPOT",
                durationSeconds: 3000,
                loadPoints: 75,
                intensityFactor: 0.89,
                primaryZone: 4,
                steps: [
                    CatalogWorkoutStep(id: "w1", name: "热身", durationSeconds: 300, targetPowerFraction: 0.55, rampStartFraction: 0.45, rampEndFraction: 0.65, phase: "WARMUP"),
                    CatalogWorkoutStep(id: "w2", name: "甜区段 1", durationSeconds: 720, targetPowerFraction: 0.90, phase: "WORK"),
                    CatalogWorkoutStep(id: "w3", name: "恢复", durationSeconds: 180, targetPowerFraction: 0.58, phase: "RECOVERY"),
                    CatalogWorkoutStep(id: "w4", name: "甜区段 2", durationSeconds: 720, targetPowerFraction: 0.92, phase: "WORK"),
                    CatalogWorkoutStep(id: "w5", name: "恢复", durationSeconds: 180, targetPowerFraction: 0.58, phase: "RECOVERY"),
                    CatalogWorkoutStep(id: "w6", name: "甜区段 3", durationSeconds: 720, targetPowerFraction: 0.94, phase: "WORK"),
                    CatalogWorkoutStep(id: "w7", name: "冷身", durationSeconds: 180, targetPowerFraction: 0.50, rampStartFraction: 0.60, rampEndFraction: 0.42, phase: "COOLDOWN")
                ]
            )
    }

    var body: some View {
        CSSafeStageContainer {
            GeometryReader { bgGeo in
                ZStack {
                    if let skinHeroURL = activeSkinPresentation?.heroArtworkURL,
                       let uiImg = UIImage(contentsOfFile: skinHeroURL.path) {
                        Image(uiImage: uiImg)
                            .resizable()
                            .scaledToFill()
                            .frame(width: bgGeo.size.width, height: bgGeo.size.height, alignment: .trailing)
                            .clipped()
                    } else {
                        DesignV2AssetImage(
                            subpath: heroArt.assetSubpath,
                            contentMode: .fill,
                            alignment: .trailing
                        )
                        .frame(width: bgGeo.size.width, height: bgGeo.size.height)
                        .clipped()
                    }

                    resolvedHeroScrimGradient
                        .frame(width: bgGeo.size.width, height: bgGeo.size.height)
                }
            }
            .background(palette.stage)
            .allowsHitTesting(false)
        } foreground: { _, localBottomSafe in
            let effectiveBottomSafe = max(shellBottomSafeInset, localBottomSafe)
            GeometryReader { geo in
                let isCompact = geo.size.width < 680

                VStack(alignment: .leading, spacing: 0) {
                    // Layer 1: Top Bar (Chinese Editorial Date | TopRightLightPills)
                    HStack(alignment: .center, spacing: 12) {
                        Text(eyebrowDate)
                            .csFont(.metric(isCompact ? 13 : 14.5, weight: .semibold))
                            .foregroundStyle(palette.ink)
                            .lineLimit(1)

                        Spacer(minLength: 8)

                        if !isCompact {
                            TopRightLightPills(
                                todaySnapshot: todaySnapshot,
                                isAuthenticated: isAuthenticated,
                                effectiveFtpWatts: effectiveFtpWatts,
                                trainerConnected: trainerConnected,
                                hrConnected: hrConnected,
                                isFakeTrainerActive: isFakeTrainerActive,
                                onOpenPulseTab: onOpenPulseSheet,
                                onOpenDevicesTab: onOpenDevicesSheet
                            )
                        }
                    }
                    .padding(.horizontal, isCompact ? 16 : 28)
                    .padding(.top, isCompact ? 10 : 12)

                    Spacer(minLength: 10)

                    // Layer 2–3: Vertically Centered Left Editorial Action Stage
                    editorialStage(isCompact: isCompact)
                        .frame(maxWidth: isCompact ? .infinity : 548, alignment: .leading)
                        .padding(.horizontal, isCompact ? 16 : 28)

                    Spacer(minLength: 14)

                    // Layer 4: Unified Single Frosted-Glass 7-Day Schedule Strip (reserves generous right D1 clearance)
                    CSTodayScheduleStrip(days: sevenDayStrip, onTapCalendar: onNavigateToCalendar)
                        .padding(.leading, isCompact ? 16 : 28)
                        .padding(.trailing, isCompact ? 16 : 112)
                        .padding(.bottom, max(16, effectiveBottomSafe + 10))
                }
                .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            }
        }
    }

    @ViewBuilder
    private func editorialStage(isCompact: Bool) -> some View {
        switch scenario {
        case .scheduledPlans:
            let safeIdx = min(max(activeSessionIndex, 0), max(0, todaySessions.count - 1))
            let session = todaySessions[safeIdx]
            let displayWorkout = TodayHomeModel.resolveDisplayWorkout(session: session, catalogWorkouts: workouts)
            let estAvgW = LaunchPreparationMath.computeTargetAvgWatts(
                workout: displayWorkout,
                ftpWatts: effectiveFtpWatts,
                intensityPercent: 100
            )
            let kickerText = todaySessions.count > 1
                ? "\(session.sourceLabel) · 第 \(safeIdx + 1)/\(todaySessions.count) 节"
                : session.sourceLabel

            VStack(alignment: .leading, spacing: 12) {
                kickerRow(accent: palette.red, label: kickerText)

                Text(session.title)
                    .csFont(.editorialDisplay(isCompact ? 26 : 36))
                    .foregroundStyle(palette.ink)
                    .lineLimit(2)

                metricsLine(workout: displayWorkout, avgWatts: estAvgW)

                waveformCard(workout: displayWorkout)

                if todaySessions.count > 1 {
                    HStack(spacing: 8) {
                        ForEach(Array(todaySessions.enumerated()), id: \.element.id) { idx, _ in
                            Button {
                                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                    activeSessionIndex = idx
                                }
                            } label: {
                                Capsule()
                                    .fill(idx == safeIdx ? palette.red : palette.borderStrong)
                                    .frame(width: idx == safeIdx ? 22 : 8, height: 6)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                threeButtonHub(
                    primaryTitle: "开始骑行",
                    onPrimary: { onStartWorkoutLaunch(displayWorkout, activeCompanionGroup?.sceneId ?? "longjing") }
                )
            }

        case .restDay:
            VStack(alignment: .leading, spacing: 12) {
                kickerRow(accent: palette.okDot, label: "今日排期 · 主动恢复日")

                Text("今日为恢复休息日")
                    .csFont(.editorialDisplay(isCompact ? 26 : 34))
                    .foregroundStyle(palette.ink)

                Text("保持充足睡眠与补水，如想轻松活动双腿，可选择轻松有氧课程或风景赛段自由骑。")
                    .csFont(.ui(13.5, weight: .medium))
                    .foregroundStyle(palette.ink2)

                waveformCard(workout: featuredWorkout)

                threeButtonHub(
                    primaryTitle: "开始骑行",
                    onPrimary: { onStartWorkoutLaunch(featuredWorkout, activeCompanionGroup?.sceneId ?? "longjing") }
                )
            }

        case .unscheduledFree, .offlineOrGuest, .postRideCompleted:
            let avgW = LaunchPreparationMath.computeTargetAvgWatts(
                workout: featuredWorkout,
                ftpWatts: effectiveFtpWatts,
                intensityPercent: 100
            )
            let kickerLabel: String = {
                switch scenario {
                case .postRideCompleted: return "今日训练已完成 · 加练精选课"
                case .offlineOrGuest: return "精选课 · 今日无排课"
                default: return "精选课 · 今日无排课"
                }
            }()

            VStack(alignment: .leading, spacing: 12) {
                kickerRow(accent: palette.red, label: kickerLabel)

                Text(featuredWorkout.title)
                    .csFont(.editorialDisplay(isCompact ? 26 : 36))
                    .foregroundStyle(palette.ink)
                    .lineLimit(2)

                metricsLine(workout: featuredWorkout, avgWatts: avgW)

                waveformCard(workout: featuredWorkout)

                threeButtonHub(
                    primaryTitle: "开始骑行",
                    onPrimary: { onStartWorkoutLaunch(featuredWorkout, activeCompanionGroup?.sceneId ?? "longjing") }
                )
            }
        }
    }

    private func kickerRow(accent: Color, label: String) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(accent)
                    .frame(width: 3, height: 14)
                Text(label)
                    .csFont(.ui(12.5, weight: .bold))
                    .foregroundStyle(palette.ink2)
            }

            Spacer(minLength: 8)

            Button(action: onNavigateToCourses) {
                HStack(spacing: 4) {
                    Text("全部课程")
                        .csFont(.ui(12, weight: .semibold))
                    CycleStopIcon(.arrowUpRight, size: 12, color: palette.ink2)
                }
                .foregroundStyle(palette.ink2)
                .padding(.horizontal, 11)
                .frame(height: 28)
                .background(palette.cardGlass)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
                .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
                .background(Color.black.opacity(0.001))
                .contentShape(Rectangle())
            }
            .buttonStyle(CSPressableButtonStyle())
            .accessibilityLabel("全部课程")
        }
    }

    private func metricsLine(workout: CatalogWorkout, avgWatts: Int) -> some View {
        let mins = max(1, workout.durationSeconds / 60)
        return HStack(spacing: 12) {
            Text("\(mins) 分 · 负荷 \(workout.loadPoints)")
                .csFont(.metric(17, weight: .bold))
                .foregroundStyle(palette.ink)
            Text("均功 \(avgWatts)W · ERG | FreeRide")
                .csFont(.metric(13.5, weight: .medium))
                .foregroundStyle(palette.ink2)
                .lineLimit(1)
        }
    }

    private func waveformCard(workout: CatalogWorkout) -> some View {
        CSWorkoutWaveformCard(
            steps: workout.steps,
            ftpWatts: effectiveFtpWatts,
            intensityPercent: 100,
            companionSceneId: activeCompanionGroup?.sceneId ?? "longjing",
            companionSceneName: activeCompanionGroup?.fullName ?? "杭州 · 西湖龙井",
            waveformHeight: 100,
            onTapScenePicker: onOpenCompanionScenePicker
        )
    }

    /// Strict 3-button horizontal action hub aligned 1:1 with Desktop & Android (`开始骑行` + `赛段探索` + `再次重温`).
    private func threeButtonHub(
        primaryTitle: String,
        onPrimary: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 10) {
            CSButton(
                title: primaryTitle,
                icon: .play,
                variant: .primary,
                size: .regular,
                action: onPrimary
            )

            CSButton(
                title: "赛段探索",
                icon: .channelSegments,
                variant: .secondary,
                size: .regular,
                action: onOpenSegmentExplore
            )

            CSButton(
                title: "再次重温",
                icon: .clock,
                variant: .secondary,
                size: .regular,
                action: onOpenRideAgain
            )
        }
    }
}
