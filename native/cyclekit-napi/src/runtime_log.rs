//! Zero-dependency persistent JSONL runtime logger and `tracing::Subscriber` bridge
//! for `cyclekit-napi` (`<userData>/logs/runtime.jsonl`).
//!
//! - Shares the exact file path slot with `cyclekit-napi`'s panic hook (`append_panic_jsonl`).
//! - Performs 10 MB size-based rotation (`.jsonl` -> `.jsonl.1`, overwriting previous `.1`).
//! - Best-effort I/O only: NEVER panics or fails any runtime operation on disk errors.
//! - NEVER logs secrets, tokens, or 20Hz telemetry spam.

use std::fmt;
use std::fs::{OpenOptions, create_dir_all, metadata, remove_file, rename};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use cyclekit_ble::tracing;
use cyclekit_ble::tracing::field::{Field, Visit};
use cyclekit_ble::tracing::{Event, Level, Metadata, Subscriber, span};
use serde_json::{Map, Value, json};

/// Default rotation threshold: 10 MiB (`10 * 1024 * 1024` bytes).
pub const DEFAULT_MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;

struct LogWriterState {
    path: Option<PathBuf>,
    max_bytes: u64,
}

static LOG_WRITER: OnceLock<Mutex<LogWriterState>> = OnceLock::new();
static PANIC_PATH_MIRROR: OnceLock<RwLock<Option<PathBuf>>> = OnceLock::new();
static TRACING_SUBSCRIBER_ONCE: Once = Once::new();

#[cfg(test)]
pub(crate) static TEST_LOG_SERIAL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn writer_state() -> &'static Mutex<LogWriterState> {
    LOG_WRITER.get_or_init(|| {
        Mutex::new(LogWriterState {
            path: None,
            max_bytes: DEFAULT_MAX_LOG_BYTES,
        })
    })
}

fn panic_path_mirror() -> &'static RwLock<Option<PathBuf>> {
    PANIC_PATH_MIRROR.get_or_init(|| RwLock::new(None))
}

/// Returns current wall-clock Unix timestamp in seconds (fractional).
pub fn current_wall_unix_s() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Sets (or clears) the global JSONL runtime log path (`InitOptions.log_path`).
/// Shared with the panic hook so crashes and lifecycle events land in the same `runtime.jsonl`.
pub fn set_log_path(path: Option<PathBuf>) {
    {
        let mut guard = writer_state().lock().unwrap_or_else(|err| err.into_inner());
        guard.path = path.clone();
        guard.max_bytes = DEFAULT_MAX_LOG_BYTES;
    }
    if let Ok(mut mirror) = panic_path_mirror().write() {
        *mirror = path;
    }
}

/// Returns the backup path used when rotating `path` (e.g. `runtime.jsonl` -> `runtime.jsonl.1`).
pub fn rotated_backup_path(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".1");
    PathBuf::from(os)
}

/// Best-effort rotation + single-line append to `path` with explicit `max_bytes` threshold.
/// Never panics and silently ignores I/O errors.
pub fn write_line_with_rotation(path: &Path, max_bytes: u64, line: &str) {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        let _ = create_dir_all(parent);
    }
    let threshold = max_bytes.max(1);
    if let Ok(meta) = metadata(path)
        && meta.len() >= threshold
    {
        let backup = rotated_backup_path(path);
        // Remove existing `.1` first so `rename` also succeeds on Windows.
        let _ = remove_file(&backup);
        let _ = rename(path, &backup);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
}

fn append_json_entry(entry: &Value) {
    let Ok(mut line) = serde_json::to_string(entry) else {
        return;
    };
    line.push('\n');
    let guard = writer_state().lock().unwrap_or_else(|err| err.into_inner());
    if let Some(ref path) = guard.path {
        write_line_with_rotation(path, guard.max_bytes, &line);
    }
}

/// Appends a structured JSONL runtime lifecycle event (`ts`, `level`, `source`, `event`, `fields`).
pub fn log_event(level: &str, source: &str, event: &str, fields: Value) {
    let entry = json!({
        "ts": current_wall_unix_s(),
        "level": level,
        "source": source,
        "event": event,
        "fields": fields,
    });
    append_json_entry(&entry);
}

/// Convenience INFO-level structured lifecycle log helper.
pub fn info(source: &str, event: &str, fields: Value) {
    log_event("info", source, event, fields);
}

/// Convenience WARN-level structured lifecycle log helper.
pub fn warn(source: &str, event: &str, fields: Value) {
    log_event("warn", source, event, fields);
}

/// Convenience ERROR-level structured lifecycle log helper.
pub fn error(source: &str, event: &str, fields: Value) {
    log_event("error", source, event, fields);
}

/// Appends a panic entry into the shared `runtime.jsonl` file without ever deadlocking
/// (falls back to non-blocking mirror path if the writer mutex is currently held on the same thread).
pub fn append_panic_jsonl(message: &str, location: Option<String>, thread_name: Option<&str>) {
    let entry = json!({
        "ts": current_wall_unix_s(),
        "level": "error",
        "source": "cyclekit-napi",
        "event": "runtime.panic",
        "code": "INTERNAL_PANIC",
        "stage": "runtime",
        "message": message,
        "location": location,
        "thread": thread_name,
    });
    let Ok(mut line) = serde_json::to_string(&entry) else {
        return;
    };
    line.push('\n');

    if let Ok(guard) = writer_state().try_lock() {
        if let Some(ref path) = guard.path {
            write_line_with_rotation(path, guard.max_bytes, &line);
        }
        return;
    }

    if let Ok(guard) = panic_path_mirror().try_read()
        && let Some(ref path) = *guard
    {
        write_line_with_rotation(path, DEFAULT_MAX_LOG_BYTES, &line);
    }
}

fn is_sensitive_field_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("cookie")
        || lower.contains("authorization")
        || lower.contains("api_key")
        || lower.contains("apikey")
}

struct JsonFieldVisitor {
    message: Option<String>,
    fields: Map<String, Value>,
}

impl JsonFieldVisitor {
    fn new() -> Self {
        Self {
            message: None,
            fields: Map::new(),
        }
    }

    fn insert_field(&mut self, name: &str, val: Value) {
        if is_sensitive_field_name(name) {
            self.fields
                .insert(name.to_string(), Value::String("[REDACTED]".to_string()));
        } else {
            self.fields.insert(name.to_string(), val);
        }
    }
}

impl Visit for JsonFieldVisitor {
    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(num) = serde_json::Number::from_f64(value) {
            self.insert_field(field.name(), Value::Number(num));
        } else {
            self.insert_field(field.name(), Value::String(value.to_string()));
        }
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.insert_field(field.name(), Value::Number(value.into()));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.insert_field(field.name(), Value::Number(value.into()));
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.insert_field(field.name(), Value::Bool(value));
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.message = Some(value.to_string());
        } else {
            self.insert_field(field.name(), Value::String(value.to_string()));
        }
    }

    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.insert_field(field.name(), Value::String(value.to_string()));
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let formatted = format!("{value:?}");
        if field.name() == "message" {
            self.message = Some(formatted);
        } else {
            self.insert_field(field.name(), Value::String(formatted));
        }
    }
}

/// Minimal zero-dependency `tracing::Subscriber` that captures `INFO`, `WARN`, and `ERROR`
/// events from `cyclekit-ble` and `cyclekit-napi` and appends them to `runtime.jsonl`.
struct RuntimeTracingSubscriber;

impl Subscriber for RuntimeTracingSubscriber {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        *metadata.level() <= Level::INFO
    }

    fn new_span(&self, _span: &span::Attributes<'_>) -> span::Id {
        span::Id::from_u64(1)
    }

    fn record(&self, _span: &span::Id, _values: &span::Record<'_>) {}

    fn record_follows_from(&self, _span: &span::Id, _follows: &span::Id) {}

    fn event(&self, event: &Event<'_>) {
        let meta = event.metadata();
        if !self.enabled(meta) {
            return;
        }
        let mut visitor = JsonFieldVisitor::new();
        event.record(&mut visitor);

        let level = match *meta.level() {
            Level::ERROR => "error",
            Level::WARN => "warn",
            Level::INFO => "info",
            Level::DEBUG => "debug",
            Level::TRACE => "trace",
        };
        let entry = json!({
            "ts": current_wall_unix_s(),
            "level": level,
            "source": "tracing",
            "event": "tracing.event",
            "target": meta.target(),
            "message": visitor.message.unwrap_or_default(),
            "fields": Value::Object(visitor.fields),
        });
        append_json_entry(&entry);
    }

    fn enter(&self, _span: &span::Id) {}

    fn exit(&self, _span: &span::Id) {}
}

/// Installs the global zero-dep `tracing::Subscriber` once (safe under repeated `init` calls
/// and multi-test processes: ignores `SetGlobalDefaultError`).
pub fn install_tracing_subscriber() {
    TRACING_SUBSCRIBER_ONCE.call_once(|| {
        let _ = tracing::subscriber::set_global_default(RuntimeTracingSubscriber);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn size_rotation_rolls_jsonl_to_dot_1_and_overwrites_previous_backup() {
        let dir = std::env::temp_dir().join(format!(
            "cyclekit-napi-log-rotation-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("runtime.jsonl");
        let backup_path = rotated_backup_path(&log_path);

        let max_bytes = 128;
        let line1 = format!("{}\n", json!({ "event": "first", "pad": "a".repeat(120) }));
        let line2 = format!("{}\n", json!({ "event": "second", "pad": "b".repeat(120) }));
        let line3 = format!("{}\n", json!({ "event": "third" }));

        write_line_with_rotation(&log_path, max_bytes, &line1);
        assert!(log_path.exists());
        assert!(!backup_path.exists());

        // File is now >= 128 bytes: next write rotates line1 -> runtime.jsonl.1 and writes line2.
        write_line_with_rotation(&log_path, max_bytes, &line2);
        assert!(backup_path.exists());
        let b1 = fs::read_to_string(&backup_path).unwrap();
        let c1 = fs::read_to_string(&log_path).unwrap();
        assert!(b1.contains("\"first\""), "backup should hold first line");
        assert!(c1.contains("\"second\""), "active should hold second line");

        // Next write rotates line2 -> runtime.jsonl.1 (overwriting line1) and writes line3.
        write_line_with_rotation(&log_path, max_bytes, &line3);
        let b2 = fs::read_to_string(&backup_path).unwrap();
        let c2 = fs::read_to_string(&log_path).unwrap();
        assert!(
            b2.contains("\"second\""),
            "backup should be overwritten with second line"
        );
        assert!(!b2.contains("\"first\""));
        assert!(c2.contains("\"third\""));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tracing_subscriber_captures_info_and_warn_into_runtime_jsonl_and_redacts_secrets() {
        let _serial = TEST_LOG_SERIAL_LOCK.blocking_lock();
        let dir = std::env::temp_dir().join(format!(
            "cyclekit-napi-tracing-jsonl-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("runtime.jsonl");

        install_tracing_subscriber();
        set_log_path(Some(log_path.clone()));

        tracing::info!(
            device = "trainer-1",
            api_token = "should-not-leak",
            "BLE reconnect info marker"
        );
        tracing::warn!(attempt = 2u32, "BLE reconnect warn marker");
        tracing::debug!("debug spam must not be written");

        set_log_path(None);

        let content = fs::read_to_string(&log_path).expect("runtime.jsonl written");
        let entries: Vec<Value> = content
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();

        let info_entry = entries
            .iter()
            .find(|v| {
                v["source"] == "tracing"
                    && v["level"] == "info"
                    && v["message"] == "BLE reconnect info marker"
            })
            .expect("expected tracing info entry in runtime.jsonl");
        assert_eq!(info_entry["fields"]["device"], "trainer-1");
        assert_eq!(info_entry["fields"]["api_token"], "[REDACTED]");
        assert!(
            !content.contains("should-not-leak"),
            "secret token value MUST NEVER be written to runtime.jsonl"
        );

        let warn_entry = entries
            .iter()
            .find(|v| {
                v["source"] == "tracing"
                    && v["level"] == "warn"
                    && v["message"] == "BLE reconnect warn marker"
            })
            .expect("expected tracing warn entry in runtime.jsonl");
        assert_eq!(warn_entry["fields"]["attempt"], 2);
        assert!(
            !content.contains("debug spam must not be written"),
            "DEBUG tracing events must not pollute runtime.jsonl"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
