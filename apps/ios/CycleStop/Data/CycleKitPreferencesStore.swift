import Combine
import CycleStopCore
import Foundation

enum HomeHeroArt: String, CaseIterable, Sendable, Identifiable {
    case studio
    case outdoor
    case alpine

    var id: String { rawValue }

    var labelZh: String {
        switch self {
        case .studio: return "阳光训练室"
        case .outdoor: return "户外公路"
        case .alpine: return "破晓山道"
        }
    }

    var assetSubpath: String {
        switch self {
        case .studio: return "design-v2/home-studio-v2-hero.jpg"
        case .outdoor: return "design-v2/home-outdoor-hero.jpg"
        case .alpine: return "design-v2/home-dawn-road-hero.jpg"
        }
    }
}

/// UserDefaults-backed persistent rider preferences (FTP, weight, hero artwork, appearance, favorites).
@MainActor
final class CycleKitPreferencesStore: ObservableObject {
    private enum Keys {
        static let heroArt = "cs.pref.heroArt"
        static let ftpWatts = "cs.pref.ftpWatts"
        static let riderWeightKg = "cs.pref.riderWeightKg"
        static let safetyMaxErgWatts = "cs.pref.safetyMaxErgWatts"
        static let companionSceneId = "cs.pref.companionSceneId"
        static let favoriteWorkoutIds = "cs.pref.favoriteWorkoutIds"
        static let riderAppearance = "cs.pref.riderAppearance"
        static let earnedSceneIds = "cs.pref.earnedSceneIds"
        static let localRecords = "cs.pref.localRecords"
        static let graphics = "cs.pref.graphics"
        static let graphicsRuntime = "cs.runtime.graphicsSnapshot"
        static let sceneAtmospheres = SceneWeatherCatalog.preferencesStorageKey
        static let sceneRoamEnabled = "cs.pref.sceneRoamEnabled"
    }

    private let defaults: UserDefaults
    private let persistQueue = DispatchQueue(label: "cn.cyclestop.cyclekit.prefs-io", qos: .utility)
    let resolvedAutoPreset: BaseGraphicsPreset
    let deviceMaxPixels: Int

    @Published var heroArt: HomeHeroArt {
        didSet { defaults.set(heroArt.rawValue, forKey: Keys.heroArt) }
    }
    @Published var ftpWatts: Int {
        didSet {
            let clamped = LaunchPreparationMath.clampFtpWatts(ftpWatts)
            if clamped != ftpWatts { ftpWatts = clamped; return }
            defaults.set(clamped, forKey: Keys.ftpWatts)
        }
    }
    @Published var riderWeightKg: Double {
        didSet {
            let clamped = min(max(riderWeightKg, 35.0), 150.0)
            defaults.set(clamped, forKey: Keys.riderWeightKg)
        }
    }
    @Published var safetyMaxErgWatts: Int {
        didSet {
            let clamped = min(max(safetyMaxErgWatts, 100), 2000)
            defaults.set(clamped, forKey: Keys.safetyMaxErgWatts)
        }
    }
    @Published var selectedCompanionSceneId: String {
        didSet { defaults.set(selectedCompanionSceneId, forKey: Keys.companionSceneId) }
    }
    @Published var favoriteWorkoutIds: Set<String> {
        didSet { defaults.set(Array(favoriteWorkoutIds), forKey: Keys.favoriteWorkoutIds) }
    }
    @Published var riderAppearance: RiderAppearanceState {
        didSet {
            let snapshot = riderAppearance
            nonisolated(unsafe) let store = defaults
            persistQueue.async {
                if let data = try? JSONEncoder().encode(snapshot) {
                    store.set(data, forKey: Keys.riderAppearance)
                }
            }
        }
    }
    @Published var earnedSceneIds: Set<String> {
        didSet { defaults.set(Array(earnedSceneIds), forKey: Keys.earnedSceneIds) }
    }
    @Published var localRecords: [LocalRideRecord] {
        didSet {
            let snapshot = localRecords
            nonisolated(unsafe) let store = defaults
            persistQueue.async {
                if let data = try? JSONEncoder().encode(snapshot) {
                    store.set(data, forKey: Keys.localRecords)
                }
            }
        }
    }
    @Published var graphics: GraphicsPreferences {
        didSet {
            let snapshot = graphics
            nonisolated(unsafe) let store = defaults
            persistQueue.async {
                if let data = try? JSONEncoder().encode(snapshot) {
                    store.set(data, forKey: Keys.graphics)
                }
            }
        }
    }
    @Published var graphicsRuntime: GraphicsRuntimeSnapshot {
        didSet {
            // P2-02: Only persist non-live (`last_trial` / `none`) snapshots to disk; live stays strictly in-memory.
            guard graphicsRuntime.snapshotType != .live else { return }
            var snapshot = graphicsRuntime
            snapshot.sessionActive = false
            let persistedSnapshot = snapshot
            nonisolated(unsafe) let store = defaults
            persistQueue.async {
                if let data = try? JSONEncoder().encode(persistedSnapshot) {
                    store.set(data, forKey: Keys.graphicsRuntime)
                }
            }
        }
    }

    @Published var sceneAtmospherePreferences: [String: String] {
        didSet {
            let snapshot = sceneAtmospherePreferences
            nonisolated(unsafe) let store = defaults
            persistQueue.async {
                if let data = try? JSONEncoder().encode(snapshot) {
                    store.set(data, forKey: Keys.sceneAtmospheres)
                }
            }
        }
    }

    @Published var sceneRoamEnabled: Bool {
        didSet { defaults.set(sceneRoamEnabled, forKey: Keys.sceneRoamEnabled) }
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let memBytes = ProcessInfo.processInfo.physicalMemory
        let autoPreset = GraphicsSettingsResolver.defaultAutoPreset(physicalMemoryBytes: memBytes)
        self.resolvedAutoPreset = autoPreset
        self.deviceMaxPixels = GraphicsSettingsResolver.deviceMaxPixels(physicalMemoryBytes: memBytes)
        let rawHero = defaults.string(forKey: Keys.heroArt) ?? HomeHeroArt.studio.rawValue
        self.heroArt = HomeHeroArt(rawValue: rawHero) ?? .studio
        let savedFtp = defaults.integer(forKey: Keys.ftpWatts)
        self.ftpWatts = savedFtp > 0 ? LaunchPreparationMath.clampFtpWatts(savedFtp) : 250
        let savedWeight = defaults.double(forKey: Keys.riderWeightKg)
        self.riderWeightKg = savedWeight >= 35.0 ? savedWeight : 70.0
        let savedMaxErg = defaults.integer(forKey: Keys.safetyMaxErgWatts)
        self.safetyMaxErgWatts = savedMaxErg >= 100 ? min(savedMaxErg, 2000) : 1000
        self.selectedCompanionSceneId = defaults.string(forKey: Keys.companionSceneId) ?? "longjing"
        self.favoriteWorkoutIds = Set(defaults.stringArray(forKey: Keys.favoriteWorkoutIds) ?? [])
        if let appData = defaults.data(forKey: Keys.riderAppearance),
           let decoded = try? JSONDecoder().decode(RiderAppearanceState.self, from: appData) {
            self.riderAppearance = decoded
        } else {
            self.riderAppearance = .default
        }
        self.earnedSceneIds = Set(defaults.stringArray(forKey: Keys.earnedSceneIds) ?? [])
        if let recData = defaults.data(forKey: Keys.localRecords),
           let decoded = try? JSONDecoder().decode([LocalRideRecord].self, from: recData) {
            self.localRecords = decoded
        } else {
            self.localRecords = []
        }
        if let gfxData = defaults.data(forKey: Keys.graphics) {
            self.graphics = GraphicsSettingsResolver.decodePreferences(
                from: gfxData,
                resolvedAutoPreset: autoPreset
            )
        } else {
            self.graphics = GraphicsSettingsResolver.defaultPreferences(resolvedAutoPreset: autoPreset)
        }
        if let rtData = defaults.data(forKey: Keys.graphicsRuntime),
           var decoded = try? JSONDecoder().decode(GraphicsRuntimeSnapshot.self, from: rtData) {
            decoded.resolvedAutoPreset = autoPreset
            decoded.sessionActive = false
            if decoded.snapshotType == .live {
                decoded.snapshotType = .lastTrial
            }
            self.graphicsRuntime = decoded
        } else {
            self.graphicsRuntime = GraphicsRuntimeSnapshot(resolvedAutoPreset: autoPreset)
        }
        if let atmoData = defaults.data(forKey: Keys.sceneAtmospheres),
           let decoded = try? JSONDecoder().decode([String: String].self, from: atmoData) {
            self.sceneAtmospherePreferences = decoded
        } else {
            self.sceneAtmospherePreferences = [:]
        }
        self.sceneRoamEnabled = defaults.bool(forKey: Keys.sceneRoamEnabled)
    }

    func atmosphereId(forWorldId worldOrSegmentId: String?) -> String? {
        SceneWeatherCatalog.resolvedOption(
            forWorldId: worldOrSegmentId,
            preferences: sceneAtmospherePreferences
        )?.id
    }

    func setAtmosphereId(_ presetId: String, forWorldId worldOrSegmentId: String?) {
        guard let canonical = SceneWeatherCatalog.canonicalWorldKey(forWorldId: worldOrSegmentId) else { return }
        let normalized = presetId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return }
        if sceneAtmospherePreferences[canonical] != normalized {
            sceneAtmospherePreferences[canonical] = normalized
        }
    }

    func toggleFavorite(workoutId: String) {
        if favoriteWorkoutIds.contains(workoutId) {
            favoriteWorkoutIds.remove(workoutId)
        } else {
            favoriteWorkoutIds.insert(workoutId)
        }
    }
}
