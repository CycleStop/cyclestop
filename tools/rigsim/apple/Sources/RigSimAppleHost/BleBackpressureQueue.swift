import Foundation
import RigSimCoreSwift

/// A queued GATT notification or indication waiting for CoreBluetooth transmit capacity.
public struct QueuedBleUpdate<Characteristic, Central> {
    public let characteristicUuid: String
    public let data: Data
    public let characteristic: Characteristic
    /// `nil` broadcasts to all subscribed centrals; non-nil targets specific centrals.
    public var centrals: [Central]?
    public let isControlCritical: Bool
    public let logLabel: String

    public init(
        characteristicUuid: String,
        data: Data,
        characteristic: Characteristic,
        centrals: [Central]?,
        isControlCritical: Bool,
        logLabel: String
    ) {
        self.characteristicUuid = rigsimShortUuid(uuid: characteristicUuid)
        self.data = data
        self.characteristic = characteristic
        self.centrals = centrals
        self.isControlCritical = isControlCritical
        self.logLabel = logLabel
    }
}

/// Eviction outcome returned by `BleBackpressureQueue.enqueue(_:)`.
public struct BackpressureEnqueueResult<Characteristic, Central> {
    public let droppedOldestCritical: QueuedBleUpdate<Characteristic, Central>?
    public let droppedOldestNonCritical: QueuedBleUpdate<Characteristic, Central>?
}

/// Summary returned by `BleBackpressureQueue.pruneUnsubscribed(...)`.
public struct BackpressurePruneResult: Equatable, Sendable {
    public let removedEntries: Int
    public let prunedTargets: Int
    public let headChanged: Bool

    public init(removedEntries: Int, prunedTargets: Int, headChanged: Bool) {
        self.removedEntries = removedEntries
        self.prunedTargets = prunedTargets
        self.headChanged = headChanged
    }
}

/// Bounded FIFO backpressure queue with separate critical (64) and non-critical (16) caps,
/// `0x2AD9` subscription filtering, and unsubscribe head-change pruning.
public struct BleBackpressureQueue<Characteristic, Central> {
    public static var defaultMaxNonCriticalDepth: Int { 16 }
    public static var defaultMaxCriticalDepth: Int { 64 }

    public let maxNonCriticalDepth: Int
    public let maxCriticalDepth: Int
    public private(set) var items: [QueuedBleUpdate<Characteristic, Central>] = []

    public init(
        maxNonCriticalDepth: Int = BleBackpressureQueue.defaultMaxNonCriticalDepth,
        maxCriticalDepth: Int = BleBackpressureQueue.defaultMaxCriticalDepth
    ) {
        self.maxNonCriticalDepth = max(1, maxNonCriticalDepth)
        self.maxCriticalDepth = max(1, maxCriticalDepth)
    }

    public var count: Int { items.count }
    public var isEmpty: Bool { items.isEmpty }
    public var first: QueuedBleUpdate<Characteristic, Central>? { items.first }

    /// Returns `true` only when `centralId` is actively subscribed to `0x2AD9` Control Point.
    public static func shouldEnqueueControlPointIndication(
        for centralId: UUID,
        subscribedCentrals: Set<UUID>
    ) -> Bool {
        subscribedCentrals.contains(centralId)
    }

    @discardableResult
    public mutating func enqueue(
        _ item: QueuedBleUpdate<Characteristic, Central>
    ) -> BackpressureEnqueueResult<Characteristic, Central> {
        var droppedCritical: QueuedBleUpdate<Characteristic, Central>?
        var droppedNonCritical: QueuedBleUpdate<Characteristic, Central>?

        if item.isControlCritical {
            let criticalCount = items.filter { $0.isControlCritical }.count
            if criticalCount >= maxCriticalDepth,
               let idx = items.firstIndex(where: { $0.isControlCritical }) {
                droppedCritical = items.remove(at: idx)
            }
        } else {
            let nonCriticalCount = items.filter { !$0.isControlCritical }.count
            if nonCriticalCount >= maxNonCriticalDepth,
               let idx = items.firstIndex(where: { !$0.isControlCritical }) {
                droppedNonCritical = items.remove(at: idx)
            }
        }

        items.append(item)
        return BackpressureEnqueueResult(
            droppedOldestCritical: droppedCritical,
            droppedOldestNonCritical: droppedNonCritical
        )
    }

    @discardableResult
    public mutating func removeFirst() -> QueuedBleUpdate<Characteristic, Central>? {
        guard !items.isEmpty else { return nil }
        return items.removeFirst()
    }

    public mutating func removeAll() {
        items.removeAll()
    }

    /// Prunes entries or targets belonging to an unsubscribed central for `characteristicUuid`.
    @discardableResult
    public mutating func pruneUnsubscribed(
        characteristicUuid: String,
        centralId: UUID,
        remainingSubscribersForCharacteristic: Int,
        idOf: (Central) -> UUID
    ) -> BackpressurePruneResult {
        let normalizedUuid = rigsimShortUuid(uuid: characteristicUuid)
        var removedEntries = 0
        var prunedTargets = 0
        var headChanged = false
        var updated: [QueuedBleUpdate<Characteristic, Central>] = []
        updated.reserveCapacity(items.count)

        for (index, var item) in items.enumerated() {
            guard item.characteristicUuid == normalizedUuid else {
                updated.append(item)
                continue
            }

            if var targets = item.centrals {
                let beforeCount = targets.count
                targets.removeAll { idOf($0) == centralId }
                let removedHere = beforeCount - targets.count
                prunedTargets += removedHere
                if targets.isEmpty {
                    removedEntries += 1
                    if index == 0 {
                        headChanged = true
                    }
                    continue
                }
                if removedHere > 0 && index == 0 {
                    headChanged = true
                }
                item.centrals = targets
                updated.append(item)
            } else if remainingSubscribersForCharacteristic <= 0 {
                removedEntries += 1
                if index == 0 {
                    headChanged = true
                }
                continue
            } else {
                updated.append(item)
            }
        }

        items = updated
        return BackpressurePruneResult(
            removedEntries: removedEntries,
            prunedTargets: prunedTargets,
            headChanged: headChanged
        )
    }
}
