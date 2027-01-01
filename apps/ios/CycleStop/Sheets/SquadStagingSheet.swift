import CycleStopCore
import SwiftUI
import UIKit

/// 6-Seat Squad Staging Room (`3×2` adaptive grid) reassembled on `CSSheetHeader`,
/// `CSSquadSeatCard` (with `44pt` `CSStepper`, zero fixed `248pt` height clipping),
/// `CSSegmentedControl`, and `CSButton`.
struct SquadStagingSheet: View {
    @Binding var squadView: SquadViewSnapshot
    @Binding var selectedWeatherId: String?
    var atmospherePreferences: [String: String] = [:]
    var onPersistAtmosphere: ((String, String) -> Void)? = nil
    var isLowQuality: Bool = false
    let riderWeightKg: Double
    let trainerConnected: Bool
    let hrConnected: Bool
    let onOpenDevices: () -> Void
    let onLaunchSquadRide: () -> Void
    let onLeaveRoom: () -> Void

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var copiedRoomCode: Bool = false
    @State private var showLeaveConfirm: Bool = false
    @State private var selectedRideKind: SquadRideKind = .workout

    private var slots: [SquadSlotEntry] {
        SquadStagingMath.buildSixSlotView(members: squadView.members, pacers: squadView.pacers)
    }

    private var isHost: Bool {
        squadView.selfUserId == squadView.hostUserId
    }

    private var weatherSpec: WorldWeatherSpec? {
        SceneWeatherCatalog.spec(forWorldId: squadView.routeId)
    }

    private var effectiveWeatherId: String? {
        SceneWeatherCatalog.resolvedOption(
            forWorldId: squadView.routeId,
            selectedWeatherId: squadView.sceneAtmosphereId ?? selectedWeatherId,
            preferences: atmospherePreferences
        )?.id
    }

    var body: some View {
        let cols = horizontalSizeClass == .compact ? 2 : 3
        let gridItems = Array(repeating: GridItem(.flexible(), spacing: 10), count: cols)

        CycleStopBottomSheet(
            maxWidth: 880,
            widthFraction: 0.92,
            maxHeightFraction: 0.90,
            onBeforeDismiss: {
                showLeaveConfirm = true
                return false
            },
            onDismiss: onLeaveRoom
        ) { _, _ in
            VStack(alignment: .leading, spacing: 14) {
                CSSheetHeader(
                    title: "6 席小队候车室",
                    subtitle: "路线：\(squadView.routeLabel) · 已就位 \(squadView.members.count + squadView.pacers.count)/6 席",
                    useEditorialTitle: true,
                    onDismiss: { showLeaveConfirm = true }
                ) {
                    Button {
                        UIPasteboard.general.string = squadView.roomCode
                        copiedRoomCode = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { copiedRoomCode = false }
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .trailing, spacing: 1) {
                                Text("房间口令")
                                    .csFont(.ui(10, weight: .semibold))
                                    .foregroundStyle(palette.anchorMuted)
                                Text(SquadStagingMath.formatRoomCode(squadView.roomCode))
                                    .csFont(.metric(18, weight: .bold))
                                    .foregroundStyle(palette.anchorInk)
                            }
                            CycleStopIcon(
                                copiedRoomCode ? .check : .copy,
                                size: 15,
                                color: copiedRoomCode ? palette.okBright : palette.anchorInk
                            )
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 6)
                        .background(palette.anchor)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
                    }
                    .buttonStyle(CSPressableButtonStyle())
                    .accessibilityLabel("复制 6 位房间口令")
                }

                // Adaptive 3×2 (or 2×3 compact) Six-Seat Grid — no fixed height clipping!
                LazyVGrid(columns: gridItems, spacing: 10) {
                    ForEach(slots) { entry in
                        CSSquadSeatCard(
                            slotIndex: entry.slotIndex,
                            entry: entry,
                            riderWeightKg: riderWeightKg,
                            isHost: isHost,
                            onAdjustPacerWkg: { pacerId, nextWkg in
                                updatePacer(id: pacerId, targetWkg: nextWkg)
                            },
                            onRemovePacer: { pacerId in
                                squadView.pacers.removeAll { $0.id == pacerId }
                            },
                            onAddPacerAtSlot: {
                                let nextWkg = SquadStagingMath.clampPacerWkg(2.5 + Double(squadView.pacers.count) * 0.5)
                                let newPacer = SquadPacerSpec(
                                    id: "pacer-\(entry.slotIndex)-\(UUID().uuidString.prefix(4))",
                                    name: "领骑兔 #\(entry.slotIndex + 1)",
                                    slot: entry.slotIndex,
                                    targetWkg: nextWkg
                                )
                                squadView.pacers.append(newPacer)
                            }
                        )
                    }
                }
                .padding(.horizontal, 20)

                // Footer Controls: Ride Kind + Weather (multi-weather worlds) + Hardware Readiness + Launch CTA
                Group {
                    if horizontalSizeClass == .compact {
                        VStack(spacing: 10) {
                            HStack(spacing: 10) {
                                rideKindControl
                                hardwareStatusButton
                                Spacer(minLength: 0)
                            }
                            if let spec = weatherSpec {
                                stagingWeatherControl(spec: spec)
                            }
                            HStack(spacing: 10) {
                                leaveRoomButton
                                launchSquadButton
                            }
                        }
                    } else {
                        HStack(spacing: 12) {
                            rideKindControl
                            if let spec = weatherSpec {
                                stagingWeatherControl(spec: spec)
                            }
                            hardwareStatusButton
                            Spacer()
                            leaveRoomButton
                            launchSquadButton
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 18)
            }
        }
        .onAppear {
            if let spec = weatherSpec {
                let resolved = SceneWeatherCatalog.resolvedOption(
                    forWorldId: spec.worldId,
                    selectedWeatherId: squadView.sceneAtmosphereId ?? selectedWeatherId,
                    preferences: atmospherePreferences
                )?.id ?? spec.defaultOptionId
                selectedWeatherId = resolved
                if squadView.sceneAtmosphereId == nil {
                    squadView.sceneAtmosphereId = resolved
                }
            } else {
                selectedWeatherId = nil
                squadView.sceneAtmosphereId = nil
            }
        }
        .onChange(of: squadView.routeId) { _, nextRouteId in
            let resolved = SceneWeatherCatalog.resolvedOption(
                forWorldId: nextRouteId,
                selectedWeatherId: squadView.sceneAtmosphereId,
                preferences: atmospherePreferences
            )?.id
            selectedWeatherId = resolved
            squadView.sceneAtmosphereId = resolved
        }
        .alert("确认退出 6 席小队房？", isPresented: $showLeaveConfirm) {
            Button("取消", role: .cancel) {}
            Button("确认退出", role: .destructive) { onLeaveRoom() }
        } message: {
            Text("退出后将释放当前席位并返回主界面。")
        }
    }

    private func updatePacer(id: String, targetWkg: Double) {
        guard let idx = squadView.pacers.firstIndex(where: { $0.id == id }) else { return }
        let old = squadView.pacers[idx]
        squadView.pacers[idx] = SquadPacerSpec(
            id: old.id,
            name: old.name,
            slot: old.slot,
            targetWkg: SquadStagingMath.clampPacerWkg(targetWkg)
        )
    }

    private var rideKindControl: some View {
        CSSegmentedControl(
            options: SquadRideKind.allCases.map {
                CSSegmentedOption(value: $0, title: $0.labelZh)
            },
            selection: $selectedRideKind,
            style: .workbenchBox
        )
    }

    @ViewBuilder
    private func stagingWeatherControl(spec: WorldWeatherSpec) -> some View {
        if isHost {
            SceneAtmospherePicker(
                spec: spec,
                selectedId: effectiveWeatherId,
                variant: .compact,
                isLowQuality: isLowQuality
            ) { opt in
                selectedWeatherId = opt.id
                squadView.sceneAtmosphereId = opt.id
                onPersistAtmosphere?(spec.worldId, opt.id)
            }
        } else {
            SceneAtmospherePicker(
                spec: spec,
                selectedId: effectiveWeatherId,
                variant: .readonlyBadge,
                readOnlySuffix: "房主设定"
            )
        }
    }

    private var hardwareStatusButton: some View {
        Button(action: onOpenDevices) {
            HStack(spacing: 6) {
                Circle()
                    .fill(trainerConnected ? palette.okDot : palette.warnDot)
                    .frame(width: 8, height: 8)
                Text(trainerConnected ? "骑行台已就绪" : "连接骑行台")
                    .csFont(.ui(12, weight: .bold))
                    .foregroundStyle(palette.ink)
                if hrConnected {
                    CycleStopIcon(.heartFilled, size: 11, color: palette.ok)
                }
            }
            .padding(.horizontal, 12)
            .frame(minWidth: CSSpacing.minTouchTarget, minHeight: CSSpacing.minTouchTarget)
            .background(palette.subtle)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle())
    }

    private var leaveRoomButton: some View {
        CSButton(
            title: "退出房间",
            icon: .logOut,
            variant: .secondary,
            size: .regular
        ) {
            showLeaveConfirm = true
        }
    }

    private var launchSquadButton: some View {
        CSButton(
            title: "开始多人骑行",
            icon: .flagCheckered,
            variant: .primary,
            size: .regular,
            action: onLaunchSquadRide
        )
    }
}
