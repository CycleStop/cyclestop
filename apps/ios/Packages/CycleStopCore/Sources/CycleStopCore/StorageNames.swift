import Foundation

public struct StorageNames: Sendable {
    public let namespace: String
    public let dataDirectory: String
    public var service: String { namespace + ".oauth" }
    public var bleRestoreIdentifier: String { namespace + ".ble.central" }
    public let account = "primary-session"
    public let rides = "rides"
}
