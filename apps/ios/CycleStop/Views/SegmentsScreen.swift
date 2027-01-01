import CycleStopCore
import SwiftUI

/// Native Tier A Channel 3 · 「赛段」 (Reassembled 1:1 on C1+C2 Unified Component Library):
/// - L1 Spatial Mode: Shared `CSSpatialArcGallery` + `CSChronometerDialBackdrop` + `CSSegmentWorldCard` + Rich World Focus Dock.
/// - L1 List Mode: Unified `CSSegmentedControl`, `CSFilterChip`, `CSBadge`, `CSLoadBadge`, and `CSSegmentWorldCard`.
/// - L2 World Detail: Dual-column stage featuring interactive `CSSegmentTelemetryStage` (2D planar Minimap + 4-col live scrub HUD + elevation profile).
struct SegmentsScreen: View {
    let sceneGroups: [SceneGroup]
    let earnedSceneIds: Set<String>
    let localRecords: [LocalRideRecord]
    let effectiveFtpWatts: Int
    let isAuthenticated: Bool
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let todaySnapshot: TodayStatusSnapshot?
    let focusedSceneId: String?
    let onConsumeFocusedScene: () -> Void
    let onOpenMedalsWall: () -> Void
    let onLaunchSegment: (SceneGroup, String) -> Void
    var onRoamSegment: ((SceneGroup, String) -> Void)? = nil
    var atmospherePreferences: [String: String] = [:]
    var onPersistAtmosphere: ((String, String) -> Void)? = nil
    var isLowQuality: Bool = false
    let onOpenPulseSheet: () -> Void
    let onOpenDevicesSheet: () -> Void
    let onDetailOverlayChanged: (Bool) -> Void
    var initialAttributionExpanded: Bool = false
    var onMeasuredDetailLaunchBar: ((CGRect, CGRect) -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.csBottomSafeInset) private var bottomSafeInset
    @State private var viewMode: SegmentExploreMode = .spatial
    @State private var terrainFilter: SegmentTerrainCategory = .all
    @State private var distanceFilter: SegmentDistanceFilter = .all
    @State private var steepOnly: Bool = false
    @State private var searchQuery: String = ""
    @State private var activeSpatialIndex: Int = 0
    @State private var activeDetailSceneId: String?
    @State private var activeDetailSegmentId: String?
    @State private var attributionExpanded: Bool = false
    @State private var detailContainerFrame: CGRect = .zero

    private var hasOfficialMedalCatalog: Bool {
        OpenPackStore.detectBundlePackMode() != .demo
            && sceneGroups.contains { $0.packSource == nil || $0.packSource == .official }
    }

    private var filteredGroups: [SceneGroup] {
        SegmentsCatalogModel.filterGroups(
            sceneGroups: sceneGroups,
            terrain: terrainFilter,
            distanceFilter: viewMode == .list ? distanceFilter : .all,
            minAvgGradePct: (viewMode == .list && steepOnly) ? 5.0 : nil,
            query: viewMode == .list ? searchQuery : ""
        )
    }

    private var activeDetailGroup: SceneGroup? {
        guard let id = activeDetailSceneId else { return nil }
        return sceneGroups.first { $0.sceneId == id }
    }

    private var earnedMedalCount: Int {
        SceneCatalogMetadata.countEarnedMedals(earnedSceneIds: earnedSceneIds)
    }

    var body: some View {
        GeometryReader { geo in
            let isCompact = geo.size.width < 680

            VStack(spacing: 0) {
                if activeDetailGroup == nil {
                    l1TopBar(isCompact: isCompact)
                }

                if let group = activeDetailGroup {
                    l2WorldDetailView(group: group, viewportSize: geo.size, isCompact: isCompact)
                        .transition(.opacity)
                } else if viewMode == .spatial {
                    l1SpatialGallery(size: geo.size, isCompact: isCompact)
                } else {
                    l1ListView(isCompact: isCompact)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(palette.bg)
            .clipped()
        }
        .onChange(of: focusedSceneId, initial: true) { _, target in
            guard let target, !target.isEmpty else { return }
            let resolved: String
            if target == "sayram" {
                resolved = sceneGroups.first { $0.sceneId == "sayram-lake" || $0.sceneId == "sayram-loop" }?.sceneId ?? target
            } else {
                resolved = target
            }
            activeDetailSceneId = resolved
            activeDetailSegmentId = sceneGroups.first { $0.sceneId == resolved }?.defaultSegment.segmentId
            attributionExpanded = initialAttributionExpanded
            onConsumeFocusedScene()
        }
        .onChange(of: activeDetailSceneId) { _, next in
            onDetailOverlayChanged(next != nil)
        }
        .onDisappear {
            onDetailOverlayChanged(false)
        }
    }

    // MARK: - L1 Top Bar

    private func l1TopBar(isCompact: Bool) -> some View {
        HStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    CSSegmentedControl(
                        options: SegmentExploreMode.allCases.map {
                            CSSegmentedOption(
                                value: $0,
                                title: $0.labelZh,
                                icon: $0 == .spatial ? .sparkles : .sliders
                            )
                        },
                        selection: $viewMode,
                        style: .workbenchPill
                    )

                    ForEach(SegmentTerrainCategory.allCases, id: \.self) { cat in
                        CSFilterChip(title: cat.labelZh, isSelected: terrainFilter == cat) {
                            terrainFilter = cat
                            activeSpatialIndex = 0
                        }
                    }

                    // Pure vector Medals Wall trigger pill (hidden in demo/open-pack mode with no official 10-medal set)
                    if hasOfficialMedalCatalog {
                        Button(action: onOpenMedalsWall) {
                            HStack(spacing: 5) {
                                CycleStopIcon(.award, size: 14, color: palette.red)
                                Text("勋章 \(earnedMedalCount)/\(SceneCatalogMetadata.medalSceneOrder.count)")
                                    .csFont(.metric(12, weight: .bold))
                                    .foregroundStyle(palette.ink)
                            }
                            .padding(.horizontal, 12)
                            .frame(height: 32)
                            .background(palette.card)
                            .clipShape(Capsule())
                            .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
                            .frame(minHeight: CSSpacing.minTouchTarget)
                        }
                        .buttonStyle(CSPressableButtonStyle())
                        .accessibilityLabel("打开赛段勋章墙")
                    }
                }
            }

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
        .padding(.horizontal, isCompact ? 14 : 18)
        .padding(.vertical, 6)
    }

    // MARK: - L1 Spatial 3D Arc Gallery

    private func l1SpatialGallery(size: CGSize, isCompact: Bool) -> some View {
        let groups = filteredGroups
        let safeIdx = groups.isEmpty ? 0 : min(max(activeSpatialIndex, 0), groups.count - 1)
        let activeGroup = groups.isEmpty ? nil : groups[safeIdx]
        let cardW: CGFloat = isCompact ? min(size.width * 0.76, 290) : 316
        let cardH: CGFloat = isCompact ? 248 : 284
        let stepX: CGFloat = isCompact ? 220 : 276

        return VStack(spacing: 10) {
            if !groups.isEmpty {
                CSSpatialArcGallery(
                    items: groups,
                    activeIndex: $activeSpatialIndex,
                    cardWidth: cardW,
                    cardHeight: cardH,
                    horizontalStep: stepX,
                    showArrows: true,
                    accentColor: { Color(csHex: $0.accentHex) },
                    onTapActiveItem: { group in
                        openDetail(group)
                    }
                ) { group, isCenter, _ in
                    let earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds: earnedSceneIds)
                    CSSegmentWorldCard(group: group, isEarned: earned, isCenter: isCenter)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Spacer()
                CSEmptyStateView(
                    icon: .channelSegments,
                    title: "暂无匹配的赛段世界",
                    subtitle: "切换地形筛选条件以浏览全部官方 3D 世界。"
                )
                .padding(28)
                Spacer()
            }

            if let activeGroup {
                worldFocusDock(group: activeGroup, groups: groups, activeIndex: safeIdx, isCompact: isCompact)
                    .padding(.leading, isCompact ? 14 : 20)
                    .padding(.trailing, isCompact ? 14 : 112)
                    .padding(.bottom, max(14, bottomSafeInset + 8))
            }
        }
        .clipped()
    }

    private func worldFocusDock(group: SceneGroup, groups: [SceneGroup], activeIndex: Int, isCompact: Bool) -> some View {
        let accent = Color(csHex: group.accentHex)
        let badge = SceneVisualRegistry.badgeMedia(for: group.sceneId)
        let earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds: earnedSceneIds)
        let seg = group.defaultSegment

        return VStack(alignment: .leading, spacing: 0) {
            Rectangle()
                .fill(accent)
                .frame(height: 3)

            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .center, spacing: 12) {
                    if group.packSource == .demo || group.packSource == .local {
                        OpenPackGeometricBadgeCrest(
                            climbLabel: group.climbCategoryLabel,
                            accentColor: accent,
                            earned: true,
                            size: 44
                        )
                    } else {
                        DesignV2AssetImage(subpath: badge.cardWebpSubpath, contentMode: .fit, grayscale: !earned)
                            .frame(width: 44, height: 44)
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text(group.fullName)
                                .csFont(.editorialDisplay(18))
                                .foregroundStyle(palette.ink)
                            if let spec = SceneWeatherCatalog.spec(forWorldId: group.sceneId),
                               spec.options.count >= 2,
                               let resolvedOpt = SceneWeatherCatalog.resolvedOption(
                                   forWorldId: group.sceneId,
                                   preferences: atmospherePreferences
                               ) {
                                let hasSaved = atmospherePreferences[spec.worldId] != nil
                                let targetOpt = hasSaved
                                    ? resolvedOpt
                                    : (spec.options.first(where: { $0.id == spec.highlightOptionId }) ?? resolvedOpt)
                                let tone = SceneAtmosphereToneStyle.accentColor(targetOpt.accentTone, isDark: colorScheme == .dark)
                                Button {
                                    onPersistAtmosphere?(spec.worldId, targetOpt.id)
                                    openDetail(group)
                                } label: {
                                    HStack(spacing: 4) {
                                        AtmosphereVectorIcon(iconId: targetOpt.iconId, size: 12, color: tone)
                                        Text(
                                            hasSaved
                                                ? "上次：\(resolvedOpt.labelZh) · \(spec.options.count) 种可选"
                                                : "\(targetOpt.labelZh) · \(spec.options.count) 种可选"
                                        )
                                        .csFont(.ui(11, weight: .bold))
                                        .foregroundStyle(tone)
                                        .lineLimit(1)
                                    }
                                    .padding(.horizontal, 9)
                                    .frame(height: 24)
                                    .background(palette.subtle)
                                    .clipShape(Capsule())
                                    .overlay(Capsule().stroke(tone.opacity(0.34), lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            }
                            Text("\(group.region) · \(group.biome)")
                                .csFont(.ui(11.5, weight: .medium))
                                .foregroundStyle(palette.ink2)
                        }
                        Text(group.description)
                            .csFont(.ui(12, weight: .medium))
                            .foregroundStyle(palette.ink2)
                            .lineLimit(2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if !isCompact {
                        HStack(spacing: 14) {
                            dockMetric(label: "距离", value: String(format: "%.1f km", seg.distanceMeters / 1000.0))
                            dockMetric(label: "爬升", value: "+\(Int(seg.elevationGainMeters.rounded()))m")
                            dockMetric(label: "难度", value: group.climbCategoryLabel)
                            dockMetric(label: "预估", value: SegmentsCatalogModel.formatEstimatedLoad(seg.estimatedLoad))
                        }
                    }

                    CSButton(
                        title: "赛段详情",
                        trailingIcon: .arrowRight,
                        variant: .primary,
                        size: .compact
                    ) {
                        openDetail(group)
                    }
                }

                HStack(spacing: 6) {
                    ForEach(Array(groups.enumerated()), id: \.element.id) { idx, g in
                        Button {
                            withAnimation(.spring(response: 0.30, dampingFraction: 0.82)) {
                                activeSpatialIndex = idx
                            }
                        } label: {
                            Capsule()
                                .fill(idx == activeIndex ? Color(csHex: g.accentHex) : palette.borderStrong)
                                .frame(width: idx == activeIndex ? 20 : 7, height: 6)
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer()
                    let isDemoCatalog = groups.allSatisfy { $0.packSource == .demo || $0.packSource == .local }
                    Text("\(activeIndex + 1) / \(groups.count) \(isDemoCatalog ? "个开放示范世界" : "大官方世界")")
                        .csFont(.metric(10.5, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                }
            }
            .padding(14)
        }
        .csCardSurface(.glass, radius: CycleStopRadii.lg)
        .csShadow(.md)
    }

    private func dockMetric(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .csFont(.ui(10.5, weight: .medium))
                .foregroundStyle(palette.ink3)
            Text(value)
                .csFont(.metric(13, weight: .bold))
                .foregroundStyle(palette.ink)
        }
    }

    // MARK: - L1 Filterable List View

    private func l1ListView(isCompact: Bool) -> some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 12), count: isCompact ? 1 : 3)

        return VStack(spacing: 8) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    CycleStopIcon(.search, size: 14, color: palette.ink3)
                    TextField("搜索赛段、地区或地貌…", text: $searchQuery)
                        .csFont(.ui(13, weight: .medium))
                        .foregroundStyle(palette.ink)
                }
                .padding(.horizontal, 12)
                .frame(maxWidth: 240, minHeight: 34)
                .background(palette.inputBg)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(palette.border, lineWidth: 1))

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(SegmentDistanceFilter.allCases, id: \.self) { df in
                            CSFilterChip(title: df.labelZh, isSelected: distanceFilter == df) {
                                distanceFilter = df
                            }
                        }

                        CSFilterChip(title: "均坡 ≥5%", isSelected: steepOnly) {
                            steepOnly.toggle()
                        }
                    }
                }
            }
            .padding(.horizontal, isCompact ? 14 : 18)

            Rectangle().fill(palette.divider).frame(height: 1)

            if filteredGroups.isEmpty {
                Spacer()
                CSEmptyStateView(
                    icon: .search,
                    title: "没有匹配的赛段",
                    subtitle: "尝试放宽距离、坡度或关键词筛选条件。",
                    actionTitle: "重置筛选"
                ) {
                    terrainFilter = .all
                    distanceFilter = .all
                    steepOnly = false
                    searchQuery = ""
                }
                .padding(28)
                Spacer()
            } else {
                ScrollView {
                    LazyVGrid(columns: cols, spacing: 12) {
                        ForEach(filteredGroups) { group in
                            let earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds: earnedSceneIds)
                            Button { openDetail(group) } label: {
                                CSSegmentWorldCard(group: group, isEarned: earned, isCenter: false)
                                    .frame(height: 218)
                            }
                            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.98))
                        }
                    }
                    .padding(.horizontal, isCompact ? 14 : 18)
                    .padding(.vertical, 10)
                    .padding(.bottom, max(76, bottomSafeInset + 56))
                }
            }
        }
    }

    // MARK: - L2 Dual-Column World Detail Stage (with 2D Minimap + Scrub HUD `CSSegmentTelemetryStage`)

    private func l2WorldDetailView(group: SceneGroup, viewportSize: CGSize, isCompact: Bool) -> some View {
        let selectedRoute = group.segments.first { $0.segmentId == activeDetailSegmentId } ?? group.defaultSegment
        let badge = SceneVisualRegistry.badgeMedia(for: group.sceneId)
        let earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds: earnedSceneIds)
        let bestTime = SegmentsCatalogModel.resolveBestTimeLabel(route: selectedRoute, localRecords: localRecords)
        let groupIdx = sceneGroups.firstIndex { $0.sceneId == group.sceneId } ?? 0
        let layout = ViewportLayoutMath.resolveSegmentDetailLayout(
            viewportWidth: Double(viewportSize.width),
            viewportHeight: Double(viewportSize.height),
            bottomSafeInset: Double(bottomSafeInset),
            segmentCount: group.segments.count
        )
        let hasAttribution = (selectedRoute.attribution ?? group.attribution) != nil
        let effectiveStageHeight: CGFloat = hasAttribution
            ? min(CGFloat(layout.telemetryStageHeight), attributionExpanded ? 168 : 210)
            : CGFloat(layout.telemetryStageHeight)
        let effectiveSpacing: CGFloat = hasAttribution ? min(CGFloat(layout.sectionSpacing), 12) : CGFloat(layout.sectionSpacing)
        let effectiveTopPadding: CGFloat = hasAttribution ? 16 : CGFloat(layout.topPadding)
        let effectiveBottomPadding: CGFloat = hasAttribution ? max(20, bottomSafeInset + 16) : CGFloat(layout.bottomPadding)

        return ScrollView {
            Group {
                if isCompact {
                    VStack(spacing: effectiveSpacing) {
                        l2LeftColumn(
                            group: group,
                            selectedRoute: selectedRoute,
                            groupIdx: groupIdx,
                            posterHeight: CGFloat(min(layout.posterHeight, 210)),
                            sectionSpacing: effectiveSpacing
                        )
                        l2RightColumn(
                            group: group,
                            route: selectedRoute,
                            badge: badge,
                            earned: earned,
                            bestTime: bestTime,
                            telemetryStageHeight: min(effectiveStageHeight, 210),
                            sectionSpacing: effectiveSpacing
                        )
                    }
                } else {
                    HStack(alignment: .top, spacing: 20) {
                        l2LeftColumn(
                            group: group,
                            selectedRoute: selectedRoute,
                            groupIdx: groupIdx,
                            posterHeight: CGFloat(layout.posterHeight),
                            sectionSpacing: effectiveSpacing
                        )
                        .frame(width: CGFloat(layout.leftColumnWidth))
                        l2RightColumn(
                            group: group,
                            route: selectedRoute,
                            badge: badge,
                            earned: earned,
                            bestTime: bestTime,
                            telemetryStageHeight: effectiveStageHeight,
                            sectionSpacing: effectiveSpacing
                        )
                        .frame(maxWidth: .infinity)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, effectiveTopPadding)
            .padding(.bottom, effectiveBottomPadding)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(
            GeometryReader { cGeo in
                Color.clear
                    .onAppear { detailContainerFrame = cGeo.frame(in: .global) }
                    .onChange(of: cGeo.size) { _, _ in detailContainerFrame = cGeo.frame(in: .global) }
            }
        )
    }

    private func l2LeftColumn(
        group: SceneGroup,
        selectedRoute: CatalogRoute,
        groupIdx: Int,
        posterHeight: CGFloat,
        sectionSpacing: CGFloat
    ) -> some View {
        VStack(alignment: .leading, spacing: max(12, sectionSpacing - 2)) {
            HStack {
                CSButton(
                    title: "赛段广场",
                    icon: .chevronLeft,
                    variant: .secondary,
                    size: .compact
                ) {
                    withAnimation(.easeInOut(duration: 0.2)) { activeDetailSceneId = nil }
                }

                Spacer()

                HStack(spacing: 6) {
                    CSIconButton(
                        icon: .chevronLeft,
                        accessibilityLabel: "上一个世界",
                        iconSize: 15,
                        visualSize: 34,
                        surface: .workbenchGlass
                    ) {
                        let prev = sceneGroups[(groupIdx - 1 + sceneGroups.count) % sceneGroups.count]
                        openDetail(prev)
                    }
                    CSIconButton(
                        icon: .chevronRight,
                        accessibilityLabel: "下一个世界",
                        iconSize: 15,
                        visualSize: 34,
                        surface: .workbenchGlass
                    ) {
                        let next = sceneGroups[(groupIdx + 1) % sceneGroups.count]
                        openDetail(next)
                    }
                }
            }

            let detailSpec = SceneWeatherCatalog.spec(forWorldId: group.sceneId)
            let detailActiveAtmosphere = SceneWeatherCatalog.resolvedOption(
                forWorldId: group.sceneId,
                preferences: atmospherePreferences
            )
            let hasMultiAtmosphere = (detailSpec?.options.count ?? 0) >= 2
            let adjustedPosterHeight = hasMultiAtmosphere ? max(142, posterHeight - 10) : posterHeight

            // World Poster (uses pack's own preview.png in demo/open-pack mode; Design v2 art in official mode)
            ZStack(alignment: .bottomLeading) {
                if group.previewImageURL != nil || group.packSource == .demo || group.packSource == .local {
                    OpenPackLocalPreviewImage(fileURL: group.previewImageURL, accentColor: Color(csHex: group.accentHex))
                        .frame(height: adjustedPosterHeight)
                        .clipped()
                } else {
                    DesignV2AssetImage(subpath: SceneVisualRegistry.sceneArtSubpath(for: group.sceneId))
                        .frame(height: adjustedPosterHeight)
                        .clipped()
                }
                if let activeOpt = detailActiveAtmosphere, hasMultiAtmosphere {
                    SceneAtmosphereToneStyle.posterMoodVeil(for: activeOpt)
                        .animation(.easeOut(duration: 0.24), value: activeOpt.id)
                }
                LinearGradient(colors: [.clear, palette.overlay], startPoint: .center, endPoint: .bottom)
                VStack(alignment: .leading, spacing: 3) {
                    if let activeOpt = detailActiveAtmosphere, hasMultiAtmosphere {
                        HStack {
                            Spacer()
                            let tone = SceneAtmosphereToneStyle.accentColor(activeOpt.accentTone, isDark: true, cockpit: true)
                            HStack(spacing: 4) {
                                AtmosphereVectorIcon(iconId: activeOpt.iconId, size: 12, color: tone)
                                Text(activeOpt.labelZh)
                                    .csFont(.ui(11, weight: .bold))
                                    .foregroundStyle(tone)
                            }
                            .padding(.horizontal, 9)
                            .frame(height: 24)
                            .background(Color(red: 14 / 255, green: 20 / 255, blue: 32 / 255).opacity(0.84))
                            .clipShape(Capsule())
                            .overlay(Capsule().stroke(tone.opacity(0.5), lineWidth: 1))
                        }
                    }
                    Spacer(minLength: 0)
                    Text(group.fullName)
                        .csFont(.editorialDisplay(20))
                        .foregroundStyle(palette.anchorInk)
                    Text(
                        hasMultiAtmosphere && !(detailActiveAtmosphere?.captionZh.isEmpty ?? true)
                            ? (detailActiveAtmosphere?.captionZh ?? group.tagline)
                            : group.tagline
                    )
                    .csFont(.ui(11.5, weight: .medium))
                    .foregroundStyle(palette.anchorMuted)
                    .lineLimit(1)
                }
                .padding(14)
            }
            .frame(height: adjustedPosterHeight)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))

            if let detailSpec, detailSpec.options.count >= 2 {
                SceneAtmospherePicker(
                    spec: detailSpec,
                    selectedId: detailActiveAtmosphere?.id,
                    variant: .compact,
                    isLowQuality: isLowQuality,
                    showMemoryHint: true
                ) { option in
                    onPersistAtmosphere?(detailSpec.worldId, option.id)
                }
                .padding(10)
                .csCardSurface(.solid, radius: CycleStopRadii.md)
            }

            Text("包含赛段（\(group.segments.count) 条）")
                .csFont(.ui(12, weight: .bold))
                .foregroundStyle(palette.ink2)

            VStack(spacing: 8) {
                ForEach(group.segments) { seg in
                    let selected = seg.segmentId == selectedRoute.segmentId
                    Button {
                        activeDetailSegmentId = seg.segmentId
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(seg.title)
                                    .csFont(.ui(13.5, weight: .bold))
                                    .foregroundStyle(palette.ink)
                                Text(String(format: "%.1f km · +%dm · 均坡 %.1f%%", seg.distanceMeters / 1000.0, Int(seg.elevationGainMeters.rounded()), seg.avgGradePct))
                                    .csFont(.metric(11, weight: .medium))
                                    .foregroundStyle(palette.ink2)
                            }
                            Spacer()
                            CSLoadBadge(load: seg.estimatedLoad)
                        }
                        .padding(12)
                        .background(selected ? palette.redSoft : palette.card)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.md)
                                .stroke(selected ? palette.redBorder : palette.border, lineWidth: selected ? 1.4 : 1)
                        )
                    }
                    .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
                }
            }
        }
    }

    private func l2RightColumn(
        group: SceneGroup,
        route: CatalogRoute,
        badge: SceneBadgeMedia,
        earned: Bool,
        bestTime: String,
        telemetryStageHeight: CGFloat,
        sectionSpacing: CGFloat
    ) -> some View {
        VStack(alignment: .leading, spacing: sectionSpacing) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        CSBadge(text: route.climbCategoryLabel, tone: .anchor, fontSize: 11)
                        if let detailSpec = SceneWeatherCatalog.spec(forWorldId: group.sceneId),
                           detailSpec.options.count >= 2 {
                            SceneAtmospherePicker(
                                spec: detailSpec,
                                selectedId: SceneWeatherCatalog.resolvedOption(
                                    forWorldId: group.sceneId,
                                    preferences: atmospherePreferences
                                )?.id,
                                variant: .readonlyBadge
                            )
                        }
                        CSBadge(text: "最佳 \(bestTime)", tone: .neutral, fontSize: 11)
                        if !group.keyClimbHighlight.isEmpty {
                            Text(group.keyClimbHighlight)
                                .csFont(.ui(11.5, weight: .bold))
                                .foregroundStyle(palette.red)
                                .lineLimit(1)
                        }
                    }

                    Text(route.title)
                        .csFont(.editorialDisplay(26))
                        .foregroundStyle(palette.ink)

                    Text(route.description.isEmpty ? group.description : route.description)
                        .csFont(.ui(13, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .lineLimit(2)

                    if route.totalTrackMeters > route.distanceMeters + 10.0 {
                        let leadInM = Int(max(0, route.segmentStartMeters).rounded())
                        let bufferM = Int(max(0, route.totalTrackMeters - route.segmentEndMeters).rounded())
                        Text(
                            String(
                                format: "计时段 %.1f km（含 %d m 引道与 %d m 缓冲段，全程共 %.2f km）",
                                route.distanceMeters / 1000.0,
                                leadInM,
                                bufferM,
                                route.totalTrackMeters / 1000.0
                            )
                        )
                        .csFont(.metric(11, weight: .semibold))
                        .foregroundStyle(palette.ink3)
                        .lineLimit(1)
                    }
                }
                Spacer()
                if group.packSource == .demo || group.packSource == .local {
                    OpenPackGeometricBadgeCrest(
                        climbLabel: route.climbCategoryLabel,
                        accentColor: Color(csHex: group.accentHex),
                        earned: true,
                        size: 56
                    )
                } else {
                    DesignV2AssetImage(subpath: badge.medalWebpSubpath, contentMode: .fit, grayscale: !earned)
                        .frame(width: 60, height: 60)
                        .rotationEffect(.degrees(-6))
                }
            }

            // Interactive 2D Minimap + Elevation Scrub + 4-Col HUD (scales cleanly within [168, 340]pt)
            CSSegmentTelemetryStage(route: route, stageHeight: telemetryStageHeight)

            if let attribution = route.attribution ?? group.attribution {
                OpenPackCollapsibleAttributionDisclosure(
                    attribution: attribution,
                    packId: route.packSelectionKey?.id ?? group.packSelectionKey?.id,
                    version: route.packSelectionKey?.version ?? group.packSelectionKey?.version,
                    digest: route.packSelectionKey?.digest ?? group.packSelectionKey?.digest,
                    isActive: true,
                    expandedMaxHeight: 152,
                    isExpanded: $attributionExpanded
                )
            }

            // 5-Tier ClimbPro Grade Legend
            HStack(spacing: 10) {
                ForEach(SegmentsCatalogModel.fiveTierGradeLegend) { tier in
                    HStack(spacing: 4) {
                        RoundedRectangle(cornerRadius: 2)
                            .fill(Color(csHex: tier.colorHex))
                            .frame(width: 10, height: 6)
                        Text(tier.label)
                            .csFont(.metric(10.5, weight: .medium))
                            .foregroundStyle(palette.ink2)
                    }
                }
                Spacer()
            }

            // Bottom 5-Metric Bar + Crimson Launch CTA (guaranteed visible on 1180x820 both collapsed & expanded)
            let hasBuffer = route.totalTrackMeters > route.distanceMeters + 10.0
            HStack(spacing: 14) {
                dockMetric(
                    label: hasBuffer ? "计时段" : "总距离",
                    value: String(format: "%.1f km", route.distanceMeters / 1000.0)
                )
                dockMetric(label: "总爬升", value: "+\(Int(route.elevationGainMeters.rounded()))m")
                dockMetric(label: "平均坡度", value: String(format: "%.1f%%", route.avgGradePct))
                dockMetric(label: "最大坡度", value: String(format: "%.1f%%", route.maxGradePct))
                dockMetric(label: "预估训练量", value: SegmentsCatalogModel.formatEstimatedLoad(route.estimatedLoad))

                Spacer()

                if let onRoamSegment {
                    CSButton(
                        title: "3D 漫游",
                        icon: .sparkles,
                        variant: .secondary,
                        size: .regular
                    ) {
                        onRoamSegment(group, route.segmentId)
                    }
                }

                CSButton(
                    title: "发车准备",
                    trailingIcon: .arrowRight,
                    variant: .primary,
                    size: .regular
                ) {
                    onLaunchSegment(group, route.segmentId)
                }
            }
            .padding(14)
            .csCardSurface(.solid, radius: CycleStopRadii.lg)
            .background(
                GeometryReader { bGeo in
                    Color.clear
                        .onAppear {
                            onMeasuredDetailLaunchBar?(bGeo.frame(in: .global), detailContainerFrame)
                        }
                        .onChange(of: attributionExpanded) { _, _ in
                            onMeasuredDetailLaunchBar?(bGeo.frame(in: .global), detailContainerFrame)
                        }
                        .onChange(of: bGeo.frame(in: .global)) { _, next in
                            onMeasuredDetailLaunchBar?(next, detailContainerFrame)
                        }
                }
            )
        }
    }

    // MARK: - Helpers

    private func openDetail(_ group: SceneGroup) {
        withAnimation(.easeInOut(duration: 0.2)) {
            activeDetailSceneId = group.sceneId
            activeDetailSegmentId = group.defaultSegment.segmentId
            attributionExpanded = false
        }
    }
}
