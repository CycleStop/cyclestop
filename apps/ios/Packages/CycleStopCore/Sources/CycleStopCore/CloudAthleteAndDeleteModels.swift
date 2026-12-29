import Foundation

// MARK: - Cloud Account & Athlete Physiological Profile Parser (Mirror of Android AccountProfileClient)

public struct CloudAthleteProfileInfo: Sendable, Equatable {
    public let ftpWatts: Int?
    public let ftpOutOfRange: Bool
    public let ftpSource: String?
    public let weightKg: Double?
    public let updatedAt: String?

    public init(
        ftpWatts: Int?,
        ftpOutOfRange: Bool = false,
        ftpSource: String? = nil,
        weightKg: Double? = nil,
        updatedAt: String? = nil
    ) {
        self.ftpWatts = ftpWatts
        self.ftpOutOfRange = ftpOutOfRange
        self.ftpSource = ftpSource
        self.weightKg = weightKg
        self.updatedAt = updatedAt
    }
}

public struct CloudAccountBootstrapInfo: Sendable, Equatable {
    public let userId: String?
    public let displayName: String?

    public init(userId: String?, displayName: String?) {
        self.userId = userId
        self.displayName = displayName
    }
}

public enum CloudProfileParser {
    public static let minCloudFtpWatts: Int = 100
    public static let maxCloudFtpWatts: Int = 500
    public static let minCloudWeightKg: Double = 30.0
    public static let maxCloudWeightKg: Double = 200.0

    /// Parses Platform `GET /platform/api/v1/main/athlete` responses (both `{ ok: true, data: { athlete } }`
    /// and direct `{ athlete }` shapes) enforcing strict FTP (`100...500`) and weight (`30...200 kg`) bounds.
    public static func parseAthleteProfile(jsonData: Data) -> CloudAthleteProfileInfo? {
        guard let root = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return nil
        }
        let dataObj: [String: Any]
        if root["ok"] as? Bool == true, let d = root["data"] as? [String: Any] {
            dataObj = d
        } else {
            dataObj = root
        }
        guard dataObj.keys.contains("athlete") else { return nil }
        if dataObj["athlete"] is NSNull {
            return CloudAthleteProfileInfo(ftpWatts: nil)
        }
        guard let athlete = dataObj["athlete"] as? [String: Any],
              let power = athlete["powerState"] as? [String: Any],
              power.keys.contains("ftpWatts") else {
            return nil
        }

        let rawFtp = power["ftpWatts"]
        let isExplicitNull = rawFtp == nil || rawFtp is NSNull
        let parsedFtp = isExplicitNull ? nil : parseStrictFtp(rawFtp)
        let outOfRange = !isExplicitNull && parsedFtp == nil

        let ftpSource = (power["ftpSource"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let basic = athlete["basicState"] as? [String: Any]
        let parsedWeight = basic.flatMap { parseStrictWeight($0["weightKg"]) }
        let updatedAt = (athlete["updatedAt"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

        return CloudAthleteProfileInfo(
            ftpWatts: parsedFtp,
            ftpOutOfRange: outOfRange,
            ftpSource: ftpSource?.isEmpty == true ? nil : ftpSource,
            weightKg: parsedWeight,
            updatedAt: updatedAt?.isEmpty == true ? nil : updatedAt
        )
    }

    /// Parses Platform `POST /platform/api/v1/session/bootstrap` identity display name & user id.
    public static func parseSessionBootstrap(jsonData: Data) -> CloudAccountBootstrapInfo? {
        guard let root = (try? JSONSerialization.jsonObject(with: jsonData)) as? [String: Any] else {
            return nil
        }
        let dataObj = (root["ok"] as? Bool == true ? (root["data"] as? [String: Any]) : nil) ?? root
        let userObj = (dataObj["user"] as? [String: Any]) ?? (dataObj["account"] as? [String: Any]) ?? dataObj
        let uid = ((userObj["userId"] as? String) ?? (userObj["id"] as? String))?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = ((userObj["displayName"] as? String)
            ?? (userObj["nickname"] as? String)
            ?? (userObj["name"] as? String))?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (uid != nil && !(uid!.isEmpty)) || (name != nil && !(name!.isEmpty)) else {
            return nil
        }
        return CloudAccountBootstrapInfo(
            userId: uid?.isEmpty == true ? nil : uid,
            displayName: name?.isEmpty == true ? nil : name
        )
    }

    private static func parseStrictFtp(_ raw: Any?) -> Int? {
        guard let num = raw as? NSNumber else { return nil }
        // Reject booleans (`CFBoolean`) masquerading as NSNumber in JSONSerialization
        if CFGetTypeID(num) == CFBooleanGetTypeID() { return nil }
        let d = num.doubleValue
        guard d.isFinite, d == floor(d) else { return nil }
        let i = Int(d)
        guard i >= minCloudFtpWatts && i <= maxCloudFtpWatts else { return nil }
        return i
    }

    private static func parseStrictWeight(_ raw: Any?) -> Double? {
        guard let num = raw as? NSNumber else { return nil }
        if CFGetTypeID(num) == CFBooleanGetTypeID() { return nil }
        let d = num.doubleValue
        guard d.isFinite, d >= minCloudWeightKg && d <= maxCloudWeightKg else { return nil }
        return d
    }
}

// MARK: - Pure Local Pending Ride Deletion Policy (Test-Backed for PendingFitUploadStore)

public enum LocalRideDeleteOutcome: Sendable, Equatable {
    case deleted(fitFilePath: String)
    case alreadyDeleted
    case blocked(code: String, message: String)
    case notFound(code: String, message: String)
    case invalidId(code: String, message: String)
}

public enum LocalRideDeletionPolicy {
    /// Determines whether the settlement screen may offer discarding this local ride.
    /// Hidden/disabled while uploading or once successfully uploaded to cloud.
    public static func canDiscardFromResult(status: FitUploadStatus?) -> Bool {
        switch status {
        case .uploading, .uploaded:
            return false
        case .pendingLocal, .failed, .none:
            return true
        }
    }

    public static func isSafeActivityId(_ value: String) -> Bool {
        guard !value.isEmpty, value.count <= 128, !value.contains("..") else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 48 && scalar.value <= 57)
            || (scalar.value >= 65 && scalar.value <= 90)
            || (scalar.value >= 97 && scalar.value <= 122)
            || scalar == "." || scalar == "_" || scalar == "-"
        }
    }

    /// Evaluates deletion eligibility against the pending items queue and in-session deleted IDs.
    public static func evaluateDelete(
        rawActivityId: String,
        items: inout [PendingFitUploadItem],
        deletedInSession: inout Set<String>
    ) -> LocalRideDeleteOutcome {
        let activityId = rawActivityId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isSafeActivityId(activityId) else {
            return .invalidId(code: "INVALID_ACTIVITY_ID", message: "无效的本地骑行活动 ID")
        }
        if let idx = items.firstIndex(where: { $0.activityId == activityId }) {
            if items[idx].status == .uploading {
                return .blocked(code: "UPLOAD_IN_PROGRESS", message: "该记录正在上传中，暂不可删除")
            }
            let fitPath = items[idx].fitFilePath
            items.remove(at: idx)
            deletedInSession.insert(activityId)
            return .deleted(fitFilePath: fitPath)
        }
        if deletedInSession.contains(activityId) {
            return .alreadyDeleted
        }
        return .notFound(code: "ACTIVITY_NOT_FOUND", message: "未找到对应的本地待上传记录")
    }
}
