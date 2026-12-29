import Foundation

/// Shared lightweight 1Hz telemetry sample recorded during an active ride session.
/// Legacy 2D bike computer view has been retired per Diana Delta Spec v2 (2026-12-23) in favor of
/// full-bleed 3D `standard` / `minimal` cockpit view modes.
struct RealtimeTelemetryPoint: Equatable, Sendable {
    let powerW: Int?
    let targetW: Int?
    let hrBpm: Int?
    let cadenceRpm: Int?
}
