import CryptoKit
import CycleStopCore
import Foundation

/// Offline-first catalog repository reading bundled `cyclekit-catalog/{workouts,segments,worlds}`
/// and merging cloud-synced 245 official workouts cached in `Application Support/cyclekit-data/catalog/official-workouts.json`.
actor OfflineCatalogRepository {
    static let shared = OfflineCatalogRepository()

    private struct ManifestDoc: Decodable {
        let workouts: [String]
        let segments: [String]
        let worlds: [String]
    }

    private var cachedWorkouts: [CatalogWorkout]?
    private var cachedRoutes: [CatalogRoute]?
    private var cachedSnapshot: PlazaCatalogSnapshot?

    private nonisolated var cyclekitDataDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent(CycleKitAuthConstants.storage.dataDirectory, isDirectory: true)
    }

    nonisolated var officialWorkoutsCacheURL: URL {
        cyclekitDataDir
            .appendingPathComponent("catalog", isDirectory: true)
            .appendingPathComponent("official-workouts.json")
    }

    nonisolated var todayStatusCacheURL: URL {
        cyclekitDataDir
            .appendingPathComponent("catalog", isDirectory: true)
            .appendingPathComponent("today-status-cache.json")
    }

    func loadAllWorkouts(forceReload: Bool = false) -> [CatalogWorkout] {
        if !forceReload, let cachedWorkouts { return cachedWorkouts }

        let buildMode = PackBuildMode.parse(Bundle.main.infoDictionary?["CycleStopPackMode"] as? String)
        let manifest = readManifest()
        var merged: [String: CatalogWorkout] = [:]
        if buildMode == .demo {
            for workout in Self.syntheticDemoWorkouts() { merged[workout.id] = workout }
        }

        for name in manifest.workouts {
            if let data = readBundledCatalogData(relativePath: "workouts/\(name)"),
               let wk = CatalogJsonParser.parseWorkout(jsonData: data) {
                merged[wk.id] = wk
            }
        }

        if let cloudData = try? Data(contentsOf: officialWorkoutsCacheURL) {
            for wk in CatalogJsonParser.parseOfficialWorkoutsCache(jsonData: cloudData) {
                merged[wk.id] = wk
            }
        }

        let sorted = merged.values.sorted { a, b in
            if a.catalogRank != b.catalogRank { return a.catalogRank < b.catalogRank }
            return a.id < b.id
        }
        cachedWorkouts = sorted
        cachedSnapshot = nil
        return sorted
    }

    func loadPlazaSnapshot(forceReload: Bool = false) -> PlazaCatalogSnapshot {
        if !forceReload, let cachedSnapshot { return cachedSnapshot }
        let workouts = loadAllWorkouts(forceReload: forceReload)
        let snap = CoursePlazaModel.buildCatalogSnapshot(workouts)
        cachedSnapshot = snap
        return snap
    }

    func loadSceneGroups(forceReload: Bool = false) -> [SceneGroup] {
        let buildMode = PackBuildMode.parse(Bundle.main.infoDictionary?["CycleStopPackMode"] as? String)
        if buildMode == .demo {
            let openRoot = Bundle.main.resourceURL?.appendingPathComponent("open-packs", isDirectory: true)
            let loaded = openRoot.map { OpenAssetPackLoader.loadBundledOpenPacks(openPacksRootURL: $0) }
            let scenePacks = loaded?.packs.filter { $0.type == .scene } ?? []
            return loadSceneGroups(
                buildMode: .demo,
                openPacksRootURL: openRoot,
                scenePacks: scenePacks,
                forceReload: forceReload
            )
        }
        let routes = loadRoutes(forceReload: forceReload)
        return SegmentsCatalogModel.groupRoutesByScene(routes)
    }

    /// Registry-aware scene loader:
    /// - In `.demo` mode: exclusively reads validated `SceneRegistry` packs & `open-packs/segments/*.json`
    ///   with zero dependency on official 11 worlds.
    /// - In `.official` mode: keeps the 11 official worlds intact and appends validated local community scene packs.
    func loadSceneGroups(
        buildMode: PackBuildMode,
        openPacksRootURL: URL?,
        scenePacks: [ValidatedOpenPack],
        forceReload: Bool = false
    ) -> [SceneGroup] {
        let openRoutes = loadOpenPackRoutes(openPacksRootURL: openPacksRootURL, scenePacks: scenePacks)
        if buildMode == .demo {
            return SegmentsCatalogModel.groupRoutesByScene(
                openRoutes,
                scenePacks: scenePacks,
                allowDemoSceneEntryFallback: false
            )
        }
        let officialRoutes = loadRoutes(forceReload: forceReload, includeSynthetic: false)
        let localScenePacks = scenePacks.filter { $0.source == .local && !($0.segmentId?.hasPrefix("csp-synth-") ?? false) }
        let localRoutes = openRoutes.filter { $0.packSource == .local && !$0.segmentId.hasPrefix("csp-synth-") }
        return SegmentsCatalogModel.groupRoutesByScene(
            officialRoutes + localRoutes,
            scenePacks: localScenePacks,
            allowDemoSceneEntryFallback: false
        )
    }

    func loadOpenPackRoutes(
        openPacksRootURL: URL?,
        scenePacks: [ValidatedOpenPack]
    ) -> [CatalogRoute] {
        var routes: [CatalogRoute] = []
        for pack in scenePacks where pack.type == .scene {
            if pack.source == .local {
                // Local sandbox packs MUST NEVER borrow bundled open-packs/segments/<id>.json by ID.
                let localRoutes = CatalogJsonParser.buildRoutesFromScenePack(pack)
                    .filter { OpenPackRegistryManager.isRouteGeometryFiniteAndValid($0) }
                routes.append(contentsOf: localRoutes)
                continue
            }

            if pack.source == .demo, let segId = pack.segmentId, !segId.isEmpty {
                // Demo scene packs require a verified generated open-packs/segments/<segId>.json;
                // if missing or mismatched, DO NOT silently downgrade to synthetic scene.json geometry.
                guard !segId.contains("/"),
                      !segId.contains("\\"),
                      !segId.contains(".."),
                      let root = openPacksRootURL else {
                    continue
                }
                let segURL = root
                    .appendingPathComponent("segments", isDirectory: true)
                    .appendingPathComponent("\(segId).json")
                guard let data = try? Data(contentsOf: segURL),
                      let parsed = CatalogJsonParser.parseSegmentRoute(
                        jsonData: data,
                        includeSynthetic: true,
                        packSource: pack.source,
                        attribution: pack.attribution,
                        packSelectionKey: pack.selectionKey
                      ),
                      parsed.segmentId == segId,
                      OpenPackRegistryManager.isRouteGeometryFiniteAndValid(parsed) else {
                    continue
                }
                if let sceneSeg = pack.sceneEntry?.segments.first {
                    let expectedDistM = Double(max(0, sceneSeg.endDistanceMm - sceneSeg.startDistanceMm)) / 1000.0
                    let expectedAscentM = Double(max(0, sceneSeg.totalAscentMm)) / 1000.0
                    let distTol = max(50.0, expectedDistM * 0.05)
                    let ascentTol = max(25.0, expectedAscentM * 0.15)
                    guard abs(parsed.distanceMeters - expectedDistM) <= distTol,
                          abs(parsed.elevationGainMeters - expectedAscentM) <= ascentTol else {
                        continue
                    }
                }
                routes.append(parsed)
                continue
            }

            let fallbackRoutes = CatalogJsonParser.buildRoutesFromScenePack(pack)
                .filter { OpenPackRegistryManager.isRouteGeometryFiniteAndValid($0) }
            routes.append(contentsOf: fallbackRoutes)
        }
        return routes
    }

    func loadRoutes(forceReload: Bool = false, includeSynthetic: Bool = true) -> [CatalogRoute] {
        let buildMode = PackBuildMode.parse(Bundle.main.infoDictionary?["CycleStopPackMode"] as? String)
        let allowSynthetic = includeSynthetic && buildMode != .official
        if !forceReload, let cachedRoutes { return cachedRoutes }

        let manifest = readManifest()
        var parsed: [CatalogRoute] = []
        for name in manifest.segments {
            if !allowSynthetic && name.hasPrefix("csp-synth-") {
                continue
            }
            if let data = readBundledCatalogData(relativePath: "segments/\(name)"),
               let route = CatalogJsonParser.parseSegmentRoute(jsonData: data, includeSynthetic: allowSynthetic) {
                if !allowSynthetic && route.segmentId.hasPrefix("csp-synth-") {
                    continue
                }
                parsed.append(route)
            }
        }
        parsed.sort { a, b in
            if a.featured != b.featured { return a.featured && !b.featured }
            return a.id < b.id
        }
        cachedRoutes = parsed
        return parsed
    }

    private static func syntheticDemoWorkouts() -> [CatalogWorkout] {
        [
            CatalogWorkout(
                id: "csp-demo-endurance-30",
                title: "公开示范 · 有氧耐力 30′",
                category: "ENDURANCE",
                description: "纯合成离线耐力示范课程，适用于公开示范模式 ERG / FreeRide 骑行验证。",
                durationSeconds: 1800,
                loadPoints: 34,
                intensityFactor: 0.72,
                primaryZone: 2,
                primarySectionId: "endurance",
                recommendedTrainerMode: "erg",
                difficultyLevel: 2,
                keyStructure: "5′ 热身 + 20′ 耐力 + 5′ 冷身",
                catalogRank: 1,
                steps: [
                    CatalogWorkoutStep(id: "d1", name: "热身", durationSeconds: 300, targetPowerFraction: 0.55, rampStartFraction: 0.45, rampEndFraction: 0.65, phase: "WARMUP"),
                    CatalogWorkoutStep(id: "d2", name: "有氧耐力", durationSeconds: 1200, targetPowerFraction: 0.72, phase: "WORK"),
                    CatalogWorkoutStep(id: "d3", name: "冷身", durationSeconds: 300, targetPowerFraction: 0.50, rampStartFraction: 0.60, rampEndFraction: 0.42, phase: "COOLDOWN")
                ],
                executionSource: .plannedCustomSteps
            ),
            CatalogWorkout(
                id: "csp-demo-tempo-climb-24",
                title: "公开示范 · 节奏爬坡 24′",
                category: "TEMPO",
                description: "纯合成离线节奏爬坡示范课程，展示标准功率 SP 与训练负荷预览。",
                durationSeconds: 1440,
                loadPoints: 38,
                intensityFactor: 0.84,
                primaryZone: 3,
                primarySectionId: "tempo",
                recommendedTrainerMode: "either",
                difficultyLevel: 3,
                keyStructure: "4′ 热身 + 2×8′ 节奏 + 4′ 冷身",
                catalogRank: 2,
                steps: [
                    CatalogWorkoutStep(id: "t1", name: "热身", durationSeconds: 240, targetPowerFraction: 0.56, phase: "WARMUP"),
                    CatalogWorkoutStep(id: "t2", name: "节奏段 1", durationSeconds: 480, targetPowerFraction: 0.84, phase: "WORK"),
                    CatalogWorkoutStep(id: "t3", name: "恢复", durationSeconds: 120, targetPowerFraction: 0.58, phase: "RECOVERY"),
                    CatalogWorkoutStep(id: "t4", name: "节奏段 2", durationSeconds: 480, targetPowerFraction: 0.86, phase: "WORK"),
                    CatalogWorkoutStep(id: "t5", name: "冷身", durationSeconds: 120, targetPowerFraction: 0.48, phase: "COOLDOWN")
                ],
                executionSource: .plannedCustomSteps
            )
        ]
    }

    func invalidateWorkoutsCache() {
        cachedWorkouts = nil
        cachedSnapshot = nil
    }

    private func readManifest() -> ManifestDoc {
        if let data = readBundledCatalogData(relativePath: "manifest.json"),
           let doc = try? JSONDecoder().decode(ManifestDoc.self, from: data) {
            return doc
        }
        return ManifestDoc(workouts: [], segments: [], worlds: [])
    }

    private func readBundledCatalogData(relativePath: String) -> Data? {
        let clean = relativePath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !clean.contains("..") else { return nil }
        let ns = ("cyclekit-catalog/" + clean) as NSString
        let dir = ns.deletingLastPathComponent
        let file = ns.lastPathComponent
        let ext = (file as NSString).pathExtension
        let stem = (file as NSString).deletingPathExtension
        if let url = Bundle.main.url(
            forResource: stem,
            withExtension: ext.isEmpty ? nil : ext,
            subdirectory: dir
        ), let data = try? Data(contentsOf: url) {
            return data
        }
        if let root = Bundle.main.resourceURL {
            let direct = root.appendingPathComponent("cyclekit-catalog").appendingPathComponent(clean)
            return try? Data(contentsOf: direct)
        }
        return nil
    }
}

/// Cloud official 245-workout sync client (`GET /platform/api/v1/workouts/official`) with ETag + SHA-256 verification.
actor OfficialCatalogSyncClient {
    enum SyncStatus: Sendable, Equatable {
        case updated(count: Int)
        case notModified(count: Int)
        case unauthenticated
        case failed(String)
    }

    private let tokenRefresher: SingleFlightTokenRefresher
    private let repository: OfflineCatalogRepository
    private let session: URLSession

    init(
        tokenRefresher: SingleFlightTokenRefresher,
        repository: OfflineCatalogRepository = .shared
    ) {
        self.tokenRefresher = tokenRefresher
        self.repository = repository
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.timeoutIntervalForRequest = 12
        self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
    }

    func syncOfficialWorkouts(apiOrigin: String, force: Bool = false) async -> SyncStatus {
        guard var token = try? await tokenRefresher.getValidAccessToken(forceRefresh: false), !token.isEmpty else {
            return .unauthenticated
        }
        guard let base = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin),
              let indexURL = URL(string: "\(base)/platform/api/v1/workouts/official") else {
            return .failed("云端课程地址无效")
        }

        let cacheURL = repository.officialWorkoutsCacheURL
        let priorRoot = (try? Data(contentsOf: cacheURL))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let priorEtag = (!force) ? (priorRoot?["etag"] as? String) : nil

        do {
            var (data, http) = try await authedGet(url: indexURL, token: token, ifNoneMatch: priorEtag)
            if http.statusCode == 401,
               let rotated = try? await tokenRefresher.refreshAfterUnauthorized(failedToken: token),
               !rotated.isEmpty {
                token = rotated
                (data, http) = try await authedGet(url: indexURL, token: token, ifNoneMatch: priorEtag)
            }
            if http.statusCode == 304 {
                let count = (priorRoot?["entries"] as? [[String: Any]])?.count ?? 0
                return .notModified(count: count)
            }
            if http.statusCode == 401 { return .unauthenticated }
            guard http.statusCode == 200,
                  let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                return .failed("官方课程索引拉取失败（HTTP \(http.statusCode)）")
            }

            let payload = (root["ok"] as? Bool == true ? (root["data"] as? [String: Any]) : nil) ?? root
            guard let rawItems = (payload["items"] as? [[String: Any]]) ?? (payload["entries"] as? [[String: Any]]),
                  !rawItems.isEmpty, rawItems.count <= 500 else {
                return .failed("官方课程索引为空或格式无效")
            }

            var priorById: [String: [String: Any]] = [:]
            if let priorEntries = priorRoot?["entries"] as? [[String: Any]] {
                for entry in priorEntries {
                    if let item = entry["item"] as? [String: Any],
                       let wid = (item["workoutId"] as? String) ?? (item["id"] as? String) {
                        priorById[wid] = entry
                    }
                }
            }

            struct PendingDetailFetch: Sendable {
                let index: Int
                let workoutId: String
                let expectedHash: String
                let detailURL: URL
            }

            var verifiedByIndex: [Int: [String: Any]] = [:]
            var pendingFetches: [PendingDetailFetch] = []
            var rawItemsByIndex: [Int: (itemObj: [String: Any], projection: Any?)] = [:]

            for (idx, rawItem) in rawItems.enumerated() {
                let itemObj = (rawItem["item"] as? [String: Any]) ?? rawItem
                guard let wid = ((itemObj["workoutId"] as? String) ?? (itemObj["id"] as? String))?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !wid.isEmpty,
                      let expectedHash = (itemObj["contentHash"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      expectedHash.hasPrefix("sha256:") else {
                    continue
                }
                let rev = (itemObj["revision"] as? NSNumber)?.int64Value ?? 1
                let projection = itemObj["plazaProjection"] ?? rawItem["plazaProjection"]
                rawItemsByIndex[idx] = (itemObj, projection)

                if let cached = priorById[wid],
                   let cachedItem = cached["item"] as? [String: Any],
                   let cachedHash = cachedItem["contentHash"] as? String,
                   let cachedPayload = cached["canonicalPayload"] as? String,
                   ((cachedItem["revision"] as? NSNumber)?.int64Value ?? 1) == rev,
                   cachedHash == expectedHash,
                   Self.verifySha256(payload: cachedPayload, expected: expectedHash) {
                    var nextEntry: [String: Any] = ["item": itemObj, "canonicalPayload": cachedPayload]
                    if let projection { nextEntry["plazaProjection"] = projection }
                    verifiedByIndex[idx] = nextEntry
                    continue
                }

                let encodedId = wid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? wid
                if let detailURL = URL(string: "\(base)/platform/api/v1/workouts/official/\(encodedId)") {
                    pendingFetches.append(PendingDetailFetch(index: idx, workoutId: wid, expectedHash: expectedHash, detailURL: detailURL))
                }
            }

            // Bounded concurrent detail fetches (max 8 in-flight) for fast 245-workout sync
            if !pendingFetches.isEmpty {
                let activeToken = token
                let fetchedPayloads: [(Int, String, Data?)] = await withTaskGroup(of: (Int, String, Data?)?.self) { group in
                    var results: [(Int, String, Data?)] = []
                    var iterator = pendingFetches.makeIterator()
                    let maxConcurrent = 8

                    for _ in 0..<maxConcurrent {
                        if let next = iterator.next() {
                            group.addTask {
                                await self.fetchVerifiedDetail(next.detailURL, token: activeToken, expectedHash: next.expectedHash, index: next.index)
                            }
                        }
                    }

                    while let outcome = await group.next() {
                        if let valid = outcome {
                            results.append(valid)
                        }
                        if let next = iterator.next() {
                            group.addTask {
                                await self.fetchVerifiedDetail(next.detailURL, token: activeToken, expectedHash: next.expectedHash, index: next.index)
                            }
                        }
                    }
                    return results
                }

                for (idx, canonical, projectionData) in fetchedPayloads {
                    guard let meta = rawItemsByIndex[idx] else { continue }
                    var nextEntry: [String: Any] = ["item": meta.itemObj, "canonicalPayload": canonical]
                    if let p = meta.projection {
                        nextEntry["plazaProjection"] = p
                    } else if let pData = projectionData,
                              let pObj = try? JSONSerialization.jsonObject(with: pData) {
                        nextEntry["plazaProjection"] = pObj
                    }
                    verifiedByIndex[idx] = nextEntry
                }
            }

            let verifiedEntries: [[String: Any]] = verifiedByIndex.keys.sorted().compactMap { verifiedByIndex[$0] }
            guard !verifiedEntries.isEmpty, verifiedEntries.count == rawItems.count else { return .failed("无通过校验的官方课程") }
            let doc: [String: Any] = [
                "version": 1,
                "catalogVersion": (payload["catalogVersion"] as? String) ?? ISO8601DateFormatter().string(from: Date()),
                "etag": http.value(forHTTPHeaderField: "ETag") ?? NSNull(),
                "syncedAt": ISO8601DateFormatter().string(from: Date()),
                "entries": verifiedEntries
            ]
            let outData = try JSONSerialization.data(withJSONObject: doc, options: [])
            try FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try outData.write(to: cacheURL, options: .atomic)
            await repository.invalidateWorkoutsCache()
            return .updated(count: verifiedEntries.count)
        } catch {
            return .failed(TokenRedactor.redactLogText(error.localizedDescription))
        }
    }

    private func authedGet(url: URL, token: String, ifNoneMatch: String?) async throws -> (Data, HTTPURLResponse) {
        ObservableNetworkActivityCounter.shared.record(.catalogSync)
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let ifNoneMatch, !ifNoneMatch.isEmpty {
            req.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }
        let (data, response) = try await CloudTransport.shared.send(req, session: session)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        return (data, http)
    }

    private func fetchVerifiedDetail(_ url: URL, token: String, expectedHash: String, index: Int) async -> (Int, String, Data?)? {
        var dReq = URLRequest(url: url)
        dReq.httpMethod = "GET"
        dReq.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        dReq.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (dData, dRes) = try? await tokenRefresher.read(dReq, token: token, session: session),
              let dHttp = dRes as? HTTPURLResponse, dHttp.statusCode == 200,
              let dRoot = try? JSONSerialization.jsonObject(with: dData) as? [String: Any] else {
            return nil
        }
        let dPayload = (dRoot["ok"] as? Bool == true ? (dRoot["data"] as? [String: Any]) : nil) ?? dRoot
        guard dPayload["contentHash"] == nil || dPayload["contentHash"] as? String == expectedHash,
              let canonical = dPayload["canonicalPayload"] as? String,
              Self.verifySha256(payload: canonical, expected: expectedHash) else {
            return nil
        }
        var projData: Data? = nil
        if let p = dPayload["plazaProjection"], JSONSerialization.isValidJSONObject(p) {
            projData = try? JSONSerialization.data(withJSONObject: p)
        }
        return (index, canonical, projData)
    }

    private static func verifySha256(payload: String, expected: String) -> Bool {
        WorkoutWire.verified(payload, hash: expected) != nil
    }
}

/// Cloud Today Status & 14-day Planned Workouts client (`day-training`, `athlete/wellness`, `planned-workouts`).
actor TodayStatusAndScheduleClient {
    private let tokenRefresher: SingleFlightTokenRefresher
    private let repository: OfflineCatalogRepository
    private let session: URLSession

    init(
        tokenRefresher: SingleFlightTokenRefresher,
        repository: OfflineCatalogRepository = .shared
    ) {
        self.tokenRefresher = tokenRefresher
        self.repository = repository
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.timeoutIntervalForRequest = 12
        self.session = URLSession(configuration: cfg, delegate: NoRedirectSessionDelegate(), delegateQueue: nil)
    }

    func loadCachedSnapshot() -> TodayStatusSnapshot? {
        guard !CycleKitAuthConstants.community else { return nil }
        let url = repository.todayStatusCacheURL
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        guard let validated = TodayStatusSnapshot.decodeValidatedCacheSnapshot(from: data) else {
            // Invalidate & remove stale 805 / pre-v2 cache files so pre-fix ratios can never load.
            try? FileManager.default.removeItem(at: url)
            return nil
        }
        return validated
    }

    func fetchLiveSnapshot(apiOrigin: String, baselineFtpWatts: Int) async -> TodayStatusSnapshot? {
        guard let token = try? await tokenRefresher.getValidAccessToken(forceRefresh: false), !token.isEmpty else {
            return loadCachedSnapshot()
        }
        guard let base = EmbeddedFetchAllowlist.normalizeAllowedOrigin(apiOrigin) else {
            return loadCachedSnapshot()
        }

        let cal = Calendar.current
        let today = Date()
        let todayIso = TodayHomeModel.isoDateString(from: today, calendar: cal)
        let start60 = cal.date(byAdding: .day, value: -59, to: today) ?? today
        let start60Iso = TodayHomeModel.isoDateString(from: start60, calendar: cal)
        let end14 = cal.date(byAdding: .day, value: 13, to: today) ?? today
        let end14Iso = TodayHomeModel.isoDateString(from: end14, calendar: cal)

        async let dayTrainingData = authedGet(
            urlString: "\(base)/platform/api/v1/main/day-training?from=\(todayIso)&to=\(todayIso)",
            token: token
        )
        async let wellnessData: Data? = CycleKitAuthConstants.community ? nil : authedGet(
            urlString: "\(base)/platform/api/v1/main/athlete/wellness?from=\(start60Iso)&to=\(todayIso)",
            token: token
        )
        async let plannedData = authedGet(
            urlString: "\(base)/platform/api/v1/main/planned-workouts?from=\(todayIso)&to=\(end14Iso)",
            token: token
        )

        let (dtData, wData, pData) = await (dayTrainingData, wellnessData, plannedData)
        guard dtData != nil || wData != nil || pData != nil else {
            return loadCachedSnapshot()
        }

        let dt = dtData.map { TodayStatusParser.parseDayTraining(jsonData: $0, todayIso: todayIso) }
            ?? DayTrainingParsed(ctl: nil, atl: nil, tsb: nil, tsbPercent: nil, todayRiddenLoad: 0)
        let wl = wData.map { TodayStatusParser.parseWellness60d(jsonData: $0, todayIso: todayIso) }
            ?? WellnessParsed(hrv: WellnessBaselineMetric(), rhr: WellnessBaselineMetric(), sleepTodaySeconds: nil, sleep7dAvgSeconds: nil, latestWeightKg: nil)
        let pl = pData.map {
            TodayStatusParser.parsePlannedWorkouts14d(jsonData: $0, todayIso: todayIso, baselineFtpWatts: baselineFtpWatts)
        } ?? PlannedWorkoutsParsed(schedule14d: [], todayPlannedRemainingLoad: 0)
        let cls = TodayStatusParser.classifyTrainingStatus(tsb: dt.tsb, hrv: wl.hrv)

        let snapshot = TodayStatusSnapshot(
            fetchedAtEpochMs: Int64(Date().timeIntervalSince1970 * 1000),
            fromOfflineCache: false,
            ctl: dt.ctl,
            atl: dt.atl,
            tsb: dt.tsb,
            tsbPercent: dt.tsbPercent,
            statusLabel: cls.statusLabel,
            statusTone: cls.statusTone,
            recoveryAdvice: cls.recoveryAdvice,
            todayRiddenLoad: dt.todayRiddenLoad,
            todayPlannedRemainingLoad: pl.todayPlannedRemainingLoad,
            hrv: wl.hrv,
            rhr: wl.rhr,
            sleepTodaySeconds: wl.sleepTodaySeconds,
            sleep7dAvgSeconds: wl.sleep7dAvgSeconds,
            latestWeightKg: wl.latestWeightKg,
            schedule14d: pl.schedule14d
        )

        if !CycleKitAuthConstants.community, let encoded = try? JSONEncoder().encode(snapshot) {
            let cacheURL = repository.todayStatusCacheURL
            try? FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? encoded.write(to: cacheURL, options: .atomic)
        }
        return snapshot
    }

    private func authedGet(urlString: String, token: String) async -> Data? {
        guard let url = URL(string: urlString) else { return nil }
        ObservableNetworkActivityCounter.shared.record(.todayStatus)
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, res) = try? await tokenRefresher.read(req, token: token, session: session),
              let http = res as? HTTPURLResponse,
              (200...299).contains(http.statusCode) else {
            return nil
        }
        return data
    }
}
