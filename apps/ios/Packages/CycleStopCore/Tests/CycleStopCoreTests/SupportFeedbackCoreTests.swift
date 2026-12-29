import CycleStopCore
import Foundation
import Testing

struct SupportFeedbackCoreTests {
    @Test
    func contractConstantsAndEnumsMatchBackendCheckConstraints() {
        #expect(SupportFeedbackConstants.endpointPath == "/platform/api/v1/main/support/feedback")
        #expect(SupportFeedbackConstants.wireSource == "cyclekit_desktop")

        let expectedCategories = [
            "hardware_control",
            "ble_connection",
            "performance_ui",
            "sync_account",
            "other"
        ]
        #expect(SupportFeedbackCategory.allCases.map(\.rawValue) == expectedCategories)
        #expect(SupportFeedbackConstants.maxStateSnapshotBytes <= SupportFeedbackConstants.serverStateSnapshotHardLimitBytes)
    }

    @Test
    func boundedRingBufferKeepsMostRecentEntriesInOrder() {
        var ring = BoundedRingBuffer<Int>(capacity: 4)
        #expect(ring.isEmpty)
        for i in 1...7 {
            ring.append(i)
        }
        #expect(ring.count == 4)
        #expect(ring.snapshot() == [4, 5, 6, 7])

        ring.clear()
        #expect(ring.isEmpty)
        #expect(ring.snapshot().isEmpty)
    }

    @Test
    func tokenRedactorAndUrlRedactorScrubAllFakeSecretsAndMacAddresses() throws {
        let fakeOat = "cs_oat_testSecretToken_998877"
        let fakePat = "cs_pat_v1_personalSecret_112233"
        let fakeOrt = "cs_ort_refreshSecret_445566"
        let fakeBearer = "Bearer eyJhbGciOiJIUzI1NiJ9.fakePayload.fakeSig"
        let fakeMac = "AA:BB:CC:DD:EE:FF"

        let input = CycleKitDiagnosticBundleInput(
            client: ClientDeviceDiagnosticDetail(
                platform: "ipados",
                arch: "arm64",
                deviceModel: "iPad Air",
                modelIdentifier: "iPad14,8",
                osVersion: "iPadOS 18.2",
                appVersion: "0.8.1",
                buildNumber: "804",
                screenSize: "1180x820",
                theme: "dark"
            ),
            auth: AuthKeychainDiagnosticSnapshot(
                isAuthenticated: true,
                vaultReadStatus: .found,
                lastKeychainOSStatus: 0,
                authSessionEpoch: 3,
                lastRefreshOutcome: "fresh_cache \(fakeOat)",
                tokenExpiresAtIso: "2026-12-27T12:00:00Z"
            ),
            webBridge: WebBridgeDiagnosticSnapshot(
                cloudWebViewMounted: true,
                webViewGeneration: 2,
                lastLoadedUrlRedacted: "https://example.invalid/performance/activity?activityId=98765&embed=ipad&theme=dark&access_token=\(fakeOat)&code=secret_code_123",
                lastEmbedMode: "ipad",
                lastBootstrapStatus: "HTTP 200",
                recentBridgeFetchSummary: [
                    BridgeFetchDiagnosticEntry(
                        timestampIso: "2026-12-26T12:00:00Z",
                        method: "POST",
                        path: "/platform/api/v1/session/bootstrap?token=\(fakePat)",
                        status: 200,
                        durationMs: 42,
                        errorCode: nil
                    )
                ]
            ),
            bleAndRuntime: BleAndRuntimeDiagnosticSnapshot(
                rustReady: true,
                rustMaxErgWatts: 450,
                bleAdapterStatus: "poweredOn",
                connectedDevices: [
                    SanitizedBleDeviceSummary(
                        name: "KICKR \(fakeMac) \(fakeBearer)",
                        role: "trainer",
                        status: "connected",
                        simSupported: true
                    )
                ],
                recentBleRuntimeEvents: [
                    BleRuntimeDiagnosticEvent(
                        timestampIso: "2026-12-26T12:00:01Z",
                        kind: "ble_connected",
                        detail: "connected \(fakeMac) password=mySuperPassword refresh_token=\(fakeOrt)"
                    )
                ],
                pendingFitQueue: PendingFitQueueDiagnosticSummary(
                    totalCount: 1,
                    pendingCount: 1,
                    uploadingCount: 0,
                    failedCount: 0,
                    uploadedCount: 0,
                    statusSummary: "pending=1"
                )
            )
        )

        let payloadData = try SupportFeedbackPayloadBuilder.buildSubmitPayloadData(
            category: .syncAccount,
            summary: "活动页反复提示登录 \(fakeOat) \(fakePat)",
            description: "Header \(fakeBearer) and cookie: sid=super_secret_cookie_value",
            includeDiagnostics: true,
            diagnosticsInput: input
        )

        let rawJson = try #require(String(data: payloadData, encoding: .utf8))
        #expect(!rawJson.contains(fakeOat))
        #expect(!rawJson.contains(fakePat))
        #expect(!rawJson.contains(fakeOrt))
        #expect(!rawJson.contains("eyJhbGciOiJIUzI1NiJ9"))
        #expect(!rawJson.contains("mySuperPassword"))
        #expect(!rawJson.contains("super_secret_cookie_value"))
        #expect(!rawJson.contains("secret_code_123"))
        #expect(!rawJson.contains("98765"))
        #expect(!rawJson.contains(fakeMac))
        #expect(rawJson.contains("[REDACTED_TOKEN]"))
        #expect(rawJson.contains("[REDACTED_MAC]"))

        // Verify strict backend Zod schema object keys
        let root = try #require((try JSONSerialization.jsonObject(with: payloadData)) as? [String: Any])
        #expect(root["source"] as? String == "cyclekit_desktop")
        #expect(root["category"] as? String == "sync_account")
        let allowedRootKeys: Set<String> = ["source", "category", "summary", "description", "clientContext", "diagnostics"]
        #expect(Set(root.keys).isSubset(of: allowedRootKeys))

        let clientCtx = try #require(root["clientContext"] as? [String: String])
        let allowedClientKeys: Set<String> = ["appVersion", "platform", "arch", "osRelease", "deviceSummary"]
        #expect(Set(clientCtx.keys) == allowedClientKeys)
        #expect(clientCtx["platform"] == "ipados")

        let diagnostics = try #require(root["diagnostics"] as? [String: Any])
        #expect(Set(diagnostics.keys) == ["stateSnapshot"])
        let stateSnapshot = try #require(diagnostics["stateSnapshot"] as? [String: Any])
        let webBridge = try #require(stateSnapshot["webBridge"] as? [String: Any])
        let redactedUrl = try #require(webBridge["lastLoadedUrlRedacted"] as? String)
        #expect(redactedUrl == "/performance/activity?activityId&embed&theme")
    }

    @Test
    func urlAndPathRedactorStripsFullOriginActivityIdsAndUuids() {
        #expect(
            TokenRedactor.redactPathIdentifiers("/platform/api/v1/main/activities/987654321/push/intervals")
                == "/platform/api/v1/main/activities/:id/push/intervals"
        )
        #expect(
            TokenRedactor.redactPathIdentifiers("/platform/api/v1/main/activity-records/550e8400-e29b-41d4-a716-446655440000")
                == "/platform/api/v1/main/activity-records/:id"
        )
        #expect(
            TokenRedactor.redactPathIdentifiers("/platform/api/v1/session/bootstrap")
                == "/platform/api/v1/session/bootstrap"
        )
        let redacted = TokenRedactor.redactUrlPathAndQueryKeys(
            "https://example.invalid/platform/api/v1/main/activities/123456789?activityId=123456789&embed=ipad&theme=dark&token=cs_oat_secret"
        )
        #expect(redacted == "/platform/api/v1/main/activities/:id?activityId&embed&theme")
        #expect(!redacted.contains("example.invalid"))
        #expect(!redacted.contains("123456789"))
        #expect(!redacted.contains("cs_oat_secret"))
    }

    @Test
    func nativeDataInvalidationDualChannelContractAndSessionIsolation() throws {
        var state = NativeDataInvalidationState(sessionEpoch: 2)
        #expect(state.revision == 0)
        #expect(state.sessionEpoch == 2)
        #expect(state.lastUploadedActivityId == nil)

        // Mismatched session epoch or unauthenticated MUST be rejected
        let rejectedMismatch = state.recordFitUploadSucceeded(
            cloudActivityId: "111",
            capturedSessionEpoch: 1,
            currentSessionEpoch: 2,
            isAuthenticated: true
        )
        #expect(rejectedMismatch == nil)
        #expect(state.revision == 0)

        let rejectedLoggedOut = state.recordFitUploadSucceeded(
            cloudActivityId: "111",
            capturedSessionEpoch: 2,
            currentSessionEpoch: 2,
            isAuthenticated: false
        )
        #expect(rejectedLoggedOut == nil)
        #expect(state.revision == 0)

        // Matching authenticated upload increments revision and produces exact event wire JSON
        let ev1Opt = state.recordFitUploadSucceeded(
            cloudActivityId: "987654321",
            capturedSessionEpoch: 2,
            currentSessionEpoch: 2,
            isAuthenticated: true
        )
        let ev1 = try #require(ev1Opt)
        #expect(ev1.revision == 1)
        #expect(ev1.sessionEpoch == 2)
        #expect(ev1.scopes == ["activities", "calendar", "day-training", "activity-detail"])
        #expect(ev1.activityId == "987654321")
        #expect(ev1.source == "native_fit_upload")
        let ev1Json = try #require(ev1.toJsonString())
        let ev1Dict = try #require(
            (try JSONSerialization.jsonObject(with: Data(ev1Json.utf8))) as? [String: Any]
        )
        #expect(ev1Dict["revision"] as? Int == 1)
        #expect(ev1Dict["sessionEpoch"] as? Int == 2)
        #expect(ev1Dict["activityId"] as? String == "987654321")
        #expect(ev1Dict["source"] as? String == "native_fit_upload")

        // Shell context includes the 3 replayable fields
        let ctx = EmbeddedShellContextBuilder.buildContextPayload(
            activeChannel: .activities,
            isMeSubpageOpen: false,
            trainerConnectedName: nil,
            trainerSimSupported: true,
            bleReady: true,
            hrConnectedName: nil,
            todaySnapshot: nil,
            localPendingRides: [],
            nativeDataRevision: state.revision,
            nativeDataSessionEpoch: state.sessionEpoch,
            lastUploadedActivityId: state.lastUploadedActivityId
        )
        #expect(ctx["nativeDataRevision"] as? Int == 1)
        #expect(ctx["nativeDataSessionEpoch"] as? Int == 2)
        #expect(ctx["lastUploadedActivityId"] as? String == "987654321")

        // Reset clears revision & lastUploadedActivityId cleanly (serializes as null)
        state.reset(forSessionEpoch: 3)
        #expect(state.revision == 0)
        #expect(state.sessionEpoch == 3)
        #expect(state.lastUploadedActivityId == nil)

        let resetCtx = EmbeddedShellContextBuilder.buildContextPayload(
            activeChannel: .activities,
            isMeSubpageOpen: false,
            trainerConnectedName: nil,
            trainerSimSupported: true,
            bleReady: true,
            hrConnectedName: nil,
            todaySnapshot: nil,
            localPendingRides: [],
            nativeDataRevision: state.revision,
            nativeDataSessionEpoch: state.sessionEpoch,
            lastUploadedActivityId: state.lastUploadedActivityId
        )
        #expect(resetCtx["nativeDataRevision"] as? Int == 0)
        #expect(resetCtx["nativeDataSessionEpoch"] as? Int == 3)
        #expect(resetCtx["lastUploadedActivityId"] is NSNull)
    }

    @Test
    func boundedStateSnapshotTrimsOldEventsWhenOverBudget() throws {
        let noisyFetch = (0..<20).map { i in
            BridgeFetchDiagnosticEntry(
                timestampIso: "2026-12-26T12:00:\(String(format: "%02d", i))Z",
                method: "GET",
                path: "/platform/api/v1/main/activity-records/item-\(i)-" + String(repeating: "a", count: 140),
                status: 200,
                durationMs: 25 + i
            )
        }
        let noisyBle = (0..<20).map { i in
            BleRuntimeDiagnosticEvent(
                timestampIso: "2026-12-26T12:00:\(String(format: "%02d", i))Z",
                kind: "ble_event_\(i)",
                detail: "event-detail-\(i)-" + String(repeating: "b", count: 140)
            )
        }
        let input = CycleKitDiagnosticBundleInput(
            client: ClientDeviceDiagnosticDetail(),
            auth: AuthKeychainDiagnosticSnapshot(
                isAuthenticated: true,
                vaultReadStatus: .found,
                lastKeychainOSStatus: 0,
                authSessionEpoch: 1,
                lastRefreshOutcome: "fresh_cache",
                tokenExpiresAtIso: nil
            ),
            webBridge: WebBridgeDiagnosticSnapshot(
                cloudWebViewMounted: true,
                webViewGeneration: 1,
                lastLoadedUrlRedacted: "/performance/activitys?embed&theme",
                lastEmbedMode: "ipad",
                lastBootstrapStatus: "HTTP 200",
                recentBridgeFetchSummary: noisyFetch
            ),
            bleAndRuntime: BleAndRuntimeDiagnosticSnapshot(
                rustReady: true,
                rustMaxErgWatts: 500,
                bleAdapterStatus: "poweredOn",
                connectedDevices: [],
                recentBleRuntimeEvents: noisyBle,
                pendingFitQueue: PendingFitQueueDiagnosticSummary(
                    totalCount: 0, pendingCount: 0, uploadingCount: 0, failedCount: 0, uploadedCount: 0, statusSummary: "empty"
                )
            )
        )

        let tightBudget = 3_200
        let snapshot = SupportFeedbackPayloadBuilder.buildBoundedStateSnapshot(from: input, maxBytes: tightBudget)
        let encoded = try JSONSerialization.data(withJSONObject: snapshot, options: [.sortedKeys])
        #expect(encoded.count <= tightBudget)
        #expect(snapshot["truncated"] as? Bool == true)
    }

    @Test
    func parseCreateResponseHandlesEnvelopeAndFlatFormats() throws {
        let envelope = Data(#"{"ok":true,"data":{"feedbackId":"11111111-2222-3333-4444-555555555555","reportCode":"FB-20261226-9A3F","createdAt":"2026-12-26T12:00:00.000Z","hasDiagnostics":true}}"#.utf8)
        let parsedEnvelope = try #require(SupportFeedbackPayloadBuilder.parseCreateResponse(data: envelope))
        #expect(parsedEnvelope.feedbackId == "11111111-2222-3333-4444-555555555555")
        #expect(parsedEnvelope.reportCode == "FB-20261226-9A3F")
        #expect(parsedEnvelope.hasDiagnostics == true)

        let flat = Data(#"{"feedbackId":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee","reportCode":"FB-20261226-1234","createdAt":"2026-12-26T12:01:00.000Z","hasDiagnostics":false}"#.utf8)
        let parsedFlat = try #require(SupportFeedbackPayloadBuilder.parseCreateResponse(data: flat))
        #expect(parsedFlat.reportCode == "FB-20261226-1234")
        #expect(parsedFlat.hasDiagnostics == false)
    }

    @Test
    func formStatePreservesInputOnFailureAndClearsOnSuccess() {
        var form = SupportFeedbackFormState(
            category: .bleConnection,
            summary: "心率带偶发断连",
            description: "骑行到 25 分钟时断开，重启蓝牙后恢复",
            includeDiagnostics: true
        )

        form.applySubmitOutcome(
            .failed(
                code: .unavailable,
                message: SupportFeedbackPayloadBuilder.formatErrorMessage(code: .unavailable, httpStatus: 503)
            )
        )
        #expect(form.summary == "心率带偶发断连")
        #expect(form.description == "骑行到 25 分钟时断开，重启蓝牙后恢复")
        #expect(form.noticeKind == .error)
        #expect((form.noticeMessage ?? "").contains("503"))

        form.applySubmitOutcome(
            .submitted(
                feedbackId: "fid-1",
                reportCode: "FB-20261226-ABCD",
                createdAt: "2026-12-26T12:05:00.000Z",
                hasDiagnostics: true
            )
        )
        #expect(form.summary.isEmpty)
        #expect(form.description.isEmpty)
        #expect(form.noticeKind == .ok)
        #expect((form.noticeMessage ?? "").contains("FB-20261226-ABCD"))
    }

    @Test
    func bleRuntimeEventRingHas40CapacityFoldsConsecutiveFtmsStatusAndRedactsSecrets() {
        #expect(SupportFeedbackConstants.defaultDiagnosticRingCapacity == 40)

        var ring = BleRuntimeEventRing()
        ring.record(kind: "ble_connected", detail: "name=T600_42862 AA:BB:CC:DD:EE:FF", timestampIso: "2026-12-27T02:28:20Z")
        // 4 consecutive identical Magene T600 Reset frames fold into 1 entry ("x4")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:28:22Z")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:28:22Z")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:28:23Z")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:28:23Z")
        // Intervening 0x12 breaks fold; next 0x01 starts a fresh entry
        ring.record(kind: "ftms_status", detail: "opCode=0x12 stoppedByUser=0", timestampIso: "2026-12-27T02:32:45Z")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:32:45Z")
        ring.record(kind: "ftms_status", detail: "opCode=0x01 stoppedByUser=0", timestampIso: "2026-12-27T02:32:46Z")
        ring.record(kind: "ftms_cp_tx", detail: "op=0x05 w=185 token=cs_oat_leakTest", timestampIso: "2026-12-27T02:32:47Z")

        let events = ring.snapshot()
        #expect(events.count == 5)
        #expect(!events[0].detail.contains("AA:BB:CC:DD:EE:FF"))
        #expect(events[0].detail.contains("[REDACTED_MAC]"))
        #expect(events[1].detail == "opCode=0x01 stoppedByUser=0 x4")
        #expect(events[1].timestampIso == "2026-12-27T02:28:23Z")
        #expect(events[2].detail == "opCode=0x12 stoppedByUser=0")
        #expect(events[3].detail == "opCode=0x01 stoppedByUser=0 x2")
        #expect(!events[4].detail.contains("cs_oat_leakTest"))
        #expect(events[4].detail.contains("[REDACTED_TOKEN]"))

        // Verify 40-entry capacity cap & arbitrary http(s):// URL stripping (P2 D5)
        ring.record(
            kind: "runtime_error",
            detail: "fetch failed at https://internal.cyclestop.example/api/v1/secret?uid=99",
            timestampIso: "2026-12-27T02:32:48Z"
        )
        let afterUrl = ring.snapshot().last?.detail ?? ""
        #expect(!afterUrl.contains("https://"))
        #expect(!afterUrl.contains("internal.cyclestop.example"))
        #expect(afterUrl.contains("[REDACTED_URL]"))

        for i in 1...45 {
            ring.record(kind: "ftms_cp_rx", detail: "req=0x05 res=0x01 seq=\(i)", timestampIso: "2026-12-27T02:33:\(String(format: "%02d", i % 60))Z")
        }
        #expect(ring.count == 40)
        #expect(ring.snapshot().first?.detail == "req=0x05 res=0x01 seq=6")
        #expect(ring.snapshot().last?.detail == "req=0x05 res=0x01 seq=45")
    }
}
