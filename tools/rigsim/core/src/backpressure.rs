//! Bounded FIFO BLE notification/indication backpressure queue.
//!
//! Separates control-critical traffic (e.g., `0x2AD9` Control Point indications and
//! `0x2ADA` Status) from high-frequency telemetry (e.g., 4Hz `0x2AD2` Indoor Bike Data)
//! so slow centrals never stall or evict control acknowledgements, while keeping
//! unsubscribe head-change detection exact for host GATT retry loops.

use std::collections::{HashSet, VecDeque};
use std::hash::Hash;

use crate::uuids::short_uuid;

/// Default cap for non-critical telemetry frames (e.g. `0x2AD2`, `0x2A37`).
pub const DEFAULT_MAX_NON_CRITICAL_DEPTH: usize = 16;
/// Default cap for control-critical frames (e.g. `0x2AD9`, `0x2ADA`).
pub const DEFAULT_MAX_CRITICAL_DEPTH: usize = 64;

/// A queued BLE notification or indication waiting to be flushed by the host transport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedBleUpdate<T> {
    pub characteristic_uuid: String,
    pub payload: Vec<u8>,
    /// `None` broadcasts to all subscribed centrals; `Some(vec)` targets specific centrals.
    pub targets: Option<Vec<T>>,
    pub is_control_critical: bool,
    pub log_label: String,
}

impl<T> QueuedBleUpdate<T> {
    pub fn new(
        characteristic_uuid: impl AsRef<str>,
        payload: Vec<u8>,
        targets: Option<Vec<T>>,
        is_control_critical: bool,
        log_label: impl Into<String>,
    ) -> Self {
        Self {
            characteristic_uuid: short_uuid(characteristic_uuid.as_ref()),
            payload,
            targets,
            is_control_critical,
            log_label: log_label.into(),
        }
    }
}

/// Eviction outcome returned by [`BleBackpressureQueue::enqueue`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackpressureEnqueueResult<T> {
    pub dropped_oldest_critical: Option<QueuedBleUpdate<T>>,
    pub dropped_oldest_non_critical: Option<QueuedBleUpdate<T>>,
}

/// Summary returned by [`BleBackpressureQueue::prune_unsubscribed`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackpressurePruneResult {
    pub removed_entries: usize,
    pub pruned_targets: usize,
    pub head_changed: bool,
}

/// Generic bounded FIFO queue with separate caps for control-critical and telemetry frames.
#[derive(Debug, Clone)]
pub struct BleBackpressureQueue<T> {
    max_non_critical_depth: usize,
    max_critical_depth: usize,
    items: VecDeque<QueuedBleUpdate<T>>,
}

impl<T> Default for BleBackpressureQueue<T> {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_NON_CRITICAL_DEPTH, DEFAULT_MAX_CRITICAL_DEPTH)
    }
}

impl<T> BleBackpressureQueue<T> {
    pub fn new(max_non_critical_depth: usize, max_critical_depth: usize) -> Self {
        Self {
            max_non_critical_depth: max_non_critical_depth.max(1),
            max_critical_depth: max_critical_depth.max(1),
            items: VecDeque::new(),
        }
    }

    pub fn max_non_critical_depth(&self) -> usize {
        self.max_non_critical_depth
    }

    pub fn max_critical_depth(&self) -> usize {
        self.max_critical_depth
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn peek(&self) -> Option<&QueuedBleUpdate<T>> {
        self.items.front()
    }

    pub fn pop_front(&mut self) -> Option<QueuedBleUpdate<T>> {
        self.items.pop_front()
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }

    pub fn iter(&self) -> impl Iterator<Item = &QueuedBleUpdate<T>> {
        self.items.iter()
    }

    /// Returns `true` only when `central_id` is actively subscribed to `0x2AD9` Control Point.
    pub fn should_enqueue_control_point_indication<C: Eq + Hash>(
        central_id: &C,
        subscribed_centrals: &HashSet<C>,
    ) -> bool {
        subscribed_centrals.contains(central_id)
    }

    /// Enqueues an update, dropping the oldest frame of the same priority class if its
    /// configured depth limit has been reached.
    pub fn enqueue(&mut self, mut item: QueuedBleUpdate<T>) -> BackpressureEnqueueResult<T> {
        item.characteristic_uuid = short_uuid(&item.characteristic_uuid);
        let mut dropped_oldest_critical = None;
        let mut dropped_oldest_non_critical = None;

        if item.is_control_critical {
            let count = self.items.iter().filter(|x| x.is_control_critical).count();
            if count >= self.max_critical_depth
                && let Some(idx) = self.items.iter().position(|x| x.is_control_critical)
            {
                dropped_oldest_critical = self.items.remove(idx);
            }
        } else {
            let count = self.items.iter().filter(|x| !x.is_control_critical).count();
            if count >= self.max_non_critical_depth
                && let Some(idx) = self.items.iter().position(|x| !x.is_control_critical)
            {
                dropped_oldest_non_critical = self.items.remove(idx);
            }
        }

        self.items.push_back(item);
        BackpressureEnqueueResult {
            dropped_oldest_critical,
            dropped_oldest_non_critical,
        }
    }

    /// Prunes entries or targets matching an unsubscribed central for `characteristic_uuid`.
    ///
    /// - Targeted updates (`targets = Some(...)`): removes matching targets; if none remain,
    ///   drops the entry entirely.
    /// - Broadcast updates (`targets = None`): drops the entry if `remaining_subscribers == 0`.
    /// - Sets `head_changed = true` if queue index `0` was dropped or had targets removed.
    pub fn prune_unsubscribed<F>(
        &mut self,
        characteristic_uuid: &str,
        remaining_subscribers: usize,
        mut is_unsubscribed: F,
    ) -> BackpressurePruneResult
    where
        F: FnMut(&T) -> bool,
    {
        let normalized = short_uuid(characteristic_uuid);
        let mut removed_entries = 0usize;
        let mut pruned_targets = 0usize;
        let mut head_changed = false;

        let old_items = std::mem::take(&mut self.items);
        let mut updated = VecDeque::with_capacity(old_items.len());

        for (index, mut item) in old_items.into_iter().enumerate() {
            if item.characteristic_uuid != normalized {
                updated.push_back(item);
                continue;
            }

            if let Some(mut targets) = item.targets.take() {
                let before = targets.len();
                targets.retain(|t| !is_unsubscribed(t));
                let removed_here = before - targets.len();
                pruned_targets += removed_here;
                if targets.is_empty() {
                    removed_entries += 1;
                    if index == 0 {
                        head_changed = true;
                    }
                    continue;
                }
                if removed_here > 0 && index == 0 {
                    head_changed = true;
                }
                item.targets = Some(targets);
                updated.push_back(item);
            } else if remaining_subscribers == 0 {
                removed_entries += 1;
                if index == 0 {
                    head_changed = true;
                }
            } else {
                updated.push_back(item);
            }
        }

        self.items = updated;
        BackpressurePruneResult {
            removed_entries,
            pruned_targets,
            head_changed,
        }
    }

    /// Convenience wrapper over [`Self::prune_unsubscribed`] when targets compare directly by equality.
    pub fn prune_unsubscribed_id(
        &mut self,
        characteristic_uuid: &str,
        central_id: &T,
        remaining_subscribers: usize,
    ) -> BackpressurePruneResult
    where
        T: PartialEq,
    {
        self.prune_unsubscribed(characteristic_uuid, remaining_subscribers, |t| {
            t == central_id
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_separate_critical_and_non_critical_caps() {
        let mut q: BleBackpressureQueue<String> = BleBackpressureQueue::new(2, 3);
        q.enqueue(QueuedBleUpdate::new("2AD2", vec![1], None, false, "ibd1"));
        q.enqueue(QueuedBleUpdate::new("2AD9", vec![10], None, true, "cp1"));
        q.enqueue(QueuedBleUpdate::new("2AD2", vec![2], None, false, "ibd2"));

        // 3rd non-critical evicts ibd1, never cp1.
        let r1 = q.enqueue(QueuedBleUpdate::new("2AD2", vec![3], None, false, "ibd3"));
        assert_eq!(r1.dropped_oldest_non_critical.unwrap().payload, vec![1]);
        assert!(r1.dropped_oldest_critical.is_none());

        q.enqueue(QueuedBleUpdate::new("2AD9", vec![11], None, true, "cp2"));
        q.enqueue(QueuedBleUpdate::new("2AD9", vec![12], None, true, "cp3"));
        // 4th critical evicts cp1, keeps non-critical intact.
        let r2 = q.enqueue(QueuedBleUpdate::new("2AD9", vec![13], None, true, "cp4"));
        assert_eq!(r2.dropped_oldest_critical.unwrap().payload, vec![10]);
        assert!(r2.dropped_oldest_non_critical.is_none());
        assert_eq!(q.len(), 5);
    }

    #[test]
    fn prunes_unsubscribed_entries_with_head_change_detection() {
        let mut q: BleBackpressureQueue<String> = BleBackpressureQueue::default();
        q.enqueue(QueuedBleUpdate::new(
            "2AD9",
            vec![0x80, 0x05, 0x01],
            Some(vec!["c1".to_string()]),
            true,
            "cp-c1",
        ));
        q.enqueue(QueuedBleUpdate::new(
            "2AD2",
            vec![0x54, 0x00],
            None,
            false,
            "ibd",
        ));

        let res =
            q.prune_unsubscribed_id("00002ad9-0000-1000-8000-00805f9b34fb", &"c1".to_string(), 0);
        assert_eq!(res.removed_entries, 1);
        assert_eq!(res.pruned_targets, 1);
        assert!(res.head_changed);
        assert_eq!(q.len(), 1);
        assert_eq!(q.peek().unwrap().characteristic_uuid, "2AD2");

        // Broadcast frame stays when remaining_subscribers > 0.
        let keep = q.prune_unsubscribed_id("2AD2", &"c1".to_string(), 1);
        assert_eq!(keep.removed_entries, 0);
        assert!(!keep.head_changed);

        // Broadcast frame removed when remaining_subscribers == 0.
        let drop_all = q.prune_unsubscribed_id("2AD2", &"c2".to_string(), 0);
        assert_eq!(drop_all.removed_entries, 1);
        assert!(drop_all.head_changed);
        assert!(q.is_empty());
    }
}
