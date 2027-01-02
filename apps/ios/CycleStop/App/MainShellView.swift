import CycleStopCore
import SwiftUI

/// Primary 6-channel iPadOS workspace container (`今日 · 课程 · 赛段 ｜ 日历 · 活动 · 功率`).
/// Seamlessly composes Tier A SwiftUI native channels, persistent Tier B `WKWebView` SPA,
/// unified adaptive sheets/modals, fullscreen offline 3D Ride Cockpit, and FIT Ride Settlement.
struct MainShellView: View {
    @ObservedObject var authManager: OAuthSessionManager
    @ObservedObject var preferences: CycleKitPreferencesStore
    @ObservedObject var uploadStore: PendingFitUploadStore
    @ObservedObject var shellStore: AppShellStore
    @ObservedObject var openPackStore: OpenPackStore
    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase

    @StateObject private var webController: EmbeddedPlatformWebViewController
    /// Single-owner coordinator for lazy `WKWebView` mounting, explicit cloud deep-link intents,
    /// and single-consumption `authSessionEpoch` transitions.
    @StateObject private var cloudNav: CloudWebNavigationCoordinator

    init(
        authManager: OAuthSessionManager,
        preferences: CycleKitPreferencesStore,
        uploadStore: PendingFitUploadStore,
        shellStore: AppShellStore,
        openPackStore: OpenPackStore = OpenPackStore()
    ) {
        self.authManager = authManager
        self.preferences = preferences
        self.uploadStore = uploadStore
        self.shellStore = shellStore
        self.openPackStore = openPackStore
        let config = shellStore.platformOriginConfig
        let bridge = NativeFetchProxyBridge(
            tokenRefresher: authManager.tokenRefresher,
            hasSessionProvider: { authManager.hasActiveSessionSync },
            originConfig: config
        )
        _webController = StateObject(
            wrappedValue: EmbeddedPlatformWebViewController(
                bridge: bridge,
                originConfig: config
            )
        )
        _cloudNav = StateObject(
            wrappedValue: CloudWebNavigationCoordinator(
                initialAuthSessionEpoch: authManager.authSessionEpoch
            )
        )
    }

    var body: some View {
        ZStack {
            palette.bg.ignoresSafeArea()

            // Base 6-Channel Workspace Shell — mutually unmounted while Fullscreen 3D Ride Cockpit is active
            // so background Today/Courses/Segments, RadialD1Navigation, and the cloud WKWebView hold zero GPU/CPU budget.
            // When any shell sheet is open (`!sheetStack.isEmpty`), isolate the entire native workspace
            // from touch routing and accessibility focus (F5) so background controls cannot leak into AX.
            if shellStore.activeRideSession == nil {
                let hasBlockingSheet = !shellStore.sheetStack.isEmpty
                AccessibilityIsolatedHostingContainer(isIsolated: hasBlockingSheet) {
                    CycleKitRailShell(
                        activeChannel: shellStore.activeChannel,
                        overlayStack: shellStore.overlayStack,
                        isModalOverlayPresented: hasBlockingSheet,
                        isDarkTheme: shellStore.isDarkTheme,
                        isAuthenticated: authManager.isAuthenticated,
                        avatarInitials: authManager.avatarInitials,
                        horizontalSizeClass: horizontalSizeClass,
                        initiallyExpandD1: shellStore.initiallyExpandD1,
                        trainerConnected: shellStore.trainerConnectedName != nil,
                        hrConnected: shellStore.hrConnectedName != nil,
                        isFakeTrainerActive: shellStore.fakeTrainerEnabled,
                        onSelectChannel: { channel in
                            shellStore.selectChannel(channel)
                            if channel.isEmbeddedCloud && shellStore.activeChannel == channel {
                                ensureCloudWebViewMountedAndNavigate(channel)
                            }
                        },
                        onOpenDevices: {
                            shellStore.openTopSheet(tab: .devices)
                        },
                        onToggleTheme: {
                            shellStore.toggleTheme()
                            openPackStore.setResolvedDarkTheme(shellStore.isDarkTheme)
                            webController.syncTheme(
                                darkTheme: shellStore.isDarkTheme,
                                backgroundColor: openPackStore.activeSkinWindowUIColor(isDark: shellStore.isDarkTheme)
                            )
                        },
                        onOpenAvatarSheet: {
                            shellStore.openAvatarSheet()
                        },
                        onRadialStateChanged: { state in
                            shellStore.isRadialExpanded = (state != .idle)
                            webController.setOverlayOccluded(
                                shellStore.overlayStack.isWebViewOccluded(isRadialExpanded: shellStore.isRadialExpanded)
                            )
                        }
                    ) {
                        stageContent
                    }
                    .environment(\.cycleStopPalette, palette)
                }
                .ignoresSafeArea()
                .allowsHitTesting(!hasBlockingSheet)
            }

            // MARK: - Unified Ordered Sheet Presentation Host (Z3/Z4 — P0-01)
            // Single ordered stack governs Z-order, touch routing, and accessibility focus:
            // only the topmost entry receives taps & AX focus; dismissing pops only the top sheet
            // while keeping parent sheets (LaunchPreparation / SquadStaging / AvatarAccount) intact.
            ForEach(shellStore.sheetStack.entries) { sheetId in
                let isTop = shellStore.sheetStack.isTop(sheetId)
                sheetContent(for: sheetId)
                    .allowsHitTesting(isTop)
                    .accessibilityElement(children: isTop ? .contain : .ignore)
                    .accessibilityHidden(!isTop)
                    .accessibilityAddTraits(isTop ? .isModal : [])
                    .zIndex(shellStore.sheetStack.zIndex(for: sheetId))
            }

            // MARK: - Fullscreen 3D Scene Roam (Z5)

            if let roamCfg = shellStore.activeRoamSession, shellStore.activeRideSession == nil {
                SceneRoamScreen(
                    config: roamCfg,
                    preferences: preferences,
                    activeRiderPackBinding: openPackStore.activeRiderPackRuntimeBinding,
                    packMode: openPackStore.buildMode,
                    onLaunchSegment: { group, segmentId in
                        shellStore.openLaunchSheet(.segment(group, initialSegmentId: segmentId))
                    },
                    onExit: {
                        shellStore.activeRoamSession = nil
                    }
                )
                .transition(.opacity)
                .zIndex(92)
            }

            // MARK: - Fullscreen 3D Ride Cockpit (Z5)

            if let rideCfg = shellStore.activeRideSession {
                RideCockpitScreen(
                    config: rideCfg,
                    telemetryHub: shellStore.telemetryHub,
                    preferences: preferences,
                    riderAppearance: preferences.riderAppearance,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    trainerName: shellStore.trainerConnectedName,
                    hrConnected: shellStore.hrConnectedName != nil,
                    hrName: shellStore.hrConnectedName,
                    simSupported: shellStore.simSupported,
                    runtimeWarning: shellStore.rideRuntimeWarning,
                    rideEngineState: shellStore.rideEngineState,
                    activeHudPack: openPackStore.activeHudPack,
                    activeRiderPackBinding: openPackStore.activeRiderPackRuntimeBinding,
                    packMode: openPackStore.buildMode,
                    hudPacks: openPackStore.hudRegistry.packs,
                    onSelectHudPack: { key in
                        _ = openPackStore.selectPack(key)
                    },
                    isScanningHr: shellStore.isScanningBle,
                    hrCandidates: shellStore.inRideHrScanCandidates,
                    isReconnectingTrainer: shellStore.isReconnectingInRideTrainer,
                    deviceActionNotice: shellStore.inRideDeviceNotice,
                    onReconnectTrainer: {
                        await shellStore.reconnectInRideTrainerAsync()
                    },
                    onStartHrScan: {
                        shellStore.startInRideHrScan()
                    },
                    onHotConnectHr: { candidate in
                        await shellStore.hotConnectInRideHrAsync(candidate)
                    },
                    initialPausedOverlay: shellStore.cockpitInitialPausedOverlay,
                    initial2dMode: shellStore.cockpitInitial2dMode,
                    initialSettingsOpen: shellStore.cockpitInitialSettingsOpen,
                    initialHoldLoadingCover: shellStore.cockpitInitialHoldLoadingCover,
                    previewSuppressLoadingCover: shellStore.cockpitPreviewSuppressLoadingCover,
                    onRetryStartRide: {
                        shellStore.retryActiveRideEngineStart()
                    },
                    onRecordRenderSummary: { summary in
                        shellStore.recordRenderSummary(summary)
                    },
                    onSetMode: { mode in
                        shellStore.runtimeBridge.setActivityMode(mode: mode)
                    },
                    onSetIntensityPercent: { pct in
                        shellStore.runtimeBridge.setActivityIntensity(percent: pct)
                    },
                    onSetTrainerDifficulty: { diff in
                        shellStore.runtimeBridge.setTrainerDifficulty(percent: diff)
                    },
                    onSkipStep: {
                        shellStore.runtimeBridge.skipWorkoutStep()
                    },
                    onEnterSegment: {
                        shellStore.runtimeBridge.enterSegment()
                    },
                    onReleaseGraceful: {
                        await shellStore.runtimeBridge.releaseTrainerControlGracefulAsync()
                    },
                    onPauseRide: {
                        shellStore.runtimeBridge.pauseRide()
                    },
                    onResumeRide: {
                        shellStore.runtimeBridge.resumeRide()
                    },
                    onLeaveSquad: {
                        shellStore.leaveSquadRoom()
                    },
                    onFinishRide: { payload in
                        shellStore.finishActiveRide(
                            peakPowerW: payload.peakPowerW,
                            powerSamples: payload.powerSamples,
                            hrSamples: payload.hrSamples,
                            cadenceSamples: payload.cadenceSamples,
                            peakCadenceRpm: payload.peakCadenceRpm,
                            completedEfforts: payload.completedEfforts,
                            cleanEffort: payload.cleanEffort,
                            fallbackDurationS: payload.fallbackDurationS,
                            fallbackDistM: payload.fallbackDistM,
                            fallbackAscentM: payload.fallbackAscentM,
                            preferences: preferences,
                            uploadStore: uploadStore
                        )
                    }
                )
                .transition(.opacity)
                .zIndex(50)
            }

            // MARK: - Fullscreen Editorial Ride Settlement Screen (Z6)

            if let result = shellStore.completedRideSummary {
                RideResultScreen(
                    summary: result,
                    uploadItem: uploadStore.item(forActivityId: result.activityId),
                    pendingUploadCount: uploadStore.pendingCount,
                    isAuthenticated: authManager.isAuthenticated,
                    onExplicitUpload: { syncToIntervalsIcu in
                        Task {
                            if !authManager.isAuthenticated {
                                _ = authManager.reconcileSessionFromVault(trigger: "pre_fit_upload")
                            }
                            let capturedEpoch = authManager.authSessionEpoch
                            await uploadStore.uploadExplicitly(
                                activityId: result.activityId,
                                tokenRefresher: authManager.tokenRefresher,
                                apiOrigin: authManager.cloudConfig.apiOrigin ?? "",
                                owner: authManager.owner,
                                isCurrent: { authManager.matches(capturedEpoch) && authManager.canUpload },
                                syncToIntervalsIcu: syncToIntervalsIcu,
                                packSelection: openPackStore.packSelectionAnalyticsPayload,
                                onSessionRevoked: {
                                    authManager.handleSessionRevoked()
                                },
                                onUploadSucceeded: { cloudActivityId in
                                    guard !CycleKitAuthConstants.community else { return }
                                    _ = cloudNav.recordFitUploadSucceeded(
                                        cloudActivityId: cloudActivityId,
                                        capturedSessionEpoch: capturedEpoch,
                                        authManager: authManager,
                                        webController: webController
                                    )
                                }
                            )
                            pushShellContextToWeb()
                        }
                    },
                    onSignIn: {
                        authManager.requestFitUpload = true
                        Task { await authManager.signIn() }
                    },
                    onDiscardRide: {
                        let outcome = uploadStore.delete(activityId: result.activityId)
                        if outcome.ok || outcome.errorCode == "ACTIVITY_NOT_FOUND" {
                            preferences.localRecords.removeAll { $0.id == result.activityId }
                            pushShellContextToWeb()
                            shellStore.dismissRideResult(to: result.isSegmentRide ? .segments : .courses)
                        }
                    },
                    onViewDeepReview: { cloudActivityId in
                        shellStore.dismissRideResult(to: .activities)
                        openCloudActivityDetail(cloudActivityId: cloudActivityId, from: "activitys")
                    },
                    onViewActivityList: {
                        shellStore.dismissRideResult(to: .activities)
                        ensureCloudWebViewMountedAndNavigate(.activities)
                    },
                    onReturnToCatalog: {
                        shellStore.dismissRideResult(to: result.isSegmentRide ? .segments : .courses)
                    },
                    onReportDiagnostics: {
                        shellStore.dismissRideResult(to: .today)
                        shellStore.openSettingsModal(tab: .privacyFeedback)
                    },
                    onBackHome: {
                        shellStore.dismissRideResult(to: .today)
                    }
                )
                .transition(.opacity)
                .zIndex(60)
            }
        }
        .alert(
            "离开 6 席小队候车室？",
            isPresented: Binding(
                get: { shellStore.pendingChannelSwitchTarget != nil },
                set: { if !$0 { shellStore.pendingChannelSwitchTarget = nil } }
            )
        ) {
            Button("继续等待", role: .cancel) {
                shellStore.pendingChannelSwitchTarget = nil
            }
            Button("退出并切换频道", role: .destructive) {
                if let next = shellStore.pendingChannelSwitchTarget {
                    shellStore.pendingChannelSwitchTarget = nil
                    shellStore.leaveSquadRoom()
                    shellStore.selectChannel(next)
                    if next.isEmbeddedCloud { ensureCloudWebViewMountedAndNavigate(next) }
                }
            }
        } message: {
            Text("切换频道将退出当前 6 席小队候车室。")
        }
        .alert(
            "发车安全校验未通过",
            isPresented: Binding(
                get: { shellStore.rideLaunchSafetyError != nil },
                set: { if !$0 { shellStore.rideLaunchSafetyError = nil } }
            )
        ) {
            Button("我知道了", role: .cancel) {
                shellStore.rideLaunchSafetyError = nil
            }
        } message: {
            Text(shellStore.rideLaunchSafetyError ?? "缺少必要的基础安全数据，已阻断发车。")
        }
        .onChange(of: shellStore.activeRideSession != nil) { _, isRiding in
            openPackStore.setRideSelectionFrozen(isRiding)
            if isRiding {
                // Single-WebView ride exclusivity: preserve canonical cloud route & release cloud WebContent
                // process so 4GB iPads dedicate full WebKit/GPU headroom to the 3D Ride Cockpit.
                cloudNav.suspendForRide(webController: webController)
            } else if shellStore.completedRideSummary == nil && shellStore.activeChannel.isEmbeddedCloud {
                // Only auto-restore immediately when returning without a settlement overlay; otherwise
                // wait for the user's settlement action ("深度复盘" / "查看活动列表") so the first load
                // goes directly to the target activity detail URL with zero list-page flash.
                ensureCloudWebViewMountedAndNavigate(shellStore.activeChannel)
            }
        }
        .onChange(of: shellStore.overlayStack) { _, nextStack in
            webController.setOverlayOccluded(
                nextStack.isWebViewOccluded(isRadialExpanded: shellStore.isRadialExpanded)
            )
            pushShellContextToWeb()
        }
        .onChange(of: shellStore.isDarkTheme) { _, dark in
            openPackStore.setResolvedDarkTheme(dark)
            webController.syncTheme(
                darkTheme: dark,
                backgroundColor: openPackStore.activeSkinWindowUIColor(isDark: dark)
            )
        }
        .onChange(of: openPackStore.activeSkinPack?.selectionKey) { _, _ in
            webController.syncTheme(
                darkTheme: shellStore.isDarkTheme,
                backgroundColor: openPackStore.activeSkinWindowUIColor(isDark: shellStore.isDarkTheme)
            )
        }
        .onChange(of: preferences.safetyMaxErgWatts) { _, watts in
            shellStore.runtimeBridge.setSafetyMaxErgWatts(watts)
        }
        .onChange(of: shellStore.local5173Enabled) { _, _ in
            cloudNav.resetNativeDataInvalidation(forSessionEpoch: authManager.authSessionEpoch)
            webController.reconfigureOrigin(shellStore.platformOriginConfig, darkTheme: shellStore.isDarkTheme)
            pushShellContextToWeb()
            if shellStore.activeChannel.isEmbeddedCloud {
                ensureCloudWebViewMountedAndNavigate(shellStore.activeChannel, forceReload: true)
            }
        }
        .onChange(of: authManager.authSessionEpoch) { _, _ in
            handleAuthSessionChanged()
        }
        .onChange(of: scenePhase) { _, nextPhase in
            if nextPhase == .active {
                _ = authManager.reconcileSessionFromVault(trigger: "scene_active")
            }
        }
        .onChange(of: uploadStore.items) { _, _ in
            pushShellContextToWeb()
        }
        .onChange(of: shellStore.trainerConnectedName) { _, _ in
            pushShellContextToWeb()
        }
        .onChange(of: shellStore.hrConnectedName) { _, _ in
            pushShellContextToWeb()
        }
        .onChange(of: shellStore.todaySnapshot) { _, _ in
            pushShellContextToWeb()
        }
        .onAppear {
            wireBridgeActions()
            pushShellContextToWeb()
            shellStore.bootRuntimeAndCatalogs(
                authManager: authManager,
                preferences: preferences,
                uploadStore: uploadStore,
                openPackStore: openPackStore
            )
            if shellStore.activeChannel.isEmbeddedCloud {
                ensureCloudWebViewMountedAndNavigate(shellStore.activeChannel)
            }
        }
    }

    // MARK: - Unified Ordered Sheet Content Builder (P0-01)

    @ViewBuilder
    private func sheetContent(for sheetId: ShellSheetId) -> some View {
        switch sheetId {
        case .avatarAccount:
            AvatarAccountSheet(
                authManager: authManager,
                preferences: preferences,
                shellStore: shellStore,
                pendingUploadCount: uploadStore.pendingCount,
                localRecordCount: LocalRideHistoryBuilder.uniqueRecordCount(
                    localRecords: preferences.localRecords,
                    uploadItems: uploadStore.items
                ),
                onOpenLocalRideHistory: {
                    shellStore.openLocalRideHistorySheet()
                },
                onOpenPacks: {
                    shellStore.replaceSheet(.avatarAccount, with: .openPacks)
                },
                onOpenAbout: {
                    shellStore.replaceSheet(.avatarAccount, with: .aboutAcknowledgements)
                },
                onOpenRiderGarage: {
                    shellStore.replaceSheet(.avatarAccount, with: .riderGarage)
                },
                onOpenSettings: {
                    shellStore.settingsModalTab = .settings
                    shellStore.replaceSheet(.avatarAccount, with: .settingsModal)
                },
                onOpenPrivacyFeedback: {
                    shellStore.settingsModalTab = .privacyFeedback
                    shellStore.replaceSheet(.avatarAccount, with: .settingsModal)
                },
                onOpenMeSubRoute: { route in
                    shellStore.dismissSheet(.avatarAccount)
                    shellStore.setShellOverlay(.meSubpage, open: true)
                    shellStore.activeChannel = .performance
                    let url = EmbeddedPlatformUrls.meSubpageUrl(
                        subRoute: route,
                        darkTheme: shellStore.isDarkTheme,
                        origin: shellStore.platformOriginConfig.documentOrigin
                    )
                    ensureCloudWebViewMountedAndNavigate(.performance, explicitUrl: url)
                },
                onClearWebState: {
                    cloudNav.clearWebStateOnLogout(webController: webController)
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.avatarAccount)
                }
            )

        case .localRideHistory:
            LocalRideHistorySheet(
                preferences: preferences,
                uploadStore: uploadStore,
                isAuthenticated: authManager.isAuthenticated,
                isSigningIn: authManager.isSigningIn,
                onExplicitUpload: { activityId in
                    Task {
                        if !authManager.isAuthenticated {
                            _ = authManager.reconcileSessionFromVault(trigger: "pre_fit_upload_history")
                        }
                        let capturedEpoch = authManager.authSessionEpoch
                        await uploadStore.uploadExplicitly(
                            activityId: activityId,
                            tokenRefresher: authManager.tokenRefresher,
                            apiOrigin: authManager.cloudConfig.apiOrigin ?? "",
                            owner: authManager.owner,
                            isCurrent: { authManager.matches(capturedEpoch) && authManager.canUpload },
                            packSelection: openPackStore.packSelectionAnalyticsPayload,
                            onSessionRevoked: {
                                authManager.handleSessionRevoked()
                            },
                            onUploadSucceeded: { cloudActivityId in
                                guard !CycleKitAuthConstants.community else { return }
                                _ = cloudNav.recordFitUploadSucceeded(
                                    cloudActivityId: cloudActivityId,
                                    capturedSessionEpoch: capturedEpoch,
                                    authManager: authManager,
                                    webController: webController
                                )
                            }
                        )
                        pushShellContextToWeb()
                    }
                },
                onSignIn: {
                    authManager.requestFitUpload = true
                    Task { await authManager.signIn() }
                },
                onViewDeepReview: { cloudActivityId in
                    shellStore.dismissSheet(.localRideHistory)
                    shellStore.dismissSheet(.avatarAccount)
                    openCloudActivityDetail(cloudActivityId: cloudActivityId, from: "activitys")
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.localRideHistory)
                }
            )

        case .riderGarage:
            RiderGarageSheet(
                currentAppearance: preferences.riderAppearance,
                openPackStore: openPackStore,
                onSave: { updated in
                    preferences.riderAppearance = updated
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.riderGarage)
                }
            )

        case .settingsModal:
            SettingsPrivacyFeedbackModal(
                preferences: preferences,
                shellStore: shellStore,
                authManager: authManager,
                uploadStore: uploadStore,
                openPackStore: openPackStore,
                webDiagnosticsProvider: {
                    webController.buildDiagnosticSnapshot(cloudWebViewMounted: cloudNav.cloudWebViewMounted)
                },
                initialTab: shellStore.settingsModalTab,
                onOpenAbout: {
                    shellStore.pushSheet(.aboutAcknowledgements)
                },
                onStartSceneRoam: {
                    guard shellStore.activeRideSession == nil,
                          let defaultGroup = shellStore.sceneGroups.first else { return }
                    let route = defaultGroup.defaultSegment
                    let worldId = CycleKit3dProtocolBuilder.canonicalWorldId(for: defaultGroup.sceneId)
                    shellStore.dismissTopSheetIfMatching(.settingsModal)
                    shellStore.activeRoamSession = SceneRoamSessionConfig(
                        group: defaultGroup,
                        route: route,
                        worldId: worldId,
                        initialAtmosphereId: preferences.atmosphereId(forWorldId: worldId)
                    )
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.settingsModal)
                }
            )

        case .aboutAcknowledgements:
            AboutAcknowledgementsSheet(
                openPackStore: openPackStore,
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.aboutAcknowledgements)
                }
            )

        case .openPacks:
            OpenPackManagerSheet(
                openPackStore: openPackStore,
                isDarkTheme: shellStore.isDarkTheme,
                onOpenAbout: {
                    shellStore.pushSheet(.aboutAcknowledgements)
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.openPacks)
                }
            )

        case .medalsWall:
            MedalsWallSheet(
                sceneGroups: shellStore.sceneGroups,
                earnedSceneIds: preferences.earnedSceneIds,
                onSelectScene: { group in
                    shellStore.activeChannel = .segments
                    shellStore.focusedSegmentSceneId = group.sceneId
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.medalsWall)
                }
            )

        case .segmentExplore:
            SegmentExploreQuickSheet(
                sceneGroups: shellStore.sceneGroups,
                onSelectGroup: { group in
                    shellStore.activeLaunchTarget = .segment(group, initialSegmentId: group.defaultSegment.segmentId)
                    shellStore.replaceSheet(.segmentExplore, with: .launchPreparation)
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.segmentExplore)
                }
            )

        case .companionScene:
            CompanionScenePickerSheet(
                sceneGroups: shellStore.sceneGroups,
                selectedSceneId: preferences.selectedCompanionSceneId,
                onSelect: { sceneId in
                    preferences.selectedCompanionSceneId = sceneId
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.companionScene)
                }
            )

        case .rideAgain:
            RideAgainQuickSheet(
                localRecords: preferences.localRecords,
                fallbackWorkouts: shellStore.workouts,
                onLaunchWorkout: { wk in
                    shellStore.activeLaunchTarget = .workout(wk, initialSceneId: preferences.selectedCompanionSceneId)
                    shellStore.replaceSheet(.rideAgain, with: .launchPreparation)
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.rideAgain)
                }
            )

        case .launchPreparation:
            if let target = shellStore.activeLaunchTarget {
                LaunchPreparationSheet(
                    target: target,
                    sceneGroups: shellStore.sceneGroups,
                    defaultFtpWatts: preferences.ftpWatts,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    hrConnected: shellStore.hrConnectedName != nil,
                    isFakeTrainerActive: shellStore.fakeTrainerEnabled,
                    atmospherePreferences: preferences.sceneAtmospherePreferences,
                    onPersistAtmosphere: { worldId, presetId in
                        preferences.setAtmosphereId(presetId, forWorldId: worldId)
                    },
                    isLowQuality: preferences.graphics.preset == .low || preferences.graphics.renderEngine == .webgpuCompat,
                    onOpenDevices: {
                        shellStore.openTopSheet(tab: .devices)
                    },
                    onStartSoloRide: { draft in
                        shellStore.closeLaunchSheet()
                        shellStore.launchActiveRide(from: draft, preferences: preferences, openPackStore: openPackStore)
                    },
                    onCreateSquadRoom: { routeId, routeLabel, rideKind in
                        shellStore.createSquadRoom(
                            routeId: routeId,
                            routeLabel: routeLabel,
                            rideKind: rideKind,
                            riderName: authManager.isAuthenticated ? authManager.displayName : "骑手"
                        )
                    },
                    onJoinSquadRoomCode: { code, routeId, routeLabel, rideKind in
                        shellStore.joinSquadRoom(
                            code: code,
                            routeId: routeId,
                            routeLabel: routeLabel,
                            rideKind: rideKind,
                            riderName: authManager.isAuthenticated ? authManager.displayName : "骑手"
                        )
                    },
                    onSelectSquadWeather: { weatherId in
                        shellStore.pendingSquadSceneWeatherId = weatherId
                    },
                    onDismiss: {
                        shellStore.dismissTopSheetIfMatching(.launchPreparation)
                    }
                )
            }

        case .squadStaging:
            if shellStore.squadView.isInStagingOrLaunching {
                SquadStagingSheet(
                    squadView: $shellStore.squadView,
                    selectedWeatherId: $shellStore.pendingSquadSceneWeatherId,
                    atmospherePreferences: preferences.sceneAtmospherePreferences,
                    onPersistAtmosphere: { worldId, presetId in
                        preferences.setAtmosphereId(presetId, forWorldId: worldId)
                    },
                    isLowQuality: preferences.graphics.preset == .low || preferences.graphics.renderEngine == .webgpuCompat,
                    riderWeightKg: preferences.riderWeightKg,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    hrConnected: shellStore.hrConnectedName != nil,
                    onOpenDevices: {
                        shellStore.openTopSheet(tab: .devices)
                    },
                    onLaunchSquadRide: {
                        let room = shellStore.squadView
                        let matchedGroup = shellStore.sceneGroups.first { g in
                            g.packSource != .local && (g.segments.contains { $0.segmentId == room.routeId } || g.fullName == room.routeLabel)
                        } ?? shellStore.sceneGroups.first { g in
                            g.segments.contains { $0.segmentId == room.routeId } || g.fullName == room.routeLabel
                        } ?? shellStore.sceneGroups.first
                        let matchedRoute = matchedGroup?.segments.first { $0.segmentId == room.routeId } ?? matchedGroup?.defaultSegment
                        let readiness = openPackStore.validateRideLaunchReadiness(
                            targetRoute: matchedRoute,
                            isSegmentSim: true
                        )
                        if !readiness.canStartRide {
                            shellStore.rideLaunchSafetyError = readiness.blockingDiagnostics
                                .map(\.messageZh)
                                .joined(separator: "；")
                            return
                        }
                        let cfg = ActiveRideSessionConfig(
                            title: "小队团骑 · \(room.routeLabel)",
                            isSegmentSim: true,
                            workout: nil,
                            route: matchedRoute,
                            sceneId: matchedGroup?.sceneId ?? "longjing",
                            sceneName: room.routeLabel,
                            worldId: CycleKit3dProtocolBuilder.canonicalWorldId(for: matchedGroup?.sceneId ?? "longjing"),
                            ftpWatts: preferences.ftpWatts,
                            intensityPercent: 100,
                            trainerDifficultyPercent: 100,
                            initialControlMode: "sim",
                            isSquad: true,
                            squadRoomCode: room.roomCode,
                            squadMembers: room.members,
                            squadPacers: room.pacers,
                            riderWeightKg: preferences.riderWeightKg,
                            startWithSquadCountdown: true,
                            sceneWeatherId: shellStore.pendingSquadSceneWeatherId
                        )
                        shellStore.leaveSquadRoom()
                        shellStore.startRideSessionConfig(cfg)
                    },
                    onLeaveRoom: {
                        shellStore.leaveSquadRoom()
                    }
                )
            }

        case .topPulseAndDevices:
            TopPulseAndDevicesSheet(
                selectedTab: $shellStore.topSheetTab,
                todaySnapshot: shellStore.todaySnapshot,
                isAuthenticated: authManager.isAuthenticated,
                effectiveFtpWatts: preferences.ftpWatts,
                riderWeightKg: preferences.riderWeightKg,
                rustHealth: shellStore.rustHealth,
                bleAdapterStatus: shellStore.bleAdapterStatus,
                bleReconnectStatusNote: shellStore.bleReconnectStatusNote,
                trainerHandshakeWarning: shellStore.trainerHandshakeWarning,
                trainerCapabilities: shellStore.trainerCapabilities,
                isScanning: shellStore.isScanningBle,
                discoveredDevices: shellStore.discoveredBleDevices,
                trainerConnectedName: shellStore.trainerConnectedName,
                hrConnectedName: shellStore.hrConnectedName,
                simSupported: shellStore.simSupported,
                safetyMaxErgWatts: $preferences.safetyMaxErgWatts,
                fakeTrainerEnabled: $shellStore.fakeTrainerEnabled,
                onRefreshToday: {
                    Task { await shellStore.refreshCloudTodayAndCatalog(authManager: authManager, preferences: preferences) }
                },
                onSignIn: {
                    Task { await authManager.signIn() }
                },
                onToggleScan: {
                    shellStore.toggleBleScan()
                },
                onConnectDevice: { dev in
                    shellStore.connectBleDevice(dev)
                },
                onDisconnectAll: {
                    shellStore.disconnectAllBle()
                },
                onDismiss: {
                    shellStore.dismissTopSheetIfMatching(.topPulseAndDevices)
                }
            )
        }
    }

    // MARK: - Persistent Stage (Tier A SwiftUI + Tier B Keep-Alive WKWebView)

    private var stageContent: some View {
        ZStack {
            if !CycleKitAuthConstants.community && cloudNav.cloudWebViewMounted && authManager.isAuthenticated {
                EmbeddedPlatformWebViewHost(
                    controller: webController,
                    initialUrl: webController.resolvedRestoreUrl(darkTheme: shellStore.isDarkTheme),
                    darkTheme: shellStore.isDarkTheme,
                    backgroundColor: openPackStore.activeSkinWindowUIColor(isDark: shellStore.isDarkTheme)
                )
                .id(webController.generation)
                .opacity(shellStore.activeChannel.isEmbeddedCloud ? 1 : 0)
                .allowsHitTesting(shellStore.activeChannel.isEmbeddedCloud)
                .accessibilityHidden(!shellStore.activeChannel.isEmbeddedCloud)
            }

            switch shellStore.activeChannel {
            case .today:
                TodayScreen(
                    workouts: shellStore.workouts,
                    sceneGroups: shellStore.sceneGroups,
                    todaySnapshot: shellStore.todaySnapshot,
                    localRecords: preferences.localRecords,
                    heroArt: preferences.heroArt,
                    activeSkinPresentation: openPackStore.activeSkinPresentation,
                    activeSkinAttribution: openPackStore.activeSkinPack?.manifest.author.name,
                    effectiveFtpWatts: preferences.ftpWatts,
                    selectedCompanionSceneId: preferences.selectedCompanionSceneId,
                    isAuthenticated: authManager.isAuthenticated,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    hrConnected: shellStore.hrConnectedName != nil,
                    isFakeTrainerActive: shellStore.fakeTrainerEnabled,
                    onOpenPulseSheet: { shellStore.openTopSheet(tab: .pulse) },
                    onOpenDevicesSheet: { shellStore.openTopSheet(tab: .devices) },
                    onStartWorkoutLaunch: { wk, sceneId in
                        shellStore.openLaunchSheet(.workout(wk, initialSceneId: sceneId))
                    },
                    onOpenSegmentExplore: {
                        shellStore.pushSheet(.segmentExplore)
                    },
                    onOpenRideAgain: {
                        shellStore.pushSheet(.rideAgain)
                    },
                    onOpenCompanionScenePicker: {
                        shellStore.pushSheet(.companionScene)
                    },
                    onNavigateToCourses: {
                        shellStore.selectChannel(.courses)
                    },
                    onNavigateToCalendar: {
                        shellStore.selectChannel(.calendar)
                        ensureCloudWebViewMountedAndNavigate(.calendar)
                    }
                )

            case .courses:
                CoursesScreen(
                    snapshot: shellStore.plazaSnapshot,
                    isLoadingCatalog: shellStore.isLoadingCatalog,
                    isSyncingOfficial: shellStore.isSyncingOfficial,
                    officialSyncNote: shellStore.officialSyncNote,
                    favoriteIds: preferences.favoriteWorkoutIds,
                    effectiveFtpWatts: preferences.ftpWatts,
                    isAuthenticated: authManager.isAuthenticated,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    hrConnected: shellStore.hrConnectedName != nil,
                    isFakeTrainerActive: shellStore.fakeTrainerEnabled,
                    todaySnapshot: shellStore.todaySnapshot,
                    initialViewMode: shellStore.initialCoursesViewMode,
                    onToggleFavorite: { id in preferences.toggleFavorite(workoutId: id) },
                    onSelectWorkout: { wk in
                        shellStore.openLaunchSheet(.workout(wk, initialSceneId: preferences.selectedCompanionSceneId))
                    },
                    onSyncOfficialCatalog: {
                        Task { await shellStore.syncOfficialCatalog(authManager: authManager) }
                    },
                    onOpenPulseSheet: { shellStore.openTopSheet(tab: .pulse) },
                    onOpenDevicesSheet: { shellStore.openTopSheet(tab: .devices) },
                    onOverlayStateChanged: { open in
                        shellStore.setChannelOverlay(.courses, open: open)
                    }
                )

            case .segments:
                SegmentsScreen(
                    sceneGroups: shellStore.sceneGroups,
                    earnedSceneIds: preferences.earnedSceneIds,
                    localRecords: preferences.localRecords,
                    effectiveFtpWatts: preferences.ftpWatts,
                    isAuthenticated: authManager.isAuthenticated,
                    trainerConnected: shellStore.trainerConnectedName != nil,
                    hrConnected: shellStore.hrConnectedName != nil,
                    isFakeTrainerActive: shellStore.fakeTrainerEnabled,
                    todaySnapshot: shellStore.todaySnapshot,
                    focusedSceneId: shellStore.focusedSegmentSceneId,
                    onConsumeFocusedScene: { shellStore.focusedSegmentSceneId = nil },
                    onOpenMedalsWall: {
                        shellStore.pushSheet(.medalsWall)
                    },
                    onLaunchSegment: { group, segmentId in
                        shellStore.openLaunchSheet(.segment(group, initialSegmentId: segmentId))
                    },
                    onRoamSegment: preferences.sceneRoamEnabled ? { group, segmentId in
                        guard shellStore.activeRideSession == nil else { return }
                        let route = group.segments.first(where: { $0.segmentId == segmentId }) ?? group.defaultSegment
                        let worldId = CycleKit3dProtocolBuilder.canonicalWorldId(for: group.sceneId)
                        shellStore.activeRoamSession = SceneRoamSessionConfig(
                            group: group,
                            route: route,
                            worldId: worldId,
                            initialAtmosphereId: preferences.atmosphereId(forWorldId: worldId)
                        )
                    } : nil,
                    atmospherePreferences: preferences.sceneAtmospherePreferences,
                    onPersistAtmosphere: { worldId, presetId in
                        preferences.setAtmosphereId(presetId, forWorldId: worldId)
                    },
                    isLowQuality: preferences.graphics.preset == .low || preferences.graphics.renderEngine == .webgpuCompat,
                    onOpenPulseSheet: { shellStore.openTopSheet(tab: .pulse) },
                    onOpenDevicesSheet: { shellStore.openTopSheet(tab: .devices) },
                    onDetailOverlayChanged: { open in
                        shellStore.setChannelOverlay(.segments, open: open)
                    }
                )

            case .calendar, .activities, .performance:
                if !authManager.isAuthenticated {
                    cloudLoginRequiredGate(for: shellStore.activeChannel)
                } else if CycleKitAuthConstants.community {
                    VStack {
                        Text("已登录 · 训练日程与课程可在今日主页查看")
                        Button("返回今日主页") { shellStore.selectChannel(.today) }
                    }
                } else {
                    EmptyView()
                }
            }

            #if DEBUG
            if shellStore.platformOriginConfig.isLocalOverrideActive && shellStore.activeChannel.isEmbeddedCloud {
                VStack {
                    Spacer()
                    HStack {
                        Text("LOCAL 5173")
                            .font(.caption2.bold().monospaced())
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(palette.redSoft)
                            .foregroundStyle(palette.red)
                            .clipShape(Capsule())
                            .padding(.leading, 14)
                            .padding(.bottom, 12)
                        Spacer()
                    }
                }
                .allowsHitTesting(false)
            }
            #endif
        }
    }

    private func cloudLoginRequiredGate(for channel: CycleKitChannel) -> some View {
        let title: String
        let subtitle: String
        let icon: CSIconName
        if CycleKitAuthConstants.community {
            title = "登录 CycleStop"
            subtitle = "同步训练日程与课程。手动上传骑行记录需单独授权。"
            icon = .logIn
        } else {
            switch channel {
            case .calendar:
                title = "登录以查看训练日历"
                subtitle = "登录后将自动同步您的周训练计划、负荷趋势与云端排期课程。"
                icon = .channelCalendar
            case .activities:
                title = "登录以查看活动与深度复盘"
                subtitle = "登录后可查看历史骑行功率/心率曲线，并将本机待传 .fit 骑行一键同步至云端。"
                icon = .channelActivities
            case .performance:
                title = "登录以查看功率档案"
                subtitle = "登录后可查看个人功率曲线、训练状态评估与数据源授权管理。"
                icon = .channelPerformance
            default:
                title = "登录 CycleStop 账号"
                subtitle = "登录后即可访问云端训练数据与深度分析。"
                icon = .logIn
            }
        }

        return ZStack {
            palette.bg.ignoresSafeArea()

            VStack(spacing: 18) {
                CycleStopIcon(icon, size: 30, color: palette.red)
                    .frame(width: 64, height: 64)
                    .background(palette.redSoft)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                            .stroke(palette.redBorder, lineWidth: 1)
                    )

                VStack(spacing: 6) {
                    Text(title)
                        .csFont(.editorialDisplay(24))
                        .foregroundStyle(palette.ink)
                        .multilineTextAlignment(.center)
                    Text(subtitle)
                        .csFont(.ui(13.5, weight: .medium))
                        .foregroundStyle(palette.ink2)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 420)
                }

                if CycleKitAuthConstants.community {
                    Text(CycleKitAuthConstants.disclosure).font(.caption)
                    Toggle("允许手动上传 FIT", isOn: $authManager.requestFitUpload)
                        .disabled(authManager.isSigningIn).frame(maxWidth: 420)
                }
                if let err = authManager.lastErrorMessage, !err.isEmpty {
                    CSInlineBanner(message: err, tone: .error)
                        .frame(maxWidth: 420)
                }

                if uploadStore.pendingCount > 0 && channel == .activities {
                    CSInlineBanner(
                        message: "当前本机已安全保存 \(uploadStore.pendingCount) 条待上传骑行记录，登录后可一键同步并查看深度复盘。",
                        tone: .info
                    )
                    .frame(maxWidth: 420)
                }

                HStack(spacing: 12) {
                    CSButton(
                        title: authManager.isSigningIn ? "正在前往登录…" : "登录 CycleStop",
                        icon: .logIn,
                        variant: .primary,
                        size: .regular,
                        isLoading: authManager.isSigningIn,
                        isDisabled: authManager.isSigningIn
                    ) {
                        Task { await authManager.signIn() }
                    }

                    CSButton(
                        title: "返回今日主页",
                        variant: .secondary,
                        size: .regular
                    ) {
                        shellStore.selectChannel(.today)
                    }
                }
            }
            .padding(32)
            .frame(maxWidth: 520)
            .csCardSurface(.solid, radius: CycleStopRadii.xl)
            .padding(24)
        }
    }

    private func handleAuthSessionChanged() {
        shellStore.todaySnapshot = nil
        if CycleKitAuthConstants.community {
            if authManager.isAuthenticated { triggerPostAuthCloudSync() }
            return
        }
        let consumed = cloudNav.handleAuthSessionEpochChanged(
            authManager: authManager,
            activeChannel: shellStore.activeChannel,
            defaultChannelUrl: channelUrl(for: shellStore.activeChannel),
            darkTheme: shellStore.isDarkTheme,
            webController: webController
        )
        guard consumed else { return }
        if authManager.isAuthenticated {
            pushShellContextToWeb()
            triggerPostAuthCloudSync()
        } else {
            pushShellContextToWeb()
        }
    }

    private func triggerPostAuthCloudSync() {
        Task {
            await shellStore.refreshCloudTodayAndCatalog(authManager: authManager, preferences: preferences)
            await shellStore.syncOfficialCatalog(authManager: authManager)
        }
    }

    private func openCloudActivityDetail(cloudActivityId: String, from: String = "activitys") {
        let origin = shellStore.platformOriginConfig.documentOrigin
        let detailUrl = EmbeddedPlatformUrls.activityDetailUrl(
            activityId: cloudActivityId,
            darkTheme: shellStore.isDarkTheme,
            origin: origin,
            from: from
        )
        shellStore.setShellOverlay(.meSubpage, open: false)
        shellStore.activeChannel = .activities
        ensureCloudWebViewMountedAndNavigate(.activities, explicitUrl: detailUrl)
    }

    private func channelUrl(for channel: CycleKitChannel) -> String? {
        let origin = shellStore.platformOriginConfig.documentOrigin
        switch channel {
        case .calendar:
            return EmbeddedPlatformUrls.calendarUrl(darkTheme: shellStore.isDarkTheme, origin: origin)
        case .activities:
            return EmbeddedPlatformUrls.activitiesUrl(darkTheme: shellStore.isDarkTheme, origin: origin)
        case .performance:
            return EmbeddedPlatformUrls.performanceUrl(darkTheme: shellStore.isDarkTheme, origin: origin)
        default:
            return nil
        }
    }

    private func ensureCloudWebViewMountedAndNavigate(
        _ channel: CycleKitChannel,
        explicitUrl: String? = nil,
        forceReload: Bool = false
    ) {
        guard !CycleKitAuthConstants.community else { return }
        let outcome = cloudNav.ensureCloudWebViewMountedAndNavigate(
            channel: channel,
            explicitUrl: explicitUrl,
            defaultChannelUrl: channelUrl(for: channel),
            forceReload: forceReload,
            darkTheme: shellStore.isDarkTheme,
            authManager: authManager,
            webController: webController
        )
        if outcome.didConsumeAuthRecoveryEpoch && authManager.isAuthenticated {
            triggerPostAuthCloudSync()
        }
        if authManager.isAuthenticated {
            pushShellContextToWeb()
        }
    }

    private func wireBridgeActions() {
        webController.onSyncThemeFromWeb = { mode in
            shellStore.isDarkTheme = (mode == "dark")
        }
        webController.onOverlayStateFromWeb = { channelId, open in
            if let ch = CycleKitChannel.from(id: channelId) {
                shellStore.setChannelOverlay(ch, open: open)
            }
        }
        webController.onNavigateChannelFromWeb = { channelId, subRoute in
            if channelId == "me", let route = subRoute {
                shellStore.setShellOverlay(.meSubpage, open: true)
                shellStore.activeChannel = .performance
                let url = EmbeddedPlatformUrls.meSubpageUrl(
                    subRoute: route,
                    darkTheme: shellStore.isDarkTheme,
                    origin: shellStore.platformOriginConfig.documentOrigin
                )
                ensureCloudWebViewMountedAndNavigate(.performance, explicitUrl: url)
            } else if let ch = CycleKitChannel.from(id: channelId) {
                shellStore.setShellOverlay(.meSubpage, open: false)
                shellStore.selectChannel(ch)
                if ch.isEmbeddedCloud {
                    ensureCloudWebViewMountedAndNavigate(ch)
                }
            }
        }
        webController.onOpenActivityReviewFromWeb = { activityId in
            openCloudActivityDetail(cloudActivityId: activityId, from: "activitys")
        }
        webController.onOpenTopSheetFromWeb = { tab in
            shellStore.openTopSheet(tab: tab == "devices" ? .devices : .pulse)
        }
        webController.onRequestReauthFromWeb = {
            Task { await authManager.signIn() }
        }
        webController.onSessionRevokedFromBridge = {
            authManager.handleSessionRevoked()
        }
        webController.onRequestLogoutFromWeb = {
            Task {
                await authManager.logout()
            }
        }
        webController.onLocalRideActionFromWeb = { action, activityId in
            switch action {
            case "delete":
                let outcome = uploadStore.delete(activityId: activityId)
                if outcome.ok {
                    preferences.localRecords.removeAll { $0.id == activityId }
                    pushShellContextToWeb()
                }
                return outcome
            case "upload":
                guard uploadStore.item(forActivityId: activityId) != nil else {
                    return .failed(code: "ACTIVITY_NOT_FOUND", message: "未找到对应的本地待上传记录")
                }
                if uploadStore.item(forActivityId: activityId)?.status == .uploading {
                    return .failed(code: "UPLOAD_IN_PROGRESS", message: "该记录正在上传中")
                }
                if !authManager.isAuthenticated {
                    _ = authManager.reconcileSessionFromVault(trigger: "pre_fit_upload_bridge")
                }
                let capturedEpoch = authManager.authSessionEpoch
                await uploadStore.uploadExplicitly(
                    activityId: activityId,
                    tokenRefresher: authManager.tokenRefresher,
                    apiOrigin: authManager.cloudConfig.apiOrigin ?? "",
                    owner: authManager.owner,
                    isCurrent: { authManager.matches(capturedEpoch) && authManager.canUpload },
                    packSelection: openPackStore.packSelectionAnalyticsPayload,
                    onSessionRevoked: {
                        authManager.handleSessionRevoked()
                    },
                    onUploadSucceeded: { cloudActivityId in
                        _ = cloudNav.recordFitUploadSucceeded(
                            cloudActivityId: cloudActivityId,
                            capturedSessionEpoch: capturedEpoch,
                            authManager: authManager,
                            webController: webController
                        )
                    }
                )
                pushShellContextToWeb()
                if uploadStore.item(forActivityId: activityId)?.status == .uploaded {
                    return .succeeded(status: "uploaded")
                }
                return .failed(code: "UPLOAD_FAILED", message: uploadStore.item(forActivityId: activityId)?.statusMessage ?? "上传未完成")
            default:
                return .failed(code: "UNSUPPORTED_LOCAL_RIDE_ACTION", message: "当前操作暂不支持")
            }
        }
    }

    private func pushShellContextToWeb() {
        let context = EmbeddedShellContextBuilder.buildContextPayload(
            activeChannel: shellStore.activeChannel,
            isMeSubpageOpen: shellStore.overlayStack.shellOverlays.contains(.meSubpage),
            fallbackEmbeddedChannel: cloudNav.lastEmbeddedChannel,
            trainerConnectedName: shellStore.trainerConnectedName,
            trainerSimSupported: shellStore.simSupported,
            bleReady: shellStore.bleAdapterStatus.isReady,
            hrConnectedName: shellStore.hrConnectedName,
            todaySnapshot: shellStore.todaySnapshot,
            localPendingRides: uploadStore.buildBridgePendingRidesPayload(localRecords: preferences.localRecords),
            nativeDataRevision: cloudNav.nativeDataInvalidation.revision,
            nativeDataSessionEpoch: cloudNav.nativeDataInvalidation.sessionEpoch,
            lastUploadedActivityId: cloudNav.nativeDataInvalidation.lastUploadedActivityId
        )
        if let jsonStr = EmbeddedShellContextBuilder.serializeSanitizedContextJson(context) {
            webController.pushShellContext(jsonStr)
        }
    }
}
