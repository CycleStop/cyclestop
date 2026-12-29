import CycleStopCore
import SwiftUI

/// Native Tier A Channel 2 · 「课程广场」 (Reassembled 1:1 on C1+C2 Unified Component Library):
/// - Spatial Mode: `CSSpatialArcGallery` + `CSChronometerDialBackdrop` + Always-Dark `CSCoursePosterCard`
///   + bottom-left `CSBounceCardFan` (dark charcoal special tracks) + bottom-center `CSPlazaFocusDock` (5-tile V1–V5 ladder)
///   + bottom-right `CSBounceCardFan` (warm light curated collections).
/// - Multi-Filter List & Layer 2 PocketDeck: unified `CSSegmentedControl`, `CSFilterChip`, `CSBadge`, `CSLoadBadge`, `CSEmptyStateView`, `CycleStopIcon`, and `CSFont`.
struct CoursesScreen: View {
    let snapshot: PlazaCatalogSnapshot
    let isLoadingCatalog: Bool
    let isSyncingOfficial: Bool
    let officialSyncNote: String?
    let favoriteIds: Set<String>
    let effectiveFtpWatts: Int
    let isAuthenticated: Bool
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let todaySnapshot: TodayStatusSnapshot?
    let initialViewMode: PlazaViewMode
    let onToggleFavorite: (String) -> Void
    let onSelectWorkout: (CatalogWorkout) -> Void
    let onSyncOfficialCatalog: () -> Void
    let onOpenPulseSheet: () -> Void
    let onOpenDevicesSheet: () -> Void
    let onOverlayStateChanged: (Bool) -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.csBottomSafeInset) private var bottomSafeInset
    @State private var viewMode: PlazaViewMode
    @State private var activeCoreIndex: Int = 2 // Centered on 甜区 matching Desktop/Android
    @State private var activeDeck: ActiveDeckSelection?
    @State private var filter = WorkoutFilter()
    @State private var leftPoppedFanId: String?
    @State private var rightPoppedFanId: String?

    private struct ActiveDeckSelection: Equatable {
        let id: String
        let title: String
        let accentHex: UInt32
        let workouts: [PlazaWorkout]
    }

    init(
        snapshot: PlazaCatalogSnapshot,
        isLoadingCatalog: Bool,
        isSyncingOfficial: Bool,
        officialSyncNote: String?,
        favoriteIds: Set<String>,
        effectiveFtpWatts: Int,
        isAuthenticated: Bool,
        trainerConnected: Bool,
        hrConnected: Bool,
        isFakeTrainerActive: Bool,
        todaySnapshot: TodayStatusSnapshot?,
        initialViewMode: PlazaViewMode = .spatial,
        onToggleFavorite: @escaping (String) -> Void,
        onSelectWorkout: @escaping (CatalogWorkout) -> Void,
        onSyncOfficialCatalog: @escaping () -> Void,
        onOpenPulseSheet: @escaping () -> Void,
        onOpenDevicesSheet: @escaping () -> Void,
        onOverlayStateChanged: @escaping (Bool) -> Void
    ) {
        self.snapshot = snapshot
        self.isLoadingCatalog = isLoadingCatalog
        self.isSyncingOfficial = isSyncingOfficial
        self.officialSyncNote = officialSyncNote
        self.favoriteIds = favoriteIds
        self.effectiveFtpWatts = effectiveFtpWatts
        self.isAuthenticated = isAuthenticated
        self.trainerConnected = trainerConnected
        self.hrConnected = hrConnected
        self.isFakeTrainerActive = isFakeTrainerActive
        self.todaySnapshot = todaySnapshot
        self.initialViewMode = initialViewMode
        self.onToggleFavorite = onToggleFavorite
        self.onSelectWorkout = onSelectWorkout
        self.onSyncOfficialCatalog = onSyncOfficialCatalog
        self.onOpenPulseSheet = onOpenPulseSheet
        self.onOpenDevicesSheet = onOpenDevicesSheet
        self.onOverlayStateChanged = onOverlayStateChanged
        _viewMode = State(initialValue: initialViewMode)
    }

    private var coreItems: [PlazaThemeItem] { snapshot.coreItems }

    private var safeCoreIndex: Int {
        guard !coreItems.isEmpty else { return 0 }
        return min(max(activeCoreIndex, 0), coreItems.count - 1)
    }

    private var activeTheme: PlazaThemeItem? {
        guard !coreItems.isEmpty else { return nil }
        return coreItems[safeCoreIndex]
    }

    private var filteredListWorkouts: [PlazaWorkout] {
        snapshot.plazaWorkouts.filter { filter.matches($0) }
    }

    private var leftBounceItems: [CSBounceFanItem] {
        snapshot.leftBounceItems.map {
            CSBounceFanItem(id: $0.id, num: $0.num, title: $0.name, count: $0.count, accentHex: $0.accentHex)
        }
    }

    private var rightBounceItems: [CSBounceFanItem] {
        snapshot.rightBounceItems.map {
            CSBounceFanItem(id: $0.id, num: $0.num, title: $0.shortName, count: $0.count, accentHex: $0.accentHex)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let isCompact = geo.size.width < 680

            VStack(spacing: 0) {
                topBar(isCompact: isCompact)

                if let deck = activeDeck {
                    layer2DeckView(deck: deck, isCompact: isCompact)
                        .transition(.opacity)
                } else if viewMode == .spatial {
                    spatialGalleryView(size: geo.size, isCompact: isCompact)
                } else {
                    multiFilterListView(isCompact: isCompact)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(palette.bg)
            .clipped()
        }
        .onChange(of: activeDeck) { _, next in
            onOverlayStateChanged(next != nil)
        }
        .onDisappear {
            onOverlayStateChanged(false)
        }
    }

    // MARK: - Top Bar

    private func topBar(isCompact: Bool) -> some View {
        HStack(spacing: 10) {
            CSSegmentedControl(
                options: [
                    CSSegmentedOption(value: PlazaViewMode.spatial, title: "空间探索", icon: .sparkles),
                    CSSegmentedOption(value: PlazaViewMode.list, title: "多维筛选", icon: .sliders)
                ],
                selection: Binding(
                    get: { viewMode },
                    set: { next in
                        withAnimation(.easeInOut(duration: 0.2)) {
                            activeDeck = nil
                            viewMode = next
                        }
                    }
                ),
                style: .workbenchPill
            )

            // Official catalog count & manual cloud sync pill
            Button(action: onSyncOfficialCatalog) {
                HStack(spacing: 6) {
                    if isSyncingOfficial || isLoadingCatalog {
                        ProgressView().scaleEffect(0.72)
                    } else {
                        CycleStopIcon(.refresh, size: 12.5, color: palette.ink2)
                    }
                    Text("官方课程 · \(snapshot.workoutCount) 门")
                        .csFont(.metric(11.5, weight: .bold))
                        .foregroundStyle(palette.ink)
                }
                .padding(.horizontal, 11)
                .frame(height: 32)
                .background(palette.card)
                .clipShape(Capsule())
                .overlay(Capsule().stroke(palette.borderStrong, lineWidth: 1))
            }
            .buttonStyle(CSPressableButtonStyle())

            if let note = officialSyncNote, !note.isEmpty, !isCompact {
                Text(note)
                    .csFont(.ui(11.5, weight: .medium))
                    .foregroundStyle(palette.ink3)
                    .lineLimit(1)
            }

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
        .padding(.horizontal, isCompact ? 14 : 20)
        .padding(.vertical, 8)
    }

    // MARK: - Spatial 3D Arc Gallery (Dark Poster Cards + Dual Bounce Fans + Focus Dock)

    private func spatialGalleryView(size: CGSize, isCompact: Bool) -> some View {
        let cardW: CGFloat = isCompact ? min(size.width * 0.66, 224) : 232
        let cardH: CGFloat = isCompact ? 268 : 290
        let stepX: CGFloat = isCompact ? 186 : 212

        return VStack(spacing: 8) {
            if !coreItems.isEmpty {
                CSSpatialArcGallery(
                    items: coreItems,
                    activeIndex: $activeCoreIndex,
                    cardWidth: cardW,
                    cardHeight: cardH,
                    horizontalStep: stepX,
                    showArrows: true,
                    accentColor: { Color(csHex: $0.accentHex) },
                    onTapActiveItem: { theme in
                        openThemeDeck(theme)
                    }
                ) { theme, isCenter, _ in
                    let ladderCount = snapshot.ladderByThemeId[theme.id]?.ladder.count ?? 5
                    CSCoursePosterCard(
                        theme: theme,
                        isCenter: isCenter,
                        ladderCount: max(1, ladderCount)
                    )
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Spacer()
                CSEmptyStateView(
                    icon: .channelCourses,
                    title: "正在加载官方课程库",
                    subtitle: "正在预热本地与云端课程目录，请稍候。"
                )
                .padding(.horizontal, 28)
                Spacer()
            }

            // Bottom 3-Column Plaza Dock: Left Dark Fan | Center V1–V5 Focus Dock | Right Light Fan
            if isCompact {
                if let theme = activeTheme {
                    CSPlazaFocusDock(
                        theme: theme,
                        ladder: snapshot.ladderByThemeId[theme.id],
                        totalThemes: coreItems.count,
                        activeThemeIndex: safeCoreIndex,
                        onSelectThemeIndex: { idx in
                            withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) {
                                activeCoreIndex = idx
                            }
                        },
                        onOpenDeck: { openThemeDeck(theme) },
                        onSelectWorkout: onSelectWorkout
                    )
                    .padding(.horizontal, 14)
                    .padding(.bottom, max(12, bottomSafeInset + 8))
                }
            } else {
                HStack(alignment: .bottom, spacing: 14) {
                    if !leftBounceItems.isEmpty {
                        CSBounceCardFan(
                            items: leftBounceItems,
                            style: .darkSpecial,
                            sectionLabel: "专项系列",
                            poppedId: $leftPoppedFanId
                        ) { item in
                            if let t = snapshot.themeById[item.id] {
                                openThemeDeck(t)
                            }
                        }
                    }

                    if let theme = activeTheme {
                        CSPlazaFocusDock(
                            theme: theme,
                            ladder: snapshot.ladderByThemeId[theme.id],
                            totalThemes: coreItems.count,
                            activeThemeIndex: safeCoreIndex,
                            onSelectThemeIndex: { idx in
                                withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) {
                                    activeCoreIndex = idx
                                }
                            },
                            onOpenDeck: { openThemeDeck(theme) },
                            onSelectWorkout: onSelectWorkout
                        )
                        .frame(maxWidth: 460)
                    }

                    if !rightBounceItems.isEmpty {
                        CSBounceCardFan(
                            items: rightBounceItems,
                            style: .lightCollection,
                            sectionLabel: "精选合集",
                            poppedId: $rightPoppedFanId
                        ) { item in
                            if let col = snapshot.collectionById[item.id] {
                                openCollectionDeck(col)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.leading, 18)
                .padding(.trailing, 112)
                .padding(.bottom, max(14, bottomSafeInset + 8))
            }
        }
        .clipped()
    }

    // MARK: - Layer 2 PocketDeck View

    private func layer2DeckView(deck: ActiveDeckSelection, isCompact: Bool) -> some View {
        let accent = Color(csHex: deck.accentHex)
        let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: isCompact ? 1 : 2)

        return VStack(spacing: 0) {
            HStack(spacing: 10) {
                CSButton(
                    title: "返回广场",
                    icon: .chevronLeft,
                    variant: .secondary,
                    size: .compact
                ) {
                    withAnimation(.easeInOut(duration: 0.2)) { activeDeck = nil }
                }

                Circle().fill(accent).frame(width: 8, height: 8)
                Text(deck.title)
                    .csFont(.editorialDisplay(20))
                    .foregroundStyle(palette.ink)
                CSBadge(text: "\(deck.workouts.count) 门课程", tone: .neutral)
                Spacer()
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 10)

            Rectangle().fill(palette.divider).frame(height: 1)

            if deck.workouts.isEmpty {
                Spacer()
                CSEmptyStateView(
                    icon: .channelCourses,
                    title: "该系列暂未同步到离线缓存",
                    subtitle: "登录后自动同步全部 245 门云端官方课程，或先切换多维列表查看已缓存课程。",
                    actionTitle: "查看全部课程"
                ) {
                    activeDeck = nil
                    viewMode = .list
                }
                .padding(28)
                Spacer()
            } else {
                ScrollView {
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(deck.workouts) { wk in
                            workoutCard(wk)
                        }
                    }
                    .padding(20)
                    .padding(.bottom, max(64, bottomSafeInset + 48))
                }
            }
        }
    }

    // MARK: - Multi-Filter List View

    private func multiFilterListView(isCompact: Bool) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: isCompact ? 1 : 2)

        return VStack(spacing: 10) {
            VStack(spacing: 8) {
                HStack(spacing: 10) {
                    HStack(spacing: 8) {
                        CycleStopIcon(.search, size: 14.5, color: palette.ink3)
                        TextField("搜索课程名称、训练结构…", text: $filter.query)
                            .csFont(.ui(13.5, weight: .medium))
                            .foregroundStyle(palette.ink)
                        if !filter.query.isEmpty {
                            Button { filter.query = "" } label: {
                                CycleStopIcon(.close, size: 12, color: palette.ink3)
                                    .frame(width: 24, height: 24)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .background(palette.inputBg)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                    .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.border, lineWidth: 1))

                    ForEach(WorkoutFilter.DurationBucket.allCases, id: \.self) { bucket in
                        CSFilterChip(
                            title: bucket.labelZh,
                            isSelected: filter.durationBucket == bucket
                        ) {
                            filter.durationBucket = bucket
                        }
                    }
                }

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        CSFilterChip(title: "全部系列", isSelected: filter.sectionId == nil) {
                            filter.sectionId = nil
                        }
                        ForEach(CoursePlazaModel.themes.prefix(8)) { theme in
                            CSFilterChip(title: theme.name, isSelected: filter.sectionId == theme.id) {
                                filter.sectionId = (filter.sectionId == theme.id) ? nil : theme.id
                            }
                        }

                        Rectangle().fill(palette.divider).frame(width: 1, height: 18).padding(.horizontal, 4)

                        CSFilterChip(title: "ERG", isSelected: filter.trainerMode == "erg") {
                            filter.trainerMode = (filter.trainerMode == "erg") ? nil : "erg"
                        }
                        CSFilterChip(title: "FreeRide", isSelected: filter.trainerMode == "free_ride") {
                            filter.trainerMode = (filter.trainerMode == "free_ride") ? nil : "free_ride"
                        }

                        Rectangle().fill(palette.divider).frame(width: 1, height: 18).padding(.horizontal, 4)

                        ForEach(1...6, id: \.self) { z in
                            CSFilterChip(title: "Z\(z)", isSelected: filter.intensityZone == z) {
                                filter.intensityZone = (filter.intensityZone == z) ? nil : z
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, isCompact ? 14 : 20)

            Rectangle().fill(palette.divider).frame(height: 1)

            if filteredListWorkouts.isEmpty {
                Spacer()
                CSEmptyStateView(
                    icon: .search,
                    title: "没有匹配当前筛选条件的课程",
                    subtitle: "尝试放宽时长、强度区间或搜索关键词。",
                    actionTitle: "重置筛选条件"
                ) {
                    filter = WorkoutFilter()
                }
                .padding(28)
                Spacer()
            } else {
                ScrollView {
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(filteredListWorkouts) { wk in
                            workoutCard(wk)
                        }
                    }
                    .padding(.horizontal, isCompact ? 14 : 20)
                    .padding(.vertical, 10)
                    .padding(.bottom, max(76, bottomSafeInset + 56))
                }
            }
        }
    }

    private func workoutCard(_ wk: PlazaWorkout) -> some View {
        let mins = max(1, wk.durationSeconds / 60)
        let isFav = favoriteIds.contains(wk.id)
        let modeText = CoursePlazaModel.trainerModeDisplayLabel(wk.recommendedTrainerMode)

        return Button {
            onSelectWorkout(wk.raw)
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            if let tier = wk.goldenTier {
                                CSBadge(text: tier, tone: .crimson, fontSize: 10)
                            }
                            Text(wk.displayName)
                                .csFont(.ui(15, weight: .bold))
                                .foregroundStyle(palette.ink)
                                .lineLimit(1)
                        }
                        Text(wk.keyStructure.isEmpty ? wk.groupLabel : wk.keyStructure)
                            .csFont(.ui(11.5, weight: .medium))
                            .foregroundStyle(palette.ink2)
                            .lineLimit(1)
                    }
                    Spacer()
                    Button {
                        onToggleFavorite(wk.id)
                    } label: {
                        CycleStopIcon(
                            isFav ? .starFilled : .star,
                            size: 16,
                            color: isFav ? palette.warnDot : palette.ink3
                        )
                        .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isFav ? "取消收藏" : "收藏课程")
                }

                PlazaMiniProfileCanvas(steps: wk.steps)
                    .frame(height: 54)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 4)
                    .background(palette.subtle.opacity(0.65))
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))

                HStack(spacing: 10) {
                    Text("\(mins) 分")
                        .csFont(.metric(12.5, weight: .bold))
                        .foregroundStyle(palette.ink)
                    CSLoadBadge(load: wk.loadPoints)
                    Text(String(format: "IF %.2f", wk.intensityFactor))
                        .csFont(.metric(11.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                    Spacer()
                    CSBadge(text: modeText, tone: .neutral, fontSize: 10.5)
                }
            }
            .padding(14)
            .csCardSurface(.solid, radius: CycleStopRadii.lg)
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.99))
    }

    // MARK: - Helpers

    private func openThemeDeck(_ theme: PlazaThemeItem) {
        let items = snapshot.deckWorkoutsByThemeId[theme.id] ?? []
        withAnimation(.easeInOut(duration: 0.2)) {
            activeDeck = ActiveDeckSelection(
                id: theme.id,
                title: "\(theme.num) · \(theme.name)",
                accentHex: theme.accentHex,
                workouts: items
            )
        }
    }

    private func openCollectionDeck(_ col: PlazaCollectionItem) {
        let items = snapshot.plazaWorkouts.filter { $0.collections.contains(col.id) }
        withAnimation(.easeInOut(duration: 0.2)) {
            activeDeck = ActiveDeckSelection(
                id: col.id,
                title: col.name,
                accentHex: col.accentHex,
                workouts: items
            )
        }
    }
}
