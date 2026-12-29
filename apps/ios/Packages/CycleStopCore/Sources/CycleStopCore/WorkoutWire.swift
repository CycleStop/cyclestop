import CryptoKit
import Foundation

public enum WorkoutWire {
    static let legacyLoadKey = "tss"

    public static func verified(_ canonical: String, hash: String) -> [String: Any]? {
        let bytes = Data(canonical.utf8)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard hash.lowercased() == "sha256:" + digest,
              let payload = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any] else { return nil }
        return normalized(payload)
    }

    static func normalized(_ source: [String: Any]) -> [String: Any]? {
        var payload = source
        guard var metrics = payload["metrics"] as? [String: Any] else { return nil }
        func load(_ value: Any?) -> NSNumber? {
            guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  (0...100_000).contains(n.doubleValue) else { return nil }
            return n
        }
        if let legacy = metrics.removeValue(forKey: legacyLoadKey) {
            guard let n = load(legacy), metrics["trainingLoad"] == nil || load(metrics["trainingLoad"]) == n else { return nil }
            metrics["trainingLoad"] = n
        }
        guard load(metrics["trainingLoad"]) != nil else { return nil }
        payload["metrics"] = metrics
        return payload
    }
}
