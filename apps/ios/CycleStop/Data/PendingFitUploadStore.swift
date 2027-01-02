import Combine
import CycleStopCore
import Foundation

/// Structured result aligned 1:1 with Desktop/Android (`7690c3e9`) & Platform (`e8dea10a`) local ride deletion contract.
struct LocalRideActionBridgeOutcome: Sendable, Equatable {
    let ok: Bool
    let status: String?
    let errorCode: String?
    let message: String?

    static func succeeded(status: String) -> LocalRideActionBridgeOutcome {
        LocalRideActionBridgeOutcome(ok: true, status: status, errorCode: nil, message: nil)
    }

    static func failed(code: String, message: String) -> LocalRideActionBridgeOutcome {
        LocalRideActionBridgeOutcome(ok: false, status: nil, errorCode: code, message: message)
    }
}

/// Persists locally sealed `.fit` ride files in `Documents/rides/pending-uploads.json`,
/// executes explicit user-initiated cloud upload aligned with `/platform/api/v1/main/activity-fit-uploads`
/// (with single-flight 401 refresh retry, `cloudActivityId` persistence, and optional post-upload
/// Intervals.icu push), and supports structured safe deletion (`UPLOAD_IN_PROGRESS` / `ACTIVITY_NOT_FOUND` / in-session idempotency).
@MainActor
final class PendingFitUploadStore: ObservableObject {
    @Published private(set) var items: [PendingFitUploadItem] = []

    private var inFlightActivityIds: Set<String> = []
    private var deletedInSessionIds: Set<String> = []
    private let session: URLSession
    private let storeURL: URL
    private let ioQueue = DispatchQueue(label: "cn.cyclestop.cyclekit.fit-store-io", qos: .utility)

    private nonisolated static func resolveStoreURL() -> URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = docs.appendingPathComponent(CycleKitAuthConstants.storage.rides, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("pending-uploads.json")
    }

    init(session: URLSession? = nil, storeURL: URL? = nil) {
        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.httpShouldSetCookies = false
            cfg.timeoutIntervalForRequest = 30
            cfg.timeoutIntervalForResource = 90
            self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
        }
        self.storeURL = storeURL ?? Self.resolveStoreURL()
        load()
    }

    var pendingCount: Int {
        items.filter { $0.status != .uploaded }.count
    }

    func recordSealedRide(_ summary: RideResultSummary, owner: String? = nil) {
        guard !summary.fitFilePath.isEmpty else { return }
        if items.contains(where: { $0.activityId == summary.activityId }) { return }
        deletedInSessionIds.remove(summary.activityId)
        var item = PendingFitUploadItem(
            id: summary.id,
            activityId: summary.activityId,
            title: summary.title,
            fitFilePath: summary.fitFilePath,
            fitByteSize: summary.fitByteSize,
            endedAtIso: summary.endedAtIso,
            status: .pendingLocal,
            statusMessage: "已保存至本机，等待手动上传",
            cloudActivityId: nil
        )
        item.uploadOwner = owner
        items.insert(item, at: 0)
        persist()
    }

    func item(forActivityId activityId: String) -> PendingFitUploadItem? {
        items.first { $0.activityId == activityId }
    }

    /// Safely deletes an unuploaded local ride from `pending-uploads.json` and removes its `.fit` file.
    /// - Rejects active uploads with `UPLOAD_IN_PROGRESS`.
    /// - Returns idempotent `already_deleted` for repeat deletes in the same session.
    /// - Returns `ACTIVITY_NOT_FOUND` when unknown.
    func delete(activityId rawId: String) -> LocalRideActionBridgeOutcome {
        let trimmed = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, inFlightActivityIds.contains(trimmed) {
            return .failed(code: "UPLOAD_IN_PROGRESS", message: "该记录正在上传中，请稍后再试")
        }
        let result = LocalRideDeletionPolicy.evaluateDelete(
            rawActivityId: rawId,
            items: &items,
            deletedInSession: &deletedInSessionIds
        )
        switch result {
        case .deleted(let fitPath):
            let ridesDir = storeURL.deletingLastPathComponent()
            if let resolvedURL = Self.resolveValidatedFitFileURL(fitPath, ridesDirectoryURL: ridesDir) {
                if FileManager.default.fileExists(atPath: resolvedURL.path) {
                    try? FileManager.default.removeItem(at: resolvedURL)
                }
            }
            persist()
            return .succeeded(status: "deleted")
        case .alreadyDeleted:
            return .succeeded(status: "already_deleted")
        case .blocked(let code, let message),
             .notFound(let code, let message),
             .invalidId(let code, let message):
            return .failed(code: code, message: message)
        }
    }

    /// Builds Bridge v2 `localPendingRides` array matching `apps/main/src/shell/desktop-bridge.ts`
    /// (`uploadStatus: "pending" | "uploading" | "failed"`, `fitAvailable`, `isWalFallback`, etc.).
    func buildBridgePendingRidesPayload(localRecords: [LocalRideRecord] = []) -> [[String: Any]] {
        let ridesDir = storeURL.deletingLastPathComponent()
        return EmbeddedShellContextBuilder.buildLocalPendingRides(
            items: items,
            localRecords: localRecords,
            fitAvailabilityCheck: { path in
                Self.resolveValidatedFitFileURL(path, ridesDirectoryURL: ridesDir) != nil
            }
        )
    }

    func resolveValidatedFitFileURL(_ rawPath: String) -> URL? {
        Self.resolveValidatedFitFileURL(rawPath, ridesDirectoryURL: storeURL.deletingLastPathComponent())
    }

    func uploadExplicitly(
        activityId: String,
        tokenRefresher: SingleFlightTokenRefresher,
        apiOrigin: String,
        owner: String? = nil,
        isCurrent: @escaping @MainActor () -> Bool = { true },
        syncToIntervalsIcu: Bool = false,
        packSelection: PackTelemetryAnalytics.SelectionPayload? = nil,
        onSessionRevoked: (@MainActor () -> Void)? = nil,
        onUploadSucceeded: (@MainActor (_ cloudActivityId: String) -> Void)? = nil
    ) async {
        guard let initialIdx = items.firstIndex(where: { $0.activityId == activityId }) else { return }
        guard !inFlightActivityIds.contains(activityId),
              items[initialIdx].status != .uploading,
              items[initialIdx].status != .uploaded else {
            return
        }

        if CycleKitAuthConstants.community {
            guard isCurrent(), let owner, apiOrigin == CycleKitAuthConstants.defaultApiOrigin,
                  items[initialIdx].uploadOwner == nil || items[initialIdx].uploadOwner == owner else {
                updateItem(activityId: activityId, status: .failed, message: "请使用原账号登录并授权手动上传 FIT")
                return
            }
            items[initialIdx].uploadOwner = owner
        }
        let syncToIntervalsIcu = syncToIntervalsIcu && !CycleKitAuthConstants.community

        // Atomic @MainActor claim BEFORE the first `await` (covers async disk read + network upload)
        // so concurrent double-taps cannot issue duplicate POSTs and deletes are blocked during disk read.
        inFlightActivityIds.insert(activityId)
        defer {
            inFlightActivityIds.remove(activityId)
            if !isCurrent(), item(forActivityId: activityId)?.status == .uploading {
                updateItem(activityId: activityId, status: .pendingLocal, message: "账号已变更，请核对云端上传状态")
            }
        }

        let ridesDir = storeURL.deletingLastPathComponent()
        guard let resolvedFitURL = Self.resolveValidatedFitFileURL(
            items[initialIdx].fitFilePath,
            ridesDirectoryURL: ridesDir
        ) else {
            updateItem(activityId: activityId, status: .failed, message: "本地 .fit 文件不可读取")
            return
        }
        let itemTitle = items[initialIdx].title
        updateItem(activityId: activityId, status: .uploading, message: "正在读取本地 .fit 文件并准备上传…")

        let loadedFitData: Data? = await Task.detached(priority: .userInitiated) {
            try? Data(contentsOf: resolvedFitURL)
        }.value
        guard isCurrent() else { return }
        guard let fitData = loadedFitData, !fitData.isEmpty else {
            updateItem(activityId: activityId, status: .failed, message: "本地 .fit 文件不可读取")
            return
        }

        updateItem(activityId: activityId, status: .uploading, message: "正在上传至 CycleStop 云端…")

        var activeToken: String
        do {
            guard let token = try await tokenRefresher.getValidAccessToken(
                forceRefresh: false,
                trigger: "pending_fit_upload"
            ), !token.isEmpty else {
                updateItem(activityId: activityId, status: .pendingLocal, message: "当前未登录，已安全保留在本机待上传列表")
                return
            }
            guard isCurrent() else { return }
            activeToken = token
        } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
            guard isCurrent() else { return }
            onSessionRevoked?()
            updateItem(activityId: activityId, status: .failed, message: "登录状态已失效，请重新登录后重试上传")
            return
        } catch {
            guard isCurrent() else { return }
            updateItem(activityId: activityId, status: .failed, message: "网络或认证服务暂不可用，已安全保留在本机待上传列表")
            return
        }

        guard let normalizedOrigin = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin),
              let url = URL(string: "\(normalizedOrigin)\(PendingFitUploadContract.uploadPath)") else {
            updateItem(activityId: activityId, status: .failed, message: "云端地址不可用，已安全保留在本机待上传列表")
            return
        }

        let boundary = "CycleStopBoundary-\(UUID().uuidString)"
        let body = PendingFitUploadContract.buildMultipartBody(
            boundary: boundary,
            fitData: fitData,
            title: itemTitle,
            clientActivityId: activityId,
            packSelection: packSelection
        )

        for attempt in 0..<2 {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.httpShouldHandleCookies = false
            req.setValue("Bearer \(activeToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            req.httpBody = body

            do {
                ObservableNetworkActivityCounter.shared.record(.fitUpload)
                let (data, res) = try await CloudTransport.shared.send(req, session: session)
                guard isCurrent() else { return }
                guard let http = res as? HTTPURLResponse else {
                    updateItem(activityId: activityId, status: .failed, message: "云端响应异常，已保留在本地待上传列表")
                    return
                }
                if (300...399).contains(http.statusCode) {
                    updateItem(activityId: activityId, status: .failed, message: "云端重定向被安全拦截，已保留在本地待上传列表")
                    return
                }
                if http.statusCode == 401 {
                    if attempt == 0 {
                        do {
                            guard let rotated = try await tokenRefresher.refreshAfterUnauthorized(
                                failedToken: activeToken,
                                trigger: "pending_fit_upload_401"
                            ), !rotated.isEmpty else {
                                guard isCurrent() else { return }
                                onSessionRevoked?()
                                updateItem(activityId: activityId, status: .failed, message: "登录状态已失效，请重新登录后重试上传")
                                return
                            }
                            guard isCurrent() else { return }
                            activeToken = rotated
                            continue
                        } catch let failure as OAuthFailure where failure.code == .sessionRevoked {
                            guard isCurrent() else { return }
                            onSessionRevoked?()
                            updateItem(activityId: activityId, status: .failed, message: "登录状态已失效，请重新登录后重试上传")
                            return
                        } catch {
                            guard isCurrent() else { return }
                            updateItem(activityId: activityId, status: .failed, message: "网络不可用，已安全保留在本机待上传列表")
                            return
                        }
                    } else {
                        onSessionRevoked?()
                        updateItem(activityId: activityId, status: .failed, message: "登录状态已失效，请重新登录后重试上传")
                        return
                    }
                }
                if (200...299).contains(http.statusCode) {
                    guard let cloudId = PendingFitUploadContract.parseCloudActivityId(from: data) else {
                        updateItem(activityId: activityId, status: .failed, message: "云端返回数据异常，已保留在本地待上传列表")
                        return
                    }
                    updateItem(
                        activityId: activityId,
                        status: .uploaded,
                        message: syncToIntervalsIcu ? "已成功上传至云端，正在同步至 Intervals.icu…" : "已成功上传至云端",
                        cloudActivityId: cloudId
                    )
                    onUploadSucceeded?(cloudId)
                    if syncToIntervalsIcu {
                        let pushed = await pushToIntervalsIcu(
                            cloudActivityId: cloudId,
                            normalizedOrigin: normalizedOrigin,
                            initialToken: activeToken,
                            tokenRefresher: tokenRefresher
                        )
                        updateItem(
                            activityId: activityId,
                            status: .uploaded,
                            message: pushed
                                ? "已上传至云端并提交 Intervals.icu 同步"
                                : "已成功上传至云端（Intervals.icu 同步未完成，可稍后在活动详情重试）",
                            cloudActivityId: cloudId
                        )
                    }
                    return
                }
                updateItem(activityId: activityId, status: .failed, message: "云端暂不可达（HTTP \(http.statusCode)），已保留在本地待上传列表")
                return
            } catch {
                guard isCurrent() else { return }
                updateItem(activityId: activityId, status: .failed, message: "网络不可用，已安全保留在本地待上传列表")
                return
            }
        }
    }

    /// Best-effort secondary Intervals.icu push after primary FIT upload succeeds with a valid `cloudActivityId`.
    /// Never rolls back the primary `.uploaded` state or `cloudActivityId`.
    private func pushToIntervalsIcu(
        cloudActivityId: String,
        normalizedOrigin: String,
        initialToken: String,
        tokenRefresher: SingleFlightTokenRefresher
    ) async -> Bool {
        guard PendingFitUploadContract.isValidCloudActivityId(cloudActivityId),
              let url = URL(string: "\(normalizedOrigin)\(PendingFitUploadContract.intervalsPushPath(cloudActivityId: cloudActivityId))") else {
            return false
        }
        var activeToken = initialToken
        for attempt in 0..<2 {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.httpShouldHandleCookies = false
            req.setValue("Bearer \(activeToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = Data("{}".utf8)
            guard let (_, res) = try? await CloudTransport.shared.send(req, session: session),
                  let http = res as? HTTPURLResponse else {
                return false
            }
            if http.statusCode == 401 && attempt == 0 {
                guard let rotated = try? await tokenRefresher.refreshAfterUnauthorized(failedToken: activeToken),
                      !rotated.isEmpty else {
                    return false
                }
                activeToken = rotated
                continue
            }
            return (200...299).contains(http.statusCode)
        }
        return false
    }

    private func updateItem(
        activityId: String,
        status: FitUploadStatus,
        message: String?,
        cloudActivityId: String? = nil
    ) {
        guard let idx = items.firstIndex(where: { $0.activityId == activityId }) else { return }
        items[idx].status = status
        items[idx].statusMessage = message
        if let cloudActivityId {
            items[idx].cloudActivityId = cloudActivityId
        }
        persist()
    }

    /// Resolves a readable, non-directory, non-empty `.fit` file URL (case-insensitive `.fit` suffix);
    /// rejects non-`.fit` paths (e.g. `db.json`), directories, and 0-byte files on both original and
    /// container-migration fallback `<ridesDirectory>/<safeFilename>` paths.
    nonisolated static func resolveValidatedFitFileURL(
        _ rawPath: String,
        ridesDirectoryURL: URL? = nil
    ) -> URL? {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let fm = FileManager.default

        func isValidFitFile(at url: URL) -> Bool {
            let name = url.lastPathComponent
            guard !name.isEmpty,
                  !name.contains(".."),
                  name.lowercased().hasSuffix(".fit") else {
                return false
            }
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue else {
                return false
            }
            if let attrs = try? fm.attributesOfItem(atPath: url.path),
               let size = attrs[.size] as? NSNumber {
                return size.intValue > 0
            }
            return false
        }

        let directURL = URL(fileURLWithPath: trimmed)
        if isValidFitFile(at: directURL) {
            return directURL
        }

        let fileName = (trimmed as NSString).lastPathComponent
        guard !fileName.isEmpty,
              !fileName.contains(".."),
              !fileName.contains("/"),
              !fileName.contains("\\"),
              fileName.lowercased().hasSuffix(".fit") else {
            return nil
        }
        let fallbackDir: URL
        if let ridesDirectoryURL {
            fallbackDir = ridesDirectoryURL
        } else if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
            fallbackDir = docs.appendingPathComponent(CycleKitAuthConstants.storage.rides, isDirectory: true)
        } else {
            return nil
        }
        let relocatedURL = fallbackDir.appendingPathComponent(fileName)
        return isValidFitFile(at: relocatedURL) ? relocatedURL : nil
    }

    nonisolated static func resolveReadableFitFilePath(
        _ rawPath: String,
        ridesDirectoryURL: URL? = nil
    ) -> String? {
        resolveValidatedFitFileURL(rawPath, ridesDirectoryURL: ridesDirectoryURL)?.path
    }

    static func isSafeActivityId(_ value: String) -> Bool {
        LocalRideDeletionPolicy.isSafeActivityId(value)
    }

    private func load() {
        guard let data = try? Data(contentsOf: storeURL),
              let decoded = try? JSONDecoder().decode([PendingFitUploadItem].self, from: data) else {
            return
        }
        var recoveredInterrrupted = false
        var seenIds: Set<String> = []
        var normalized: [PendingFitUploadItem] = []
        for var item in decoded {
            guard !item.activityId.isEmpty, seenIds.insert(item.activityId).inserted else {
                recoveredInterrrupted = true
                continue
            }
            // Recover crash/termination-interrupted `.uploading` records back to manual `.pendingLocal`
            // without ever issuing automatic network uploads at startup.
            if item.status == .uploading {
                item.status = .pendingLocal
                item.statusMessage = "上次上传未完成，已恢复为待手动上传"
                recoveredInterrrupted = true
            }
            normalized.append(item)
        }
        items = normalized
        if recoveredInterrrupted {
            persist()
        }
    }

    private func persist() {
        let snapshot = items
        let targetURL = storeURL
        ioQueue.async {
            let dir = targetURL.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: targetURL, options: .atomic)
            }
        }
    }
}
