//! 1 Hz NDJSON FIT Write-Ahead Log (WAL) writer, tolerant parser, and quarantine helpers.
//!
//! Pure Rust std only — zero OS crates, zero async runtime, zero wall-clock reads.
//! On Unix, parent directory `fsync` tolerates unsupported virtual filesystems (`EINVAL`/`ENOSYS`/`EOPNOTSUPP`);
//! on Windows/non-Unix, directory `fsync` is a safe noop while renames use bounded retry.

use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::domain::new_uuid_v4;
use crate::fit::encoder::{
    FitDeviceInfo, FitLapBoundary, FitLapTrigger, FitRecordSample, FitTimerEvent,
    FitTimerEventKind, INVALID_UINT16, INVALID_UINT8,
};
use crate::training_context::atomic_rename_with_retry;

pub const WAL_SUFFIX: &str = ".recording.ndjson";
pub const WAL_QUARANTINE_SUFFIX: &str = ".quarantine";
pub const DEFAULT_WAL_FLUSH_INTERVAL_SECONDS: f64 = 5.0;

/// Sync parent directory metadata on POSIX; safe noop on non-Unix platforms (e.g. Windows).
pub fn fsync_dir(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let dir_file = File::open(directory)?;
        match dir_file.sync_all() {
            Ok(()) => Ok(()),
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
                ) =>
            {
                // Some virtual filesystems do not support fsync on directory fds
                // (EINVAL, ENOTSUP, EOPNOTSUPP, ENOSYS).
                Ok(())
            }
            Err(err) => Err(err),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = directory;
        Ok(())
    }
}

/// Open a new file exclusively (`O_CREAT | O_EXCL`), with mode `0o600` on Unix.
pub(crate) fn open_create_new_private(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

/// Open a WAL file read/write (creating with mode `0o600` on Unix if absent).
fn open_wal_file_rw(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true).write(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

/// Summary returned by a successful `WalQueue::flush_to_file` batch commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WalFlushResult {
    pub written_count: usize,
    pub committed_seq: u64,
    pub last_record_ts: Option<i64>,
}

/// Sequenced in-memory WAL queue with offset-tracked, truncation-safe batched `fsync`.
///
/// Mirrors the committed-offset recovery semantics of `FitActivityRecorder.flush_wal` in
/// `fit_recording.py:623-694`: if a partial write or `fsync` failure occurs, the next flush
/// truncates back to `synced_offset` and rewrites cleanly without spliced or duplicate lines.
#[derive(Debug, Clone, Default)]
pub struct WalQueue {
    entries: Vec<(u64, String)>,
    next_seq: u64,
    committed_seq: u64,
    synced_offset: u64,
    disposed: bool,
}

impl WalQueue {
    pub fn new() -> Self {
        Self::default()
    }

    /// Assigns the next monotonic `seq` (starting at `1`), attaches `"seq"` to `payload`,
    /// and buffers the compact NDJSON line.
    pub fn enqueue(&mut self, mut payload: Map<String, Value>) -> u64 {
        self.next_seq += 1;
        let seq = self.next_seq;
        payload.insert("seq".to_string(), Value::from(seq));
        let line = serde_json::to_string(&Value::Object(payload))
            .unwrap_or_else(|_| format!(r#"{{"v":1,"seq":{seq}}}"#));
        self.entries.push((seq, line));
        seq
    }

    pub fn pending_count(&self) -> usize {
        self.entries
            .iter()
            .filter(|(seq, _)| *seq > self.committed_seq)
            .count()
    }

    pub fn is_empty(&self) -> bool {
        self.pending_count() == 0
    }

    pub fn committed_seq(&self) -> u64 {
        self.committed_seq
    }

    pub fn synced_offset(&self) -> u64 {
        self.synced_offset
    }

    pub fn mark_disposed(&mut self) {
        self.disposed = true;
    }

    pub fn is_disposed(&self) -> bool {
        self.disposed
    }

    /// Batch-write all uncommitted WAL lines starting at `synced_offset` and `sync_all()`.
    pub fn flush_to_file(&mut self, wal_path: &Path) -> io::Result<WalFlushResult> {
        self.flush_to_file_with_sync(wal_path, |file| file.sync_all())
    }

    /// Internal flush implementation accepting a sync hook for deterministic fault-injection tests.
    pub(crate) fn flush_to_file_with_sync<F>(
        &mut self,
        wal_path: &Path,
        mut sync_fn: F,
    ) -> io::Result<WalFlushResult>
    where
        F: FnMut(&File) -> io::Result<()>,
    {
        if self.disposed {
            return Ok(WalFlushResult {
                written_count: 0,
                committed_seq: self.committed_seq,
                last_record_ts: None,
            });
        }

        let pending: Vec<(u64, &str)> = self
            .entries
            .iter()
            .filter(|(seq, _)| *seq > self.committed_seq)
            .map(|(seq, line)| (*seq, line.as_str()))
            .collect();
        if pending.is_empty() {
            self.entries.retain(|(seq, _)| *seq > self.committed_seq);
            return Ok(WalFlushResult {
                written_count: 0,
                committed_seq: self.committed_seq,
                last_record_ts: None,
            });
        }

        let mut payload = String::new();
        for (_, line) in &pending {
            payload.push_str(line);
            payload.push('\n');
        }
        let bytes = payload.as_bytes();

        if let Some(parent) = wal_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut file = open_wal_file_rw(wal_path)?;
        let committed_offset = self.synced_offset;
        file.set_len(committed_offset)?;
        file.seek(SeekFrom::Start(committed_offset))?;
        file.write_all(bytes)?;
        sync_fn(&file)?;
        drop(file);

        let last_seq = pending.last().map_or(self.committed_seq, |(seq, _)| *seq);
        let written_count = pending.len();
        let last_record_ts = pending.iter().rev().find_map(|(_, raw)| {
            if !raw.contains(r#""t":"record""#) {
                return None;
            }
            serde_json::from_str::<Value>(raw)
                .ok()
                .and_then(|v| v.get("ts").and_then(Value::as_i64))
        });

        self.synced_offset = committed_offset + (bytes.len() as u64);
        self.committed_seq = last_seq;
        self.entries.retain(|(seq, _)| *seq > self.committed_seq);

        Ok(WalFlushResult {
            written_count,
            committed_seq: self.committed_seq,
            last_record_ts,
        })
    }
}

/// Parsed representation of a `.recording.ndjson` WAL file.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedWal {
    pub header: Option<Map<String, Value>>,
    pub events: Vec<FitTimerEvent>,
    pub records: Vec<FitRecordSample>,
    pub end_ts: Option<i64>,
    pub end_ms: Option<i64>,
    pub boundaries: Vec<FitLapBoundary>,
    pub connected_devices: Vec<FitDeviceInfo>,
    pub hrv_rr_ms: Vec<u16>,
    pub end_reason: Option<String>,
    pub truncated_tail: bool,
    pub has_non_empty_content: bool,
    pub corrupt_interior: bool,
}

/// Parse NDJSON WAL lines with `seq` deduplication (v1 compatible) and trailing-line tolerance.
///
/// Exact 1:1 parity with `fit_recording.py:_parse_wal_lines`.
pub fn parse_wal_lines(raw_text: &str) -> ParsedWal {
    let raw_lines: Vec<&str> = split_lines_keepends(raw_text);
    let mut header: Option<Map<String, Value>> = None;
    let mut events: Vec<FitTimerEvent> = Vec::new();
    let mut records: Vec<FitRecordSample> = Vec::new();
    let mut end_ts: Option<i64> = None;
    let mut end_ms: Option<i64> = None;
    let mut boundaries: Vec<FitLapBoundary> = Vec::new();
    let mut connected_devices: Vec<FitDeviceInfo> = Vec::new();
    let mut hrv_rr_ms: Vec<u16> = Vec::new();
    let mut end_reason: Option<String> = None;
    let mut truncated_tail = false;
    let mut has_non_empty_content = false;
    let mut corrupt_interior = false;
    let mut seen_seqs: HashSet<i64> = HashSet::new();

    for (index, &raw_line) in raw_lines.iter().enumerate() {
        let is_last = index + 1 == raw_lines.len();
        let stripped = raw_line.trim();
        if stripped.is_empty() {
            continue;
        }
        has_non_empty_content = true;

        let Ok(parsed_val) = serde_json::from_str::<Value>(stripped) else {
            truncated_tail = true;
            if !is_last {
                corrupt_interior = true;
            }
            break;
        };

        let Some(item) = parsed_val.as_object() else {
            if is_last {
                truncated_tail = true;
                break;
            }
            corrupt_interior = true;
            continue;
        };

        if !is_version_one(item.get("v")) {
            if is_last {
                truncated_tail = true;
                break;
            }
            corrupt_interior = true;
            continue;
        }

        if let Some(seq) = json_strict_i64(item.get("seq"))
            && seq > 0
            && !seen_seqs.insert(seq)
        {
            continue;
        }

        let kind = item
            .get("t")
            .or_else(|| item.get("type"))
            .and_then(Value::as_str);

        match kind {
            Some("lap_boundary") => {
                if !raw_line.ends_with('\n') {
                    truncated_tail = true;
                    break;
                }
                match parse_lap_boundary(item) {
                    Ok(boundary) => boundaries.push(boundary),
                    Err(()) => {
                        truncated_tail = true;
                        corrupt_interior |= !is_last;
                    }
                }
            }
            Some("header") => {
                if header.is_none() {
                    header = Some(item.clone());
                }
            }
            Some("event") => {
                if let (Some(ts), Some(ev_kind_str)) = (
                    json_strict_i64(item.get("ts")),
                    item.get("kind").and_then(Value::as_str),
                ) && let Ok(ev_kind) = FitTimerEventKind::parse(ev_kind_str)
                {
                    match json_optional_strict_i64(item.get("ts_ms"))
                        .and_then(|ms| FitTimerEvent::new(ts, ev_kind, ms).map_err(|_| ()))
                    {
                        Ok(ev) => events.push(ev),
                        Err(()) => {
                            truncated_tail = true;
                            corrupt_interior |= !is_last;
                        }
                    }
                }
            }
            Some("record") => {
                if let Some(ts) = json_strict_i64(item.get("ts")) {
                    match parse_record_sample(ts, item) {
                        Ok(sample) => {
                            if records
                                .last()
                                .is_none_or(|prev| sample.timestamp > prev.timestamp)
                            {
                                records.push(sample);
                            }
                        }
                        Err(()) => {
                            if is_last {
                                truncated_tail = true;
                                break;
                            }
                            corrupt_interior = true;
                        }
                    }
                }
            }
            Some("hrv") => {
                if let Some(arr) = item.get("rr").and_then(Value::as_array) {
                    for val in arr {
                        if let Some(ms) = json_strict_i64(Some(val))
                            && (1..=65_534).contains(&ms)
                        {
                            hrv_rr_ms.push(ms as u16);
                        }
                    }
                } else {
                    if is_last {
                        truncated_tail = true;
                        break;
                    }
                    corrupt_interior = true;
                }
            }
            Some("device_info") => {
                if let Some(dev_val) = item.get("device") {
                    match serde_json::from_value::<FitDeviceInfo>(dev_val.clone()) {
                        Ok(dev) if !dev.is_empty() => connected_devices.push(dev),
                        Ok(_) => {}
                        Err(_) => {
                            if is_last {
                                truncated_tail = true;
                                break;
                            }
                            corrupt_interior = true;
                        }
                    }
                } else {
                    if is_last {
                        truncated_tail = true;
                        break;
                    }
                    corrupt_interior = true;
                }
            }
            Some("end") => {
                if let Some(ts) = json_strict_i64(item.get("ts")) {
                    let Ok(ms) = json_optional_strict_i64(item.get("ts_ms")) else {
                        truncated_tail = true;
                        corrupt_interior |= !is_last;
                        continue;
                    };
                    if let Some(ms_val) = ms
                        && ms_val.div_euclid(1000) != ts
                    {
                        truncated_tail = true;
                        corrupt_interior |= !is_last;
                        continue;
                    }
                    if let Some(ms_val) = ms
                        && (item.contains_key("distance_m") || item.contains_key("altitude_m"))
                    {
                        let boundary_res = (|| -> Result<FitLapBoundary, ()> {
                            let distance_m = json_optional_f64(item.get("distance_m"))?;
                            let altitude_m = json_optional_f64(item.get("altitude_m"))?;
                            FitLapBoundary::new(
                                ms_val,
                                FitLapTrigger::Distance,
                                distance_m,
                                altitude_m,
                                None,
                                None,
                            )
                            .map_err(|_| ())
                        })();
                        match boundary_res {
                            Ok(boundary) => boundaries.push(boundary),
                            Err(()) => {
                                truncated_tail = true;
                                corrupt_interior |= !is_last;
                                continue;
                            }
                        }
                    }
                    end_ts = Some(ts);
                    end_ms = ms;
                    end_reason = item
                        .get("reason")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
            }
            _ => {}
        }
    }

    ParsedWal {
        header,
        events,
        records,
        end_ts,
        end_ms,
        boundaries,
        connected_devices,
        hrv_rr_ms,
        end_reason,
        truncated_tail,
        has_non_empty_content,
        corrupt_interior,
    }
}

/// Atomically isolate an unrecoverable WAL within the same `OwnerScope` without deleting data.
pub fn quarantine_unrecoverable_wal(wal_path: &Path, results_dir: &Path) -> PathBuf {
    let wal_name = wal_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown.recording.ndjson");
    let mut target = results_dir.join(format!("{wal_name}{WAL_QUARANTINE_SUFFIX}"));
    if target.exists() {
        let suffix: String = new_uuid_v4()
            .chars()
            .filter(|&c| c != '-')
            .take(8)
            .collect();
        target = results_dir.join(format!("{wal_name}.{suffix}{WAL_QUARANTINE_SUFFIX}"));
    }
    match atomic_rename_with_retry(wal_path, &target) {
        Ok(()) => {
            let _ = fsync_dir(results_dir);
            target
        }
        Err(_) => {
            if target.exists() && !wal_path.exists() {
                target
            } else {
                wal_path.to_path_buf()
            }
        }
    }
}

fn split_lines_keepends(raw: &str) -> Vec<&str> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let bytes = raw.as_bytes();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            out.push(&raw[start..=i]);
            i += 1;
            start = i;
        } else if bytes[i] == b'\r' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                out.push(&raw[start..=i + 1]);
                i += 2;
            } else {
                out.push(&raw[start..=i]);
                i += 1;
            }
            start = i;
        } else {
            i += 1;
        }
    }
    if start < bytes.len() {
        out.push(&raw[start..]);
    }
    out
}

fn is_version_one(val: Option<&Value>) -> bool {
    match val {
        Some(Value::Number(n)) => n.as_i64() == Some(1) || n.as_f64() == Some(1.0),
        _ => false,
    }
}

fn json_strict_i64(val: Option<&Value>) -> Option<i64> {
    match val {
        Some(Value::Number(n)) => n.as_i64(),
        _ => None,
    }
}

fn json_optional_strict_i64(val: Option<&Value>) -> Result<Option<i64>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n.as_i64().map(Some).ok_or(()),
        _ => Err(()),
    }
}

fn json_optional_f64(val: Option<&Value>) -> Result<Option<f64>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite()).map(Some).ok_or(()),
        _ => Err(()),
    }
}

fn parse_lap_boundary(item: &Map<String, Value>) -> Result<FitLapBoundary, ()> {
    let ts_ms = json_strict_i64(item.get("ts_ms")).ok_or(())?;
    let trigger_str = item.get("trigger").and_then(Value::as_str).ok_or(())?;
    let trigger = FitLapTrigger::parse(trigger_str).map_err(|_| ())?;
    let distance_m = json_optional_f64(item.get("distance_m"))?;
    let altitude_m = json_optional_f64(item.get("altitude_m"))?;
    let avg_power_watts = json_optional_f64(item.get("avg_power_watts"))?;
    let max_power_watts = json_optional_f64(item.get("max_power_watts"))?;
    FitLapBoundary::new(
        ts_ms,
        trigger,
        distance_m,
        altitude_m,
        avg_power_watts,
        max_power_watts,
    )
    .map_err(|_| ())
}

fn json_optional_bool(val: Option<&Value>) -> Result<Option<bool>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        _ => Err(()),
    }
}

fn json_optional_u8(val: Option<&Value>) -> Result<Option<u8>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n.as_i64().ok_or(())?;
            if (0..i64::from(INVALID_UINT8)).contains(&v) {
                Ok(Some(v as u8))
            } else {
                Err(())
            }
        }
        _ => Err(()),
    }
}

fn json_optional_u16(val: Option<&Value>) -> Result<Option<u16>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n.as_i64().ok_or(())?;
            if (0..i64::from(INVALID_UINT16)).contains(&v) {
                Ok(Some(v as u16))
            } else {
                Err(())
            }
        }
        _ => Err(()),
    }
}

fn parse_record_sample(ts: i64, item: &Map<String, Value>) -> Result<FitRecordSample, ()> {
    let sample = FitRecordSample {
        timestamp: ts,
        power_watts: json_optional_f64(item.get("p"))?,
        cadence_rpm: json_optional_f64(item.get("c"))?,
        heart_rate_bpm: json_optional_f64(item.get("hr"))?,
        speed_kmh: json_optional_f64(item.get("s"))?,
        distance_m: json_optional_f64(item.get("distance_m"))?,
        altitude_m: json_optional_f64(item.get("altitude_m"))?,
        grade_pct: json_optional_f64(item.get("grade_pct"))?,
        position_lat_deg: json_optional_f64(item.get("position_lat_deg"))?,
        position_long_deg: json_optional_f64(item.get("position_long_deg"))?,
        timestamp_ms: json_optional_strict_i64(item.get("ts_ms"))?,
        resistance: json_optional_u8(item.get("res"))?,
        calories_kcal: json_optional_u16(item.get("cal"))?,
        left_right_balance_left_pct: json_optional_f64(item.get("lrb"))?,
        left_right_balance_known_ref: json_optional_bool(item.get("lrb_ref"))?,
        power2_watts: json_optional_f64(item.get("p2"))?,
        target_power_watts: json_optional_f64(item.get("tp"))?,
        vertical_speed_mps: json_optional_f64(item.get("vs"))?,
    };
    sample.validate().map_err(|_| ())?;
    Ok(sample)
}
