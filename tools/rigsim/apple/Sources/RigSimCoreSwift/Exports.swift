import Foundation

/// Namespace marker confirming `RigSimCoreSwift` is linked against `librigsim_core.a`.
public enum RigSimCoreBridge {
    /// Default UTF-8 byte budget for legacy BLE advertising local names.
    public static let maxAdvertisingNameBytes: UInt32 = 16
}
