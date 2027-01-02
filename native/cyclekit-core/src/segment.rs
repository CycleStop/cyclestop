//! Segment engine, RFC 8785 JCS canonicalization, WGS84 projection, loop turnaround,
//! and `SimGradeController` (`WP-M1-03`).
//!
//! Pure Rust implementation matching `runtime/src/cyclestop_cyclekit_runtime/segment.py`.

use std::collections::{HashSet, VecDeque};
use std::fmt::Write as _;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::domain::py_round_ndigits;
use crate::domain::{
    ControlMode, SegmentCompletedEffort, SegmentLockedFinish, SegmentPhase, SegmentSectorSnapshot,
    SegmentSectorStatus, SegmentSummary, TelemetryDeltaActiveSector, TelemetryDeltaSegmentClock,
};
use crate::error::CycleKitCoreError;
use crate::kinematics::{self, VirtualKinematicsEngine};

pub const TURNAROUND_MARGIN_METERS: f64 = 60.0;
pub const TURNAROUND_DURATION_SECONDS: f64 = 1.6;
pub const TURNAROUND_EXIT_SPEED_MPS: f64 = 3.6;
pub const LANE_OFFSET_METERS: f64 = 1.45;
pub const TURNAROUND_BULGE_METERS: f64 = 4.0;

const MAX_SAFE_INT: i64 = (1_i64 << 53) - 1;
const WGS84_A: f64 = 6_378_137.0;
const WGS84_E2: f64 = 0.006_694_379_990_141_316_5;

/// Substep-interpolated lap boundary crossed during a segment physics tick (`segment.py:25-30`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct LapBoundary {
    pub crossed_at: f64,
    pub distance_m: f64,
    pub altitude_m: f64,
    pub avg_power_watts: Option<f64>,
    pub max_power_watts: Option<f64>,
}

/// Formats a finite IEEE-754 binary64 value according to RFC 8785 (JCS) / ES2015 / `segment.py:45-55`.
pub fn format_jcs_number(number: f64) -> Result<String, CycleKitCoreError> {
    if !number.is_finite() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "non-finite JSON number".to_string(),
        });
    }
    if number == 0.0 {
        return Ok("0".to_string());
    }
    let neg = number.is_sign_negative();
    let abs_num = number.abs();
    let mut buf = ryu::Buffer::new();
    let raw = buf.format_finite(abs_num);

    let (mantissa_str, mut exp): (&str, i32) = match raw.find(['e', 'E']) {
        Some(idx) => {
            let e: i32 = raw[idx + 1..]
                .parse()
                .map_err(|err| CycleKitCoreError::InvalidInput {
                    message: format!("failed to parse exponent from '{raw}': {err}"),
                })?;
            (&raw[..idx], e)
        }
        None => (raw, 0),
    };

    let mut digits = String::with_capacity(mantissa_str.len());
    if let Some(dot_idx) = mantissa_str.find('.') {
        digits.push_str(&mantissa_str[..dot_idx]);
        let frac = &mantissa_str[dot_idx + 1..];
        digits.push_str(frac);
        exp -= frac.len() as i32;
    } else {
        digits.push_str(mantissa_str);
    }

    let leading_zeros = digits.bytes().take_while(|&b| b == b'0').count();
    if leading_zeros > 0 {
        digits.drain(..leading_zeros);
    }
    while digits.ends_with('0') {
        digits.pop();
        exp += 1;
    }

    let k = digits.len() as i32;
    let n = exp + k - 1;

    let mut out = String::with_capacity(digits.len() + 8);
    if neg {
        out.push('-');
    }
    if (1e-6..1e21).contains(&abs_num) {
        let point_pos = n + 1;
        if point_pos >= k {
            out.push_str(&digits);
            for _ in 0..(point_pos - k) {
                out.push('0');
            }
        } else if point_pos > 0 {
            let split = point_pos as usize;
            out.push_str(&digits[..split]);
            out.push('.');
            out.push_str(&digits[split..]);
        } else {
            out.push_str("0.");
            for _ in 0..(-point_pos) {
                out.push('0');
            }
            out.push_str(&digits);
        }
    } else {
        if digits.len() == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        let _ = write!(&mut out, "e{n:+}");
    }
    Ok(out)
}

fn write_canonical(value: &Value, out: &mut String) -> Result<(), CycleKitCoreError> {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(num) => {
            let f = num.as_f64().ok_or_else(|| CycleKitCoreError::InvalidInput {
                message: "non-finite JSON number".to_string(),
            })?;
            out.push_str(&format_jcs_number(f)?);
        }
        Value::String(s) => {
            let escaped = serde_json::to_string(s).map_err(|err| CycleKitCoreError::InvalidInput {
                message: format!("failed to serialize JSON string: {err}"),
            })?;
            out.push_str(&escaped);
        }
        Value::Array(items) => {
            out.push('[');
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_canonical(item, out)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            // RFC 8785 §3.2.3: sort object keys by UTF-16BE code unit sequence (NOT UTF-8).
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (idx, (key, val)) in entries.into_iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let escaped_key =
                    serde_json::to_string(key).map_err(|err| CycleKitCoreError::InvalidInput {
                        message: format!("failed to serialize JSON key: {err}"),
                    })?;
                out.push_str(&escaped_key);
                out.push(':');
                write_canonical(val, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// Serializes any JSON value into RFC 8785 JCS canonical form matching `segment.py:33-55`.
pub fn canonical(value: &Value) -> Result<String, CycleKitCoreError> {
    let mut out = String::new();
    write_canonical(value, &mut out)?;
    Ok(out)
}

/// Computes lowercase hex SHA-256 of raw bytes.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Computes `"sha256:<64 hex>"` over the RFC 8785 JCS canonical encoding of `value`.
pub fn canonical_content_hash(value: &Value) -> Result<String, CycleKitCoreError> {
    let encoded = canonical(value)?;
    Ok(format!("sha256:{}", sha256_hex(encoded.as_bytes())))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn invalid_segment(field: &str) -> CycleKitCoreError {
    CycleKitCoreError::InvalidInput {
        message: format!("invalid segment {field}"),
    }
}

fn require(ok: bool, field: &str) -> Result<(), CycleKitCoreError> {
    if ok {
        Ok(())
    } else {
        Err(invalid_segment(field))
    }
}

fn require_exact_keys<'a>(
    value: &'a Value,
    expected: &[&str],
    name: &str,
) -> Result<&'a serde_json::Map<String, Value>, CycleKitCoreError> {
    let obj = value.as_object().ok_or_else(|| invalid_segment(name))?;
    if obj.len() != expected.len() || !expected.iter().all(|k| obj.contains_key(*k)) {
        return Err(invalid_segment(name));
    }
    Ok(obj)
}

fn json_number(value: &Value, low: f64, high: f64) -> Option<f64> {
    let n = match value {
        Value::Number(num) => num.as_f64()?,
        _ => return None,
    };
    (n.is_finite() && n >= low && n <= high).then_some(n)
}

fn json_integer(value: &Value, low: i64, high: i64) -> Option<i64> {
    let n = match value {
        Value::Number(num) => num.as_i64()?,
        _ => return None,
    };
    (low..=high).contains(&n).then_some(n)
}

fn json_non_empty_string(value: &Value) -> Option<&str> {
    let s = value.as_str()?;
    (!s.trim().is_empty()).then_some(s)
}

fn is_valid_slug(raw: &str) -> bool {
    (1..=256).contains(&raw.len())
        && raw
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

fn is_valid_built_in_author(author: &str) -> bool {
    if author == "CycleStop" {
        return true;
    }
    let Some(suffix) = author.strip_prefix("CycleStop ") else {
        return false;
    };
    (1..=64).contains(&suffix.len())
        && !suffix.trim().is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'-' | b'_'))
}

fn is_valid_built_in_source_id(source_id: &str, route_id: &str, revision: i64) -> bool {
    let suffix = format!(":{route_id}:r{revision}");
    let Some(product_key) = source_id.strip_suffix(&suffix) else {
        return false;
    };
    let Some(product_slug) = product_key.strip_prefix("cyclestop-") else {
        return false;
    };
    is_valid_slug(product_slug)
}

/// Optional bi-directional world corridor binding (`segment.py:121-130`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct WorldBinding {
    #[serde(rename = "worldId")]
    pub world_id: String,
    pub direction: i8,
    #[serde(rename = "leadInWorldMeters")]
    pub lead_in_world_meters: i64,
    #[serde(rename = "startWorldMeters")]
    pub start_world_meters: i64,
    #[serde(rename = "endWorldMeters")]
    pub end_world_meters: i64,
}

/// Geographic anchor for WGS84 local tangent plane projection (`segment.py:101-104`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct GeoAnchor {
    #[serde(rename = "originLatDeg")]
    pub origin_lat_deg: f64,
    #[serde(rename = "originLonDeg")]
    pub origin_lon_deg: f64,
    #[serde(rename = "originAltitudeMeters")]
    pub origin_altitude_meters: f64,
    #[serde(rename = "hasRealGeoPath")]
    pub has_real_geo_path: bool,
}

/// Static sector metadata within a validated `SegmentRoute` (`segment.py:136-151`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSectorDef {
    pub id: String,
    pub index: u32,
    pub name: String,
    #[serde(rename = "startMeters")]
    pub start_meters: f64,
    #[serde(rename = "endMeters")]
    pub end_meters: f64,
    #[serde(rename = "distanceMeters")]
    pub distance_meters: f64,
    #[serde(rename = "elevationGainMeters")]
    pub elevation_gain_meters: f64,
    #[serde(rename = "avgGradePercent")]
    pub avg_grade_percent: f64,
    #[serde(rename = "maxGradePercent")]
    pub max_grade_percent: f64,
}

/// Strictly validated open segment route (`segment.py:79-207`).
#[derive(Debug, Clone, PartialEq)]
pub struct SegmentRoute {
    pub route_id: String,
    pub name: String,
    pub revision: i32,
    pub content_hash: Option<String>,
    pub world_binding: Option<WorldBinding>,
    pub start: f64,
    pub end: f64,
    pub total: f64,
    pub distance: f64,
    pub ascent: i32,
    pub sectors: Vec<SegmentSectorDef>,
    x: Arc<[f64]>,
    y: Arc<[f64]>,
    z: Arc<[f64]>,
    grade: Arc<[f64]>,
    pub geo: GeoAnchor,
}

impl SegmentRoute {
    /// Parses and strictly validates a segment JSON payload (including RFC 8785 JCS `contentHash`
    /// verification whenever `contentHash` is present).
    pub fn from_json_value(payload: &Value) -> Result<Self, CycleKitCoreError> {
        let root = payload
            .as_object()
            .ok_or_else(|| CycleKitCoreError::InvalidInput {
                message: "invalid segment payload".to_string(),
            })?;

        let has_content_hash = root.contains_key("contentHash");
        let digest_val = root.get("contentHash");

        let mut body_map = root.clone();
        body_map.remove("contentHash");
        let has_world_binding = body_map.contains_key("worldBinding");
        let expected_body_keys: &[&str] = if has_world_binding {
            &[
                "schemaVersion",
                "id",
                "revision",
                "name",
                "nameSortKey",
                "region",
                "description",
                "biomeTheme",
                "provenance",
                "geoAnchor",
                "trackBounds",
                "metrics",
                "profileGrid",
                "sectors",
                "worldBinding",
            ]
        } else {
            &[
                "schemaVersion",
                "id",
                "revision",
                "name",
                "nameSortKey",
                "region",
                "description",
                "biomeTheme",
                "provenance",
                "geoAnchor",
                "trackBounds",
                "metrics",
                "profileGrid",
                "sectors",
            ]
        };
        if body_map.len() != expected_body_keys.len()
            || !expected_body_keys.iter().all(|k| body_map.contains_key(*k))
        {
            return Err(invalid_segment("body"));
        }

        require(
            json_integer(&body_map["schemaVersion"], 2, 2) == Some(2),
            "schemaVersion",
        )?;

        let route_id = body_map["id"]
            .as_str()
            .filter(|s| is_valid_slug(s))
            .ok_or_else(|| invalid_segment("id"))?
            .to_string();

        let revision_i64 = json_integer(&body_map["revision"], 1, MAX_SAFE_INT)
            .ok_or_else(|| invalid_segment("revision"))?;
        let revision = i32::try_from(revision_i64).map_err(|_| invalid_segment("revision"))?;

        for key in ["name", "nameSortKey", "region", "description"] {
            require(json_non_empty_string(&body_map[key]).is_some(), "metadata")?;
        }
        let name = body_map["name"].as_str().unwrap_or_default().to_string();

        let biome = body_map["biomeTheme"]
            .as_str()
            .ok_or_else(|| invalid_segment("biomeTheme"))?;
        require(matches!(biome, "alpine" | "pine" | "shore"), "biomeTheme")?;

        let prov = require_exact_keys(
            &body_map["provenance"],
            &["source", "sourceId", "author"],
            "provenance",
        )?;
        let prov_source = prov["source"]
            .as_str()
            .ok_or_else(|| invalid_segment("provenance"))?;
        let prov_author =
            json_non_empty_string(&prov["author"]).ok_or_else(|| invalid_segment("provenance"))?;
        let prov_source_id = json_non_empty_string(&prov["sourceId"])
            .ok_or_else(|| invalid_segment("provenance"))?;
        require(
            matches!(prov_source, "BUILT_IN" | "CLOUD_OFFICIAL"),
            "provenance",
        )?;
        if prov_source == "BUILT_IN" {
            require(
                is_valid_built_in_author(prov_author)
                    && is_valid_built_in_source_id(prov_source_id, &route_id, revision_i64),
                "provenance",
            )?;
        }

        let geo_obj = require_exact_keys(
            &body_map["geoAnchor"],
            &[
                "originLatDeg",
                "originLonDeg",
                "originAltitudeMeters",
                "hasRealGeoPath",
            ],
            "geoAnchor",
        )?;
        let origin_lat = json_number(&geo_obj["originLatDeg"], -85.0, 85.0)
            .ok_or_else(|| invalid_segment("geoAnchor"))?;
        let origin_lon = json_number(&geo_obj["originLonDeg"], -180.0, 180.0)
            .ok_or_else(|| invalid_segment("geoAnchor"))?;
        let origin_alt = json_number(
            &geo_obj["originAltitudeMeters"],
            f64::NEG_INFINITY,
            f64::INFINITY,
        )
        .ok_or_else(|| invalid_segment("geoAnchor"))?;
        let has_real_geo_path = geo_obj["hasRealGeoPath"]
            .as_bool()
            .ok_or_else(|| invalid_segment("geoAnchor"))?;
        let geo = GeoAnchor {
            origin_lat_deg: origin_lat,
            origin_lon_deg: origin_lon,
            origin_altitude_meters: origin_alt,
            has_real_geo_path,
        };

        let metrics = require_exact_keys(
            &body_map["metrics"],
            &[
                "distanceMeters",
                "totalAscentMeters",
                "totalDescentMeters",
                "avgGradePercent",
                "maxGradePercent",
                "climbCategory",
                "catalogRank",
            ],
            "metrics",
        )?;
        let max_distance = ((1_i64 << 53) - 501) as f64;
        let distance = json_number(&metrics["distanceMeters"], 5.0, max_distance)
            .filter(|d| *d % 5.0 == 0.0)
            .ok_or_else(|| invalid_segment("metrics.distanceMeters"))?;
        let total_ascent = json_integer(&metrics["totalAscentMeters"], 0, 65_534)
            .ok_or_else(|| invalid_segment("metrics"))? as i32;
        let _total_descent = json_integer(&metrics["totalDescentMeters"], 0, 65_534)
            .ok_or_else(|| invalid_segment("metrics"))?;
        let _catalog_rank = json_integer(&metrics["catalogRank"], 0, MAX_SAFE_INT)
            .ok_or_else(|| invalid_segment("metrics"))?;
        let climb_cat = metrics["climbCategory"]
            .as_str()
            .ok_or_else(|| invalid_segment("metrics"))?;
        require(
            matches!(
                climb_cat,
                "HC" | "CAT_1" | "CAT_2" | "CAT_3" | "CAT_4" | "ROLLING"
            ),
            "metrics",
        )?;
        for grade_key in ["avgGradePercent", "maxGradePercent"] {
            require(
                json_number(&metrics[grade_key], -25.0, 25.0).is_some(),
                "metrics",
            )?;
        }

        let bounds = require_exact_keys(
            &body_map["trackBounds"],
            &["segmentStartMeters", "segmentEndMeters", "totalTrackMeters"],
            "trackBounds",
        )?;
        let grid = require_exact_keys(
            &body_map["profileGrid"],
            &[
                "stepMeters",
                "pointCount",
                "xMeters",
                "yAltitudeMeters",
                "zMeters",
                "gradePercent",
                "curvature",
            ],
            "profileGrid",
        )?;

        let end = 200.0 + distance;
        let end_i64 = end as i64;
        let seg_start = json_number(&bounds["segmentStartMeters"], 200.0, 200.0);
        let seg_end = json_number(&bounds["segmentEndMeters"], end, end);
        let total_i64 = json_integer(&bounds["totalTrackMeters"], end_i64 + 300, MAX_SAFE_INT);
        require(
            seg_start == Some(200.0) && seg_end == Some(end) && total_i64.is_some(),
            "trackBounds",
        )?;
        let total_i64 = total_i64.unwrap_or(0);

        let step_meters = json_number(&grid["stepMeters"], 5.0, 5.0);
        let count_i64 = json_integer(&grid["pointCount"], 101, MAX_SAFE_INT);
        require(
            step_meters == Some(5.0)
                && count_i64.is_some_and(|c| total_i64 == (c - 1).saturating_mul(5)),
            "profileGrid",
        )?;
        let count = count_i64.unwrap_or(0) as usize;

        let world_binding = if has_world_binding {
            let b_obj = require_exact_keys(
                &body_map["worldBinding"],
                &[
                    "worldId",
                    "direction",
                    "leadInWorldMeters",
                    "startWorldMeters",
                    "endWorldMeters",
                ],
                "worldBinding",
            )?;
            let world_id = b_obj["worldId"]
                .as_str()
                .filter(|s| is_valid_slug(s))
                .ok_or_else(|| invalid_segment("worldBinding"))?
                .to_string();
            let dir_i64 = json_integer(&b_obj["direction"], -1, 1)
                .filter(|&d| d == -1 || d == 1)
                .ok_or_else(|| invalid_segment("worldBinding"))?;
            let lead = json_integer(&b_obj["leadInWorldMeters"], 0, MAX_SAFE_INT)
                .filter(|v| v % 5 == 0)
                .ok_or_else(|| invalid_segment("worldBinding"))?;
            let start_w = json_integer(&b_obj["startWorldMeters"], 0, MAX_SAFE_INT)
                .filter(|v| v % 5 == 0)
                .ok_or_else(|| invalid_segment("worldBinding"))?;
            let finish_w = json_integer(&b_obj["endWorldMeters"], 0, MAX_SAFE_INT)
                .filter(|v| v % 5 == 0)
                .ok_or_else(|| invalid_segment("worldBinding"))?;
            let dir128 = i128::from(dir_i64);
            let far_world = i128::from(lead) + dir128 * i128::from(total_i64);
            require(
                dir128 * (i128::from(start_w) - i128::from(lead)) == 200
                    && dir128 * (i128::from(finish_w) - i128::from(lead)) == i128::from(end_i64)
                    && (0..(1_i128 << 53)).contains(&far_world),
                "worldBinding",
            )?;
            Some(WorldBinding {
                world_id,
                direction: dir_i64 as i8,
                lead_in_world_meters: lead,
                start_world_meters: start_w,
                end_world_meters: finish_w,
            })
        } else {
            None
        };

        let parse_grid_array = |key: &str, limit: f64| -> Result<Arc<[f64]>, CycleKitCoreError> {
            let arr = grid[key].as_array().ok_or_else(|| invalid_segment(key))?;
            if arr.len() != count {
                return Err(invalid_segment(key));
            }
            let mut out = Vec::with_capacity(count);
            for elem in arr {
                let v = json_number(elem, -limit, limit).ok_or_else(|| invalid_segment(key))?;
                out.push(v);
            }
            Ok(out.into())
        };

        let x = parse_grid_array("xMeters", f64::INFINITY)?;
        let y = parse_grid_array("yAltitudeMeters", f64::INFINITY)?;
        let z = parse_grid_array("zMeters", f64::INFINITY)?;
        let grade = parse_grid_array("gradePercent", 25.0)?;
        let _curvature = parse_grid_array("curvature", 0.167)?;

        let raw_sectors = body_map["sectors"]
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or_else(|| invalid_segment("sectors"))?;
        let mut sectors = Vec::with_capacity(raw_sectors.len());
        let mut cursor = 200.0;
        let mut seen_ids = HashSet::with_capacity(raw_sectors.len());
        for (i, raw_sector) in raw_sectors.iter().enumerate() {
            let s_obj = require_exact_keys(
                raw_sector,
                &[
                    "id",
                    "index",
                    "name",
                    "startMeters",
                    "endMeters",
                    "distanceMeters",
                    "elevationGainMeters",
                    "avgGradePercent",
                    "maxGradePercent",
                ],
                "sector",
            )?;
            let sid =
                json_non_empty_string(&s_obj["id"]).ok_or_else(|| invalid_segment("sector"))?;
            require(!seen_ids.contains(sid), "sector")?;
            let idx = json_integer(&s_obj["index"], 0, MAX_SAFE_INT)
                .ok_or_else(|| invalid_segment("sector"))?;
            require(idx == i as i64, "sector")?;
            let sname =
                json_non_empty_string(&s_obj["name"]).ok_or_else(|| invalid_segment("sector"))?;
            let s_start = json_number(&s_obj["startMeters"], f64::NEG_INFINITY, f64::INFINITY)
                .ok_or_else(|| invalid_segment("sector"))?;
            require(s_start == cursor, "sector")?;
            let stop = json_number(&s_obj["endMeters"], cursor, end)
                .filter(|&v| v > cursor)
                .ok_or_else(|| invalid_segment("sector"))?;
            let s_dist = json_number(&s_obj["distanceMeters"], f64::NEG_INFINITY, f64::INFINITY)
                .ok_or_else(|| invalid_segment("sector"))?;
            require(s_dist == stop - cursor, "sector")?;
            let elev_gain = json_number(&s_obj["elevationGainMeters"], 0.0, f64::INFINITY)
                .ok_or_else(|| invalid_segment("sector"))?;
            let avg_grade = json_number(&s_obj["avgGradePercent"], -25.0, 25.0)
                .ok_or_else(|| invalid_segment("sector"))?;
            let max_grade = json_number(&s_obj["maxGradePercent"], -25.0, 25.0)
                .ok_or_else(|| invalid_segment("sector"))?;

            seen_ids.insert(sid.to_string());
            sectors.push(SegmentSectorDef {
                id: sid.to_string(),
                index: i as u32,
                name: sname.to_string(),
                start_meters: s_start,
                end_meters: stop,
                distance_meters: s_dist,
                elevation_gain_meters: elev_gain,
                avg_grade_percent: avg_grade,
                max_grade_percent: max_grade,
            });
            cursor = stop;
        }
        require(cursor == end, "sector coverage")?;

        let body_value = Value::Object(body_map);
        let encoded = canonical(&body_value)?;
        let content_hash = if has_content_hash {
            let computed = format!("sha256:{}", sha256_hex(encoded.as_bytes()));
            let digest_str = digest_val
                .and_then(|v| v.as_str())
                .filter(|s| s.is_ascii())
                .ok_or_else(|| invalid_segment("contentHash"))?;
            require(
                constant_time_eq(computed.as_bytes(), digest_str.as_bytes()),
                "contentHash",
            )?;
            Some(digest_str.to_string())
        } else {
            None
        };

        Ok(Self {
            route_id,
            name,
            revision,
            content_hash,
            world_binding,
            start: 200.0,
            end,
            total: total_i64 as f64,
            distance,
            ascent: total_ascent,
            sectors,
            x,
            y,
            z,
            grade,
            geo,
        })
    }

    /// Parses and validates a segment JSON document from raw UTF-8 bytes or string.
    pub fn from_json_str(raw: &str) -> Result<Self, CycleKitCoreError> {
        let value: Value =
            serde_json::from_str(raw).map_err(|err| CycleKitCoreError::InvalidInput {
                message: format!("invalid segment JSON: {err}"),
            })?;
        Self::from_json_value(&value)
    }

    /// Returns `true` when this route is strictly non-geographic with zero horizontal anchor
    /// and no private world binding (so FIT exports never emit real-world GPS coordinates).
    pub fn is_positionless_synthetic(&self) -> bool {
        !self.geo.has_real_geo_path
            && self.geo.origin_lat_deg == 0.0
            && self.geo.origin_lon_deg == 0.0
            && self.world_binding.is_none()
    }

    /// Scans an open scene pack JSON tree for forbidden geographic coordinate keys or redline text.
    fn scan_open_scene_geo_redlines(value: &Value) -> Result<(), CycleKitCoreError> {
        const FORBIDDEN_KEYS: &[&str] = &[
            "lat",
            "lon",
            "lng",
            "latitude",
            "longitude",
            "wgs84",
            "crs",
            "epsg",
            "srid",
            "gps",
            "georeference",
            "geotransform",
            "admindivision",
            "nationalborder",
        ];
        const FORBIDDEN_TEXTS: &[&str] = &[
            "wgs84",
            "epsg:",
            "latitude",
            "longitude",
            "geotiff",
            "unredacted aerial",
            "national border",
            "admin division",
            "administrative division",
            "military base",
            "国界",
            "行政区划",
            "涉密",
            "敏感点位",
            "未脱敏航拍",
            "真实经纬",
        ];

        match value {
            Value::Object(map) => {
                for (k, v) in map {
                    let lower = k.to_ascii_lowercase();
                    if FORBIDDEN_KEYS.contains(&lower.as_str()) {
                        return Err(invalid_segment("open scene forbidden geographic key"));
                    }
                    Self::scan_open_scene_geo_redlines(v)?;
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    Self::scan_open_scene_geo_redlines(item)?;
                }
            }
            Value::String(text) => {
                let lower = text.to_ascii_lowercase();
                if FORBIDDEN_TEXTS
                    .iter()
                    .any(|needle| lower.contains(needle) || text.contains(needle))
                {
                    return Err(invalid_segment("open scene forbidden geographic reference"));
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// Parses a CycleStop Open Asset Pack v0.1 `scene.json` descriptor directly into an
    /// in-memory positionless `SegmentRoute` (zero horizontal anchor, `hasRealGeoPath = false`,
    /// no world binding, canonical content SHA-256 hash, 5 m profile grid with 200 m lead-in
    /// and 300 m run-out).
    ///
    /// Rejects unsupported schema versions, forbidden geographic keys/text, grade/ascent
    /// inconsistencies, and multi-segment descriptors unless a target segment ID is explicitly
    /// selected via [`Self::from_open_scene_pack_value_for_segment`].
    pub fn from_open_scene_pack_value(payload: &Value) -> Result<Self, CycleKitCoreError> {
        Self::from_open_scene_pack_value_for_segment(payload, None)
    }

    /// Parses a CycleStop Open Asset Pack v0.1 `scene.json` descriptor, optionally selecting a
    /// specific segment by `segment_id`. When `segment_id` is `None`, the pack must contain
    /// exactly one segment (multi-segment packs without explicit selection are rejected).
    pub fn from_open_scene_pack_value_for_segment(
        payload: &Value,
        segment_id: Option<&str>,
    ) -> Result<Self, CycleKitCoreError> {
        let root = payload
            .as_object()
            .ok_or_else(|| invalid_segment("open scene root"))?;

        // Strict supported spec version (matches packctl SUPPORTED_SPEC_MAX_PATCH = 0 -> 0.1.0 only)
        let schema_ver = root
            .get("schemaVersion")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid_segment("open scene schemaVersion"))?;
        require(schema_ver == "0.1.0", "open scene schemaVersion")?;

        // Reject forbidden real-world geographic keys or redline strings anywhere in the document
        Self::scan_open_scene_geo_redlines(payload)?;

        let cs = root
            .get("coordinateSystem")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid_segment("open scene coordinateSystem"))?;
        require(
            cs.get("mode").and_then(Value::as_str) == Some("local-relative")
                && cs.get("handedness").and_then(Value::as_str) == Some("right-handed")
                && cs.get("upAxis").and_then(Value::as_str) == Some("Y")
                && cs.get("originZeroed").and_then(Value::as_bool) == Some(true)
                && cs.get("distanceUnit").and_then(Value::as_str) == Some("mm")
                && cs.get("elevationUnit").and_then(Value::as_str) == Some("mm")
                && cs.get("headingUnit").and_then(Value::as_str) == Some("urad")
                && cs.get("gradeUnit").and_then(Value::as_str) == Some("bps"),
            "open scene coordinateSystem",
        )?;

        let geo_comp = root
            .get("geoCompliance")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid_segment("open scene geoCompliance"))?;
        for flag in [
            "relativeCoordinatesOnly",
            "containsNoBordersOrAdminDivisions",
            "containsNoSensitiveLocations",
            "containsNoUnredactedAerialImagery",
            "fitPositionlessOutput",
        ] {
            require(
                geo_comp.get(flag).and_then(Value::as_bool) == Some(true),
                "open scene geoCompliance",
            )?;
        }

        let segments = root
            .get("segments")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .ok_or_else(|| invalid_segment("open scene segments"))?;

        // Validate unique segment IDs across the pack and require explicit selection for multi-segment packs
        let mut seen_seg_ids = HashSet::with_capacity(segments.len());
        let mut selected_seg = None;
        for item in segments {
            let obj = item
                .as_object()
                .ok_or_else(|| invalid_segment("open scene segment entry"))?;
            let sid = obj
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| is_valid_slug(s))
                .ok_or_else(|| invalid_segment("open scene segment id"))?;
            require(seen_seg_ids.insert(sid), "open scene duplicate segment id")?;
            if let Some(target_id) = segment_id {
                if sid == target_id {
                    selected_seg = Some(obj);
                }
            }
        }
        let seg = match segment_id {
            Some(_) => selected_seg
                .ok_or_else(|| invalid_segment("open scene requested segment id not found"))?,
            None => {
                require(
                    segments.len() == 1,
                    "open scene multiple segments require explicit selection",
                )?;
                segments[0]
                    .as_object()
                    .ok_or_else(|| invalid_segment("open scene segments[0]"))?
            }
        };

        let route_id = seg
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| is_valid_slug(s))
            .ok_or_else(|| invalid_segment("open scene segment id"))?
            .to_string();

        let name_obj = seg
            .get("name")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid_segment("open scene segment name"))?;
        let name = name_obj
            .get("zh-CN")
            .or_else(|| name_obj.get("en"))
            .and_then(json_non_empty_string)
            .ok_or_else(|| invalid_segment("open scene segment name"))?
            .to_string();

        let start_mm = seg
            .get("startDistanceMm")
            .and_then(|v| json_integer(v, 0, 0))
            .ok_or_else(|| invalid_segment("open scene startDistanceMm"))?;
        let end_mm = seg
            .get("endDistanceMm")
            .and_then(|v| json_integer(v, 5_000, 500_000_000))
            .filter(|d| *d % 5_000 == 0)
            .ok_or_else(|| invalid_segment("open scene endDistanceMm"))?;
        require(start_mm == 0, "open scene startDistanceMm")?;

        let declared_ascent_mm = seg
            .get("totalAscentMm")
            .and_then(|v| json_integer(v, 0, 20_000_000))
            .ok_or_else(|| invalid_segment("open scene totalAscentMm"))?;
        let declared_max_grade_bps = seg
            .get("maxGradeBps")
            .and_then(|v| json_integer(v, -2_500, 2_500))
            .ok_or_else(|| invalid_segment("open scene maxGradeBps"))?;

        let raw_samples = seg
            .get("samples")
            .and_then(Value::as_array)
            .filter(|a| a.len() >= 2)
            .ok_or_else(|| invalid_segment("open scene samples"))?;

        let mut sample_d_m = Vec::with_capacity(raw_samples.len());
        let mut sample_e_m = Vec::with_capacity(raw_samples.len());
        let mut sample_h_rad = Vec::with_capacity(raw_samples.len());
        let mut sample_g_pct = Vec::with_capacity(raw_samples.len());
        let mut prev_dist = -1_i64;
        let mut recomputed_ascent_mm = 0_i64;
        let mut recomputed_max_grade_bps = i64::MIN;
        let mut first_elev_mm = 0_i64;
        let mut prev_elev_mm = 0_i64;

        for (idx, item) in raw_samples.iter().enumerate() {
            let obj = item
                .as_object()
                .ok_or_else(|| invalid_segment("open scene sample"))?;
            let d_mm = obj
                .get("distanceMm")
                .and_then(|v| json_integer(v, 0, 500_000_000))
                .ok_or_else(|| invalid_segment("open scene sample.distanceMm"))?;
            let e_mm = obj
                .get("elevationMm")
                .and_then(|v| json_integer(v, -5_000_000, 10_000_000))
                .ok_or_else(|| invalid_segment("open scene sample.elevationMm"))?;
            let h_urad = obj
                .get("headingUrad")
                .and_then(|v| json_integer(v, -6_283_186, 6_283_186))
                .ok_or_else(|| invalid_segment("open scene sample.headingUrad"))?;
            let g_bps = obj
                .get("gradeBps")
                .and_then(|v| json_integer(v, -2_500, 2_500))
                .ok_or_else(|| invalid_segment("open scene sample.gradeBps"))?;

            if idx == 0 {
                require(d_mm == 0, "open scene sample[0].distanceMm")?;
                first_elev_mm = e_mm;
            } else {
                let d_dist = d_mm - prev_dist;
                require(d_dist > 0, "open scene non-monotonic distanceMm")?;
                let d_elev = e_mm - prev_elev_mm;
                if d_elev > 0 {
                    recomputed_ascent_mm += d_elev;
                }
                let expected_grade_bps = ((d_elev as f64 / d_dist as f64) * 10_000.0).round() as i64;
                require(
                    (g_bps - expected_grade_bps).abs() <= 25,
                    "open scene sample gradeBps inconsistent with elevation delta",
                )?;
                recomputed_max_grade_bps = recomputed_max_grade_bps.max(g_bps);
            }
            prev_dist = d_mm;
            prev_elev_mm = e_mm;

            sample_d_m.push((d_mm as f64) / 1000.0);
            sample_e_m.push((e_mm as f64) / 1000.0);
            sample_h_rad.push((h_urad as f64) / 1_000_000.0);
            sample_g_pct.push((g_bps as f64) / 100.0);
        }
        require(prev_dist == end_mm, "open scene samples endDistanceMm")?;
        require(
            (declared_ascent_mm - recomputed_ascent_mm).abs() <= 50,
            "open scene totalAscentMm inconsistent with samples",
        )?;
        require(
            recomputed_max_grade_bps != i64::MIN
                && (declared_max_grade_bps - recomputed_max_grade_bps).abs() <= 25,
            "open scene maxGradeBps inconsistent with samples",
        )?;
        if seg.get("topology").and_then(Value::as_str) == Some("loop") {
            let tol = seg
                .get("loopClosureToleranceMm")
                .and_then(|v| json_integer(v, 0, 5_000))
                .unwrap_or(500);
            require(
                (prev_elev_mm - first_elev_mm).abs() <= tol,
                "open scene loop closure exceeded",
            )?;
        }

        // Bind content_hash deterministically to canonical RFC 8785 JCS encoding of payload + selected segment
        let canonical_doc = canonical(payload)?;
        let content_digest = format!(
            "sha256:{}",
            sha256_hex(format!("{route_id}\n{canonical_doc}").as_bytes())
        );

        // Build 5 m core profile grid by integrating local relative headings and resampling elevation/grade.
        let distance_m = (end_mm / 1000) as usize;
        let core_steps = distance_m / 5;
        let origin_alt = 300.0_f64;

        let mut core_x = Vec::with_capacity(core_steps + 1);
        let mut core_z = Vec::with_capacity(core_steps + 1);
        let mut core_y = Vec::with_capacity(core_steps + 1);
        let mut core_grade = Vec::with_capacity(core_steps + 1);

        let interp_sample = |s_m: f64| -> (f64, f64, f64) {
            let pos = sample_d_m
                .partition_point(|&d| d < s_m)
                .saturating_sub(1)
                .min(sample_d_m.len() - 2);
            let span = (sample_d_m[pos + 1] - sample_d_m[pos]).max(1e-9);
            let u = ((s_m - sample_d_m[pos]) / span).clamp(0.0, 1.0);
            let elev = sample_e_m[pos] + (sample_e_m[pos + 1] - sample_e_m[pos]) * u;
            let heading = sample_h_rad[pos] + (sample_h_rad[pos + 1] - sample_h_rad[pos]) * u;
            let grade = sample_g_pct[pos] + (sample_g_pct[pos + 1] - sample_g_pct[pos]) * u;
            (origin_alt + elev, heading, grade.clamp(-25.0, 25.0))
        };

        let mut cur_x = 0.0_f64;
        let mut cur_z = 0.0_f64;
        for step_idx in 0..=core_steps {
            let s_m = (step_idx * 5) as f64;
            let (alt, heading, grade) = interp_sample(s_m);
            if step_idx > 0 {
                cur_x += 5.0 * heading.cos();
                cur_z += 5.0 * heading.sin();
            }
            core_x.push(cur_x);
            core_z.push(cur_z);
            core_y.push(alt);
            core_grade.push(grade);
        }

        // Prepend 200 m lead-in (40 steps) and append 300 m run-out (60 steps)
        const LEAD_STEPS: usize = 40;
        const RUNOUT_STEPS: usize = 60;
        let hermite = |t: f64| -> f64 {
            let c = t.clamp(0.0, 1.0);
            c * c * (3.0 - 2.0 * c)
        };

        let start_dx = (core_x[1] - core_x[0]) / 5.0;
        let start_dz = (core_z[1] - core_z[0]) / 5.0;
        let end_dx = (core_x[core_steps] - core_x[core_steps - 1]) / 5.0;
        let end_dz = (core_z[core_steps] - core_z[core_steps - 1]) / 5.0;

        let mut lead_grades = Vec::with_capacity(LEAD_STEPS);
        for k in 0..LEAD_STEPS {
            let s = (k * 5) as f64;
            let g0 = core_grade[0];
            let g = if g0 > 6.0 {
                5.0 * hermite(s / 120.0) + (g0 - 5.0) * hermite((s - 120.0) / 80.0)
            } else {
                g0 * hermite(s / 200.0)
            };
            lead_grades.push(g);
        }
        let mut pre_y_rev = vec![core_y[0]];
        let mut prev_g = core_grade[0];
        for &g in lead_grades.iter().rev() {
            let next_y = *pre_y_rev.last().unwrap() - (prev_g + g) / 40.0;
            pre_y_rev.push(next_y);
            prev_g = g;
        }

        let mut runout_grades = Vec::with_capacity(RUNOUT_STEPS);
        let mut post_y = Vec::with_capacity(RUNOUT_STEPS);
        let mut last_y = core_y[core_steps];
        let mut last_g = core_grade[core_steps];
        for k in 1..=RUNOUT_STEPS {
            let s = (k * 5) as f64;
            let g = core_grade[core_steps] * (1.0 - hermite(s / 60.0));
            last_y += (last_g + g) / 40.0;
            runout_grades.push(g);
            post_y.push(last_y);
            last_g = g;
        }

        let total_pts = LEAD_STEPS + core_steps + 1 + RUNOUT_STEPS;
        let mut x = Vec::with_capacity(total_pts);
        let mut y = Vec::with_capacity(total_pts);
        let mut z = Vec::with_capacity(total_pts);
        let mut grade = Vec::with_capacity(total_pts);

        for k in (1..=LEAD_STEPS).rev() {
            x.push(core_x[0] - (k * 5) as f64 * start_dx);
            z.push(core_z[0] - (k * 5) as f64 * start_dz);
        }
        x.extend_from_slice(&core_x);
        z.extend_from_slice(&core_z);
        for k in 1..=RUNOUT_STEPS {
            x.push(core_x[core_steps] + (k * 5) as f64 * end_dx);
            z.push(core_z[core_steps] + (k * 5) as f64 * end_dz);
        }

        y.extend(pre_y_rev[1..].iter().rev().copied());
        y.extend_from_slice(&core_y);
        y.extend_from_slice(&post_y);

        grade.extend_from_slice(&lead_grades);
        grade.extend_from_slice(&core_grade);
        grade.extend_from_slice(&runout_grades);

        // Build contiguous sectors from scene.json sections[]
        let raw_sections = seg
            .get("sections")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .ok_or_else(|| invalid_segment("open scene sections"))?;
        let mut sectors = Vec::with_capacity(raw_sections.len());
        let mut cursor_mm = 0_i64;
        for (idx, item) in raw_sections.iter().enumerate() {
            let sec = item
                .as_object()
                .ok_or_else(|| invalid_segment("open scene section"))?;
            let sid = sec
                .get("id")
                .and_then(json_non_empty_string)
                .ok_or_else(|| invalid_segment("open scene section.id"))?
                .to_string();
            let s_mm = sec
                .get("startDistanceMm")
                .and_then(|v| json_integer(v, 0, end_mm))
                .ok_or_else(|| invalid_segment("open scene section.startDistanceMm"))?;
            let e_mm = sec
                .get("endDistanceMm")
                .and_then(|v| json_integer(v, 1, end_mm))
                .ok_or_else(|| invalid_segment("open scene section.endDistanceMm"))?;
            require(s_mm == cursor_mm && e_mm > s_mm, "open scene section continuity")?;
            let s_m = (s_mm as f64) / 1000.0;
            let e_m = (e_mm as f64) / 1000.0;
            let dist = e_m - s_m;
            let (alt0, _, g0) = interp_sample(s_m);
            let (alt1, _, g1) = interp_sample(e_m);
            let gain = (alt1 - alt0).max(0.0);
            sectors.push(SegmentSectorDef {
                id: sid.clone(),
                index: idx as u32,
                name: sid,
                start_meters: 200.0 + s_m,
                end_meters: 200.0 + e_m,
                distance_meters: dist,
                elevation_gain_meters: gain,
                avg_grade_percent: ((alt1 - alt0) * 100.0 / dist).clamp(-25.0, 25.0),
                max_grade_percent: g0.max(g1),
            });
            cursor_mm = e_mm;
        }
        require(cursor_mm == end_mm, "open scene section coverage")?;

        let dist_f = distance_m as f64;
        let ascent_m = ((recomputed_ascent_mm as f64) / 1000.0).round() as i32;
        Ok(Self {
            route_id,
            name,
            revision: 1,
            content_hash: Some(content_digest),
            world_binding: None,
            start: 200.0,
            end: 200.0 + dist_f,
            total: 200.0 + dist_f + 300.0,
            distance: dist_f,
            ascent: ascent_m,
            sectors,
            x: x.into(),
            y: y.into(),
            z: z.into(),
            grade: grade.into(),
            geo: GeoAnchor {
                origin_lat_deg: 0.0,
                origin_lon_deg: 0.0,
                origin_altitude_meters: origin_alt,
                has_real_geo_path: false,
            },
        })
    }

    /// Parses a CycleStop Open Asset Pack v0.1 `scene.json` string into a positionless `SegmentRoute`.
    pub fn from_open_scene_pack_str(raw: &str) -> Result<Self, CycleKitCoreError> {
        let value: Value =
            serde_json::from_str(raw).map_err(|err| CycleKitCoreError::InvalidInput {
                message: format!("invalid open scene JSON: {err}"),
            })?;
        Self::from_open_scene_pack_value(&value)
    }

    fn interpolate(&self, values: &[f64], s: f64) -> f64 {
        let u = s.clamp(0.0, self.total) / 5.0;
        let i = (u as usize).min(values.len() - 2);
        values[i] + (values[i + 1] - values[i]) * (u - i as f64)
    }

    /// Linearly interpolated 3D `(x, y, z)` coordinates along the route profile grid.
    pub fn position(&self, s: f64) -> (f64, f64, f64) {
        (
            self.interpolate(&self.x, s),
            self.interpolate(&self.y, s),
            self.interpolate(&self.z, s),
        )
    }

    /// Returns `(altitude_meters, grade_ratio)` at `s`, flattening grade to `0.0` outside `[0, total]`.
    pub fn sample(&self, s: f64) -> (f64, f64) {
        let grade = if (0.0..=self.total).contains(&s) {
            self.interpolate(&self.grade, s) / 100.0
        } else {
            0.0
        };
        (self.interpolate(&self.y, s), grade)
    }

    /// Projects local tangent-plane `(x, z)` offsets into WGS84 `(lat_deg, lon_deg)` with dateline wraparound.
    pub fn project(&self, x: f64, z: f64) -> (f64, f64) {
        let lat = self.geo.origin_lat_deg;
        let lon = self.geo.origin_lon_deg;
        let phi = lat.to_radians();
        let sin_phi = phi.sin();
        let w = (1.0 - WGS84_E2 * sin_phi * sin_phi).sqrt();
        let rn = WGS84_A / w;
        let rm = WGS84_A * (1.0 - WGS84_E2) / (w * w * w);
        let out_lat = lat - (z / rm).to_degrees();
        let out_lon = (lon + (x / (rn * phi.cos())).to_degrees() + 180.0).rem_euclid(360.0) - 180.0;
        (out_lat, out_lon)
    }

    /// Returns WGS84 centerline `(lat, lon)` when `hasRealGeoPath` is true and `0 <= s <= total`.
    pub fn coordinates(&self, s: f64) -> (Option<f64>, Option<f64>) {
        if !self.geo.has_real_geo_path || !(0.0..=self.total).contains(&s) {
            return (None, None);
        }
        let (x, _, z) = self.position(s);
        let (lat, lon) = self.project(x, z);
        (Some(lat), Some(lon))
    }

    /// Horizontal unit tangent vector `(dx, dz)` at `s`.
    pub fn forward(&self, s: f64) -> (f64, f64) {
        let (x0, _, z0) = self.position(s - 2.5);
        let (x1, _, z1) = self.position(s + 2.5);
        let dx = x1 - x0;
        let dz = z1 - z0;
        let norm = dx.hypot(dz);
        if norm != 0.0 {
            (dx / norm, dz / norm)
        } else {
            (0.0, 0.0)
        }
    }

    /// Returns right-hand lane WGS84 `(lat, lon)` shifted by `LANE_OFFSET_METERS` for paired loops.
    pub fn lane_coordinates(&self, s: f64) -> (Option<f64>, Option<f64>) {
        if !self.geo.has_real_geo_path || !(0.0..=self.total).contains(&s) {
            return (None, None);
        }
        let (x, _, z) = self.position(s);
        let (dx, dz) = self.forward(s);
        let (lat, lon) = self.project(x - dz * LANE_OFFSET_METERS, z + dx * LANE_OFFSET_METERS);
        (Some(lat), Some(lon))
    }
}

/// Time-weighted telemetry accumulator for segment efforts, sectors, and live laps (`segment.py:209-229`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Effort {
    pub time: f64,
    pub integrals: [f64; 3],
    pub valid_time: [f64; 3],
    pub max_power: Option<f64>,
}

impl Effort {
    pub fn new() -> Self {
        Self::default()
    }

    /// Accumulates `(power, cadence, heart_rate)` over `duration` seconds.
    pub fn add(&mut self, duration: f64, samples: (Option<f64>, Option<f64>, Option<f64>)) {
        if duration <= 0.0 {
            return;
        }
        self.time += duration;
        let vals = [samples.0, samples.1, samples.2];
        for (i, val) in vals.into_iter().enumerate() {
            if let Some(v) = val {
                self.integrals[i] += v * duration;
                self.valid_time[i] += duration;
            }
        }
        if let Some(power) = samples.0 {
            self.max_power = Some(match self.max_power {
                Some(prev) => prev.max(power),
                None => power,
            });
        }
    }

    /// Returns the time-weighted average for channel `0` (power), `1` (cadence), or `2` (heart rate).
    pub fn average(&self, index: usize) -> Option<f64> {
        let vt = self.valid_time.get(index).copied().unwrap_or(0.0);
        if vt != 0.0 {
            Some(self.integrals[index] / vt)
        } else {
            None
        }
    }
}

/// Completed sector timing record stored inside `SegmentSession`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompletedSectorTiming {
    pub timer_seconds: f64,
    pub elapsed_seconds: f64,
    pub avg_power_watts: Option<f64>,
    pub avg_heart_rate_bpm: Option<f64>,
    #[serde(default)]
    pub avg_cadence_rpm: Option<f64>,
    pub avg_speed_kmh: f64,
    pub vam_m_per_h: f64,
}

/// Snake-case completed effort stored in `SegmentSessionSnapshot` (`segment.py:440-446`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSessionCompletedEffort {
    pub effort_index: u32,
    pub segment_id: String,
    pub segment_name: String,
    pub locked_finish: SegmentLockedFinish,
    pub sectors: Vec<SegmentSectorSnapshot>,
}

impl SegmentSessionCompletedEffort {
    /// Converts to the camelCase `ActivityResult.segmentSummary.completedEfforts` record.
    pub fn to_result_effort(&self) -> SegmentCompletedEffort {
        SegmentCompletedEffort {
            effort_index: self.effort_index,
            segment_id: self.segment_id.clone(),
            segment_name: self.segment_name.clone(),
            locked_finish: self.locked_finish.clone(),
            sectors: self.sectors.clone(),
        }
    }
}

/// Full runtime snapshot projection for `RuntimeSnapshot.segment_session` (`segment.py:453-483`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSessionSnapshot {
    pub segment_id: String,
    pub segment_name: String,
    pub phase: SegmentPhase,
    pub warmup_enabled: bool,
    pub trainer_difficulty_percent: i32,
    pub min_trainer_difficulty_percent: i32,
    pub route_s_meters: f64,
    pub segment_start_meters: f64,
    pub segment_end_meters: f64,
    pub total_track_meters: f64,
    pub distance_to_start_meters: Option<f64>,
    pub segment_distance_covered_meters: f64,
    pub segment_distance_remaining_meters: f64,
    pub segment_timer_seconds: f64,
    pub segment_elapsed_seconds: f64,
    pub segment_avg_power_watts: Option<f64>,
    pub segment_avg_heart_rate_bpm: Option<f64>,
    pub vam_rolling_10s_m_per_h: f64,
    pub clean_effort: bool,
    pub current_sector_index: Option<u32>,
    pub sectors: Vec<SegmentSectorSnapshot>,
    pub loop_enabled: bool,
    pub next_segment_id: Option<String>,
    pub next_segment_name: Option<String>,
    pub turnaround_meters: Option<f64>,
    pub distance_to_turnaround_meters: Option<f64>,
    pub turnaround_progress: Option<f64>,
    pub turnaround_count: u32,
    pub active_effort_number: u32,
    pub completed_efforts: Vec<SegmentSessionCompletedEffort>,
    pub locked_finish: Option<SegmentLockedFinish>,
}

impl SegmentSessionSnapshot {
    /// Converts this live snapshot into the frozen `ActivityResult.segmentSummary` contract
    /// matching `result.py:253-267`.
    pub fn to_segment_summary(
        &self,
        initial_segment_id: impl Into<String>,
        initial_segment_name: impl Into<String>,
    ) -> SegmentSummary {
        let completed_efforts: Vec<SegmentCompletedEffort> = self
            .completed_efforts
            .iter()
            .map(SegmentSessionCompletedEffort::to_result_effort)
            .collect();
        let sectors = self
            .completed_efforts
            .last()
            .map(|e| e.sectors.clone())
            .unwrap_or_else(|| self.sectors.clone());
        SegmentSummary {
            segment_id: initial_segment_id.into(),
            segment_name: initial_segment_name.into(),
            phase_reached: self.phase,
            completed: !self.completed_efforts.is_empty() || self.locked_finish.is_some(),
            locked_finish: self.locked_finish.clone(),
            sectors,
            turnaround_count: self.turnaround_count,
            completed_efforts,
            trainer_difficulty_percent: self.trainer_difficulty_percent,
            warmup_enabled: self.warmup_enabled,
        }
    }
}

/// Segment session state machine covering `warmup -> lead_in -> in_segment -> descent -> turnaround -> cooldown`,
/// substep gate interpolation, rolling 10s VAM, sector timing, taint latching, and paired loop U-turns
/// (`segment.py:232-500`).
#[derive(Debug, Clone)]
pub struct SegmentSession {
    pub route: SegmentRoute,
    pub initial_route: SegmentRoute,
    pub reverse_route: Option<SegmentRoute>,
    pub completed_efforts: Vec<SegmentSessionCompletedEffort>,
    pub completed_sectors_last: Vec<SegmentSectorSnapshot>,
    pub turnaround_count: u32,
    pub turnaround_elapsed: f64,
    pub turnaround_entry_speed_mps: f64,
    turnaround_from_route: Option<SegmentRoute>,
    pub phase: SegmentPhase,
    pub warmup_enabled: bool,
    pub anchor: f64,
    pub difficulty: i32,
    pub min_difficulty: i32,
    pub clean: bool,
    pub segment_started_monotonic: Option<f64>,
    pub locked_finish: Option<SegmentLockedFinish>,
    pub effort: Effort,
    pub split: Effort,
    pub current_sector: Option<usize>,
    pub sectors: Vec<CompletedSectorTiming>,
    pub active_time: f64,
    altitudes: VecDeque<(f64, f64)>,
    pub vam: f64,
}

impl SegmentSession {
    pub fn new(
        route: SegmentRoute,
        difficulty: i32,
        warmup: bool,
        reverse_route: Option<SegmentRoute>,
    ) -> Result<Self, CycleKitCoreError> {
        if let Some(ref rev) = reverse_route {
            let valid_pair = match (&route.world_binding, &rev.world_binding) {
                (Some(a), Some(b)) => {
                    a.world_id == b.world_id
                        && a.direction == -b.direction
                        && route.total == rev.total
                        && i128::from(b.lead_in_world_meters)
                            == i128::from(a.lead_in_world_meters)
                                + i128::from(a.direction) * (route.total as i128)
                        && route.total - TURNAROUND_MARGIN_METERS >= route.end.max(rev.end) + 100.0
                }
                _ => false,
            };
            require(valid_pair, "reverse route pairing")?;
        }

        let phase = if warmup {
            SegmentPhase::Warmup
        } else {
            SegmentPhase::LeadIn
        };
        let anchor: f64 = if warmup { 100_000.0 } else { 0.0 };
        let initial_s = if phase == SegmentPhase::Warmup {
            (-anchor).min(-0.001)
        } else {
            0.0
        };
        let initial_alt = route.sample(initial_s).0;
        let mut altitudes = VecDeque::new();
        altitudes.push_back((0.0, initial_alt));

        Ok(Self {
            initial_route: route.clone(),
            route,
            reverse_route,
            completed_efforts: Vec::new(),
            completed_sectors_last: Vec::new(),
            turnaround_count: 0,
            turnaround_elapsed: 0.0,
            turnaround_entry_speed_mps: 0.0,
            turnaround_from_route: None,
            phase,
            warmup_enabled: warmup,
            anchor,
            difficulty,
            min_difficulty: difficulty,
            clean: false,
            segment_started_monotonic: None,
            locked_finish: None,
            effort: Effort::new(),
            split: Effort::new(),
            current_sector: None,
            sectors: Vec::new(),
            active_time: 0.0,
            altitudes,
            vam: 0.0,
        })
    }

    /// Maps cumulative virtual distance into route-relative `s` (meters).
    pub fn s(&self, distance: f64) -> f64 {
        if self.phase == SegmentPhase::Turnaround {
            return self.route.total - TURNAROUND_MARGIN_METERS;
        }
        let s = distance - self.anchor;
        if self.phase == SegmentPhase::Warmup {
            s.min(-0.001)
        } else {
            s
        }
    }

    pub fn turnaround_progress(&self) -> f64 {
        (self.turnaround_elapsed / TURNAROUND_DURATION_SECONDS).min(1.0)
    }

    pub fn descent_limit(&self) -> Option<f64> {
        if self.phase == SegmentPhase::Descent {
            Some(self.anchor + self.route.total - TURNAROUND_MARGIN_METERS)
        } else {
            None
        }
    }

    /// Samples `(altitude_meters, grade_ratio)` at cumulative `distance`, interpolating altitude
    /// smoothly across U-turn turnarounds with flat `0.0` grade.
    pub fn sample_at(&self, distance: f64) -> (f64, f64) {
        let (altitude, grade) = self.route.sample(self.s(distance));
        if self.phase != SegmentPhase::Turnaround {
            return (altitude, grade);
        }
        if let Some(ref rev) = self.reverse_route {
            let end_altitude = rev.sample(TURNAROUND_MARGIN_METERS).0;
            (
                altitude + (end_altitude - altitude) * self.turnaround_progress(),
                0.0,
            )
        } else {
            (altitude, 0.0)
        }
    }

    pub fn grade_percent_at(&self, distance: f64) -> f64 {
        self.sample_at(distance).1 * 100.0
    }

    /// Computes WGS84 `(lat, lon)` at cumulative `distance`, applying lane offset and smooth
    /// cosine/sine U-turn bulge when paired with a reverse route.
    pub fn coordinates_at(&self, distance: f64) -> (Option<f64>, Option<f64>) {
        let s = self.s(distance);
        let Some(ref rev) = self.reverse_route else {
            return self.route.coordinates(s);
        };
        if self.phase != SegmentPhase::Turnaround {
            return self.route.lane_coordinates(s);
        }
        let Some(ref origin) = self.turnaround_from_route else {
            return self.route.lane_coordinates(s);
        };
        let start = origin.lane_coordinates(s);
        let end = rev.lane_coordinates(TURNAROUND_MARGIN_METERS);
        let (Some(start_lat), Some(start_lon), Some(end_lat), Some(end_lon)) =
            (start.0, start.1, end.0, end.1)
        else {
            return start;
        };
        let theta = std::f64::consts::PI * self.turnaround_progress();
        let mix = (1.0 - theta.cos()) / 2.0;
        let (dx, dz) = origin.forward(s);
        let bulge = TURNAROUND_BULGE_METERS * theta.sin();
        let base = origin.project(0.0, 0.0);
        let forward = origin.project(dx * bulge, dz * bulge);
        let lon_delta = (end_lon - start_lon + 180.0).rem_euclid(360.0) - 180.0;
        let lon_bulge = (forward.1 - base.1 + 180.0).rem_euclid(360.0) - 180.0;
        let lat = start_lat + (end_lat - start_lat) * mix + forward.0 - base.0;
        let lon = (start_lon + lon_delta * mix + lon_bulge + 180.0).rem_euclid(360.0) - 180.0;
        (Some(lat), Some(lon))
    }

    /// Transitions from `descent` into `turnaround` and resets aerodynamic tuck state.
    pub fn begin_turnaround(&mut self, engine: &mut VirtualKinematicsEngine) {
        self.phase = SegmentPhase::Turnaround;
        self.turnaround_entry_speed_mps = engine.speed_mps;
        self.turnaround_elapsed = 0.0;
        self.turnaround_from_route = Some(self.route.clone());
        engine.reset_aero();
    }

    /// Advances one 20Hz turnaround tick; returns `true` on the tick that completes the U-turn
    /// and swaps into the reverse route's `lead_in`.
    pub fn advance_turnaround(
        &mut self,
        engine: &mut VirtualKinematicsEngine,
        power: f64,
        power_current: bool,
        cadence: Option<f64>,
    ) -> bool {
        self.turnaround_elapsed += kinematics::DT;
        let p = self.turnaround_progress();
        let entry = self.turnaround_entry_speed_mps;
        let cap = TURNAROUND_EXIT_SPEED_MPS;
        let target = if entry > cap {
            Some(entry + (cap - entry) * p * p * (3.0 - 2.0 * p))
        } else {
            None
        };
        let exiting = self.turnaround_elapsed >= TURNAROUND_DURATION_SECONDS - 1e-9;
        engine.step_turnaround_with(power, power_current, cadence, target, cap, exiting, |d| {
            self.sample_at(d)
        });
        self.active_time += kinematics::DT;
        if !exiting {
            return false;
        }
        if let Some(rev) = self.reverse_route.take() {
            let old = std::mem::replace(&mut self.route, rev);
            self.reverse_route = Some(old);
        }
        engine.route_id = self.route.route_id.clone();
        self.anchor = engine.distance_meters - TURNAROUND_MARGIN_METERS;
        self.phase = SegmentPhase::LeadIn;
        self.turnaround_count += 1;
        self.turnaround_from_route = None;
        self.effort = Effort::new();
        self.split = Effort::new();
        self.sectors.clear();
        self.current_sector = None;
        self.clean = false;
        self.segment_started_monotonic = None;
        self.min_difficulty = self.difficulty;
        self.altitudes.clear();
        self.altitudes.push_back((
            self.active_time,
            self.route.sample(TURNAROUND_MARGIN_METERS).0,
        ));
        self.vam = 0.0;
        true
    }

    /// Leaves `warmup` and anchors `lead_in` (`s = 0`) at `distance`.
    pub fn enter(&mut self, distance: f64) {
        self.anchor = distance;
        self.phase = SegmentPhase::LeadIn;
        self.altitudes.clear();
        self.altitudes
            .push_back((self.active_time, self.route.sample(0.0).0));
        self.vam = 0.0;
    }

    /// Latches `clean = false` when called during `in_segment`.
    pub fn taint(&mut self) {
        if self.phase == SegmentPhase::InSegment {
            self.clean = false;
        }
    }

    /// Updates trainer difficulty and tracks minimum difficulty encountered during `in_segment`.
    pub fn change_difficulty(&mut self, value: i32) {
        self.difficulty = value;
        if self.phase == SegmentPhase::InSegment {
            self.min_difficulty = self.min_difficulty.min(value);
        }
    }

    /// Advances segment timing, rolling 10s VAM, substep gate crossings, sector splits, and taint checks
    /// over `[prev, curr]` for `duration` seconds (`DT` by default).
    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        prev: f64,
        curr: f64,
        t_prev: f64,
        samples: (Option<f64>, Option<f64>, Option<f64>),
        mode: ControlMode,
        connected: bool,
        duration: f64,
    ) -> Vec<LapBoundary> {
        let a = self.s(prev);
        let b = self.s(curr);
        self.active_time += duration;
        let curr_alt = self.sample_at(curr).0;
        self.altitudes.push_back((self.active_time, curr_alt));
        let cutoff = self.active_time - 10.0;
        while self.altitudes.len() > 1 && self.altitudes[1].0 <= cutoff {
            self.altitudes.pop_front();
        }
        let (mut t0, mut h0) = self.altitudes[0];
        if t0 < cutoff && self.altitudes.len() > 1 {
            let (t1, h1) = self.altitudes[1];
            h0 += (h1 - h0) * (cutoff - t0) / (t1 - t0);
            t0 = cutoff;
        }
        let window = self.active_time - t0;
        let latest_alt = self.altitudes.back().map_or(h0, |&(_, h)| h);
        self.vam = if window >= 2.0 - 1e-9 {
            ((latest_alt - h0) * 3600.0 / window).max(0.0)
        } else {
            0.0
        };

        let mut boundaries = Vec::new();
        let mut elapsed = 0.0;
        let eligible = mode == ControlMode::Sim && connected && samples.0.is_some();
        let crossing = |s: f64| -> f64 { duration * (s - a) / (b - a) };

        if self.phase == SegmentPhase::LeadIn && a < self.route.start && self.route.start <= b {
            elapsed = crossing(self.route.start);
            let crossed_at = t_prev + elapsed;
            self.segment_started_monotonic = Some(crossed_at);
            boundaries.push(LapBoundary {
                crossed_at,
                distance_m: self.anchor + self.route.start,
                altitude_m: self.route.sample(self.route.start).0,
                avg_power_watts: None,
                max_power_watts: None,
            });
            self.phase = SegmentPhase::InSegment;
            self.clean = eligible;
            self.current_sector = Some(0);
            self.min_difficulty = self.difficulty;
        }
        if self.phase != SegmentPhase::InSegment {
            return boundaries;
        }
        self.clean &= eligible;

        while let Some(sector_idx) = self.current_sector {
            let sector = &self.route.sectors[sector_idx];
            let gate = sector.end_meters;
            let split_end = if a < gate && gate <= b {
                crossing(gate)
            } else {
                duration
            };
            let slice = split_end - elapsed;
            self.effort.add(slice, samples);
            self.split.add(slice, samples);
            if b < gate {
                break;
            }
            let timer = self.split.time;
            self.sectors.push(CompletedSectorTiming {
                timer_seconds: timer,
                elapsed_seconds: timer,
                avg_power_watts: self.split.average(0),
                avg_heart_rate_bpm: self.split.average(2),
                avg_cadence_rpm: self.split.average(1),
                avg_speed_kmh: sector.distance_meters * 3.6 / timer,
                vam_m_per_h: sector.elevation_gain_meters * 3600.0 / timer,
            });
            if gate == self.route.end {
                let total_timer = self.effort.time;
                let finished = SegmentLockedFinish {
                    timer_seconds: total_timer,
                    elapsed_seconds: total_timer,
                    avg_power_watts: self.effort.average(0),
                    max_power_watts: self.effort.max_power,
                    avg_speed_kmh: self.route.distance * 3.6 / total_timer,
                    avg_cadence_rpm: self.effort.average(1),
                    avg_heart_rate_bpm: self.effort.average(2),
                    vam_m_per_h: f64::from(self.route.ascent) * 3600.0 / total_timer,
                    total_ascent_meters: f64::from(self.route.ascent),
                    clean_effort: self.clean,
                    trainer_difficulty_percent: self.difficulty,
                    min_trainer_difficulty_percent: self.min_difficulty,
                };
                boundaries.push(LapBoundary {
                    crossed_at: t_prev + split_end,
                    distance_m: self.anchor + gate,
                    altitude_m: self.route.sample(gate).0,
                    avg_power_watts: self.effort.average(0),
                    max_power_watts: self.effort.max_power,
                });
                self.locked_finish = Some(finished.clone());
                self.phase = if self.reverse_route.is_some() {
                    SegmentPhase::Descent
                } else {
                    SegmentPhase::Cooldown
                };
                self.current_sector = None;
                let completed_sectors = self.sector_snapshot(0.0);
                self.completed_sectors_last = completed_sectors.clone();
                self.completed_efforts.push(SegmentSessionCompletedEffort {
                    effort_index: (self.completed_efforts.len() + 1) as u32,
                    segment_id: self.route.route_id.clone(),
                    segment_name: self.route.name.clone(),
                    locked_finish: finished,
                    sectors: completed_sectors,
                });
            } else {
                self.current_sector = Some(sector_idx + 1);
                self.split = Effort::new();
                elapsed = split_end;
            }
        }
        boundaries
    }

    /// Convenience 20Hz (`DT`) step wrapper.
    pub fn step_dt(
        &mut self,
        prev: f64,
        curr: f64,
        t_prev: f64,
        samples: (Option<f64>, Option<f64>, Option<f64>),
        mode: ControlMode,
        connected: bool,
    ) -> Vec<LapBoundary> {
        self.step(prev, curr, t_prev, samples, mode, connected, kinematics::DT)
    }

    /// Projects the full `SegmentSessionSnapshot` at cumulative `distance`.
    pub fn snapshot(&self, distance: f64) -> SegmentSessionSnapshot {
        let s = self.s(distance);
        let covered = (s - self.route.start).clamp(0.0, self.route.distance);
        let active_effort_number = self.completed_efforts.len() as u32
            + u32::from(!matches!(
                self.phase,
                SegmentPhase::Descent | SegmentPhase::Cooldown
            ));
        SegmentSessionSnapshot {
            segment_id: self.route.route_id.clone(),
            segment_name: self.route.name.clone(),
            phase: self.phase,
            warmup_enabled: self.warmup_enabled,
            trainer_difficulty_percent: self.difficulty,
            min_trainer_difficulty_percent: self.min_difficulty,
            route_s_meters: s,
            segment_start_meters: self.route.start,
            segment_end_meters: self.route.end,
            total_track_meters: self.route.total,
            distance_to_start_meters: if self.phase == SegmentPhase::LeadIn {
                Some(self.route.start - s)
            } else {
                None
            },
            segment_distance_covered_meters: covered,
            segment_distance_remaining_meters: self.route.distance - covered,
            segment_timer_seconds: self.effort.time,
            segment_elapsed_seconds: self.effort.time,
            segment_avg_power_watts: self.effort.average(0),
            segment_avg_heart_rate_bpm: self.effort.average(2),
            vam_rolling_10s_m_per_h: self.vam,
            clean_effort: self.clean,
            current_sector_index: self.current_sector.map(|i| i as u32),
            sectors: self.sector_snapshot(s),
            loop_enabled: self.reverse_route.is_some(),
            next_segment_id: self.reverse_route.as_ref().map(|r| r.route_id.clone()),
            next_segment_name: self.reverse_route.as_ref().map(|r| r.name.clone()),
            turnaround_meters: self
                .reverse_route
                .as_ref()
                .map(|_| self.route.total - TURNAROUND_MARGIN_METERS),
            distance_to_turnaround_meters: if self.phase == SegmentPhase::Descent {
                Some((self.route.total - TURNAROUND_MARGIN_METERS - s).max(0.0))
            } else {
                None
            },
            turnaround_progress: if self.phase == SegmentPhase::Turnaround {
                Some(self.turnaround_progress())
            } else {
                None
            },
            turnaround_count: self.turnaround_count,
            active_effort_number,
            completed_efforts: self.completed_efforts.clone(),
            locked_finish: self.locked_finish.clone(),
        }
    }

    /// Projects the compact 20Hz `TelemetryDeltaSegmentClock` payload for Stage C delta streaming.
    pub fn delta_clock(&self, distance: f64) -> TelemetryDeltaSegmentClock {
        let s = self.s(distance);
        let covered = (s - self.route.start).clamp(0.0, self.route.distance);
        let active_sector = self.current_sector.map(|idx| {
            let sector = &self.route.sectors[idx];
            let avg_speed_kmh = if self.split.time > 0.0 {
                Some((s - sector.start_meters).max(0.0) * 3.6 / self.split.time)
            } else {
                None
            };
            TelemetryDeltaActiveSector {
                index: idx as u32,
                timer_seconds: self.split.time,
                elapsed_seconds: self.split.time,
                avg_power_watts: self.split.average(0),
                avg_heart_rate_bpm: self.split.average(2),
                avg_speed_kmh,
                vam_m_per_h: self.vam,
            }
        });
        TelemetryDeltaSegmentClock {
            route_s_meters: s,
            distance_to_start_meters: if self.phase == SegmentPhase::LeadIn {
                Some(self.route.start - s)
            } else {
                None
            },
            segment_distance_covered_meters: covered,
            segment_distance_remaining_meters: self.route.distance - covered,
            segment_timer_seconds: self.effort.time,
            segment_elapsed_seconds: self.effort.time,
            segment_avg_power_watts: self.effort.average(0),
            segment_avg_heart_rate_bpm: self.effort.average(2),
            vam_rolling_10s_m_per_h: self.vam,
            distance_to_turnaround_meters: if self.phase == SegmentPhase::Descent {
                Some((self.route.total - TURNAROUND_MARGIN_METERS - s).max(0.0))
            } else {
                None
            },
            turnaround_progress: if self.phase == SegmentPhase::Turnaround {
                Some(self.turnaround_progress())
            } else {
                None
            },
            active_sector,
        }
    }

    fn sector_snapshot(&self, s: f64) -> Vec<SegmentSectorSnapshot> {
        self.route
            .sectors
            .iter()
            .enumerate()
            .map(|(i, sector)| {
                if i < self.sectors.len() {
                    let done = &self.sectors[i];
                    SegmentSectorSnapshot {
                        id: sector.id.clone(),
                        index: i as u32,
                        name: sector.name.clone(),
                        start_meters: sector.start_meters,
                        end_meters: sector.end_meters,
                        distance_meters: sector.distance_meters,
                        avg_grade_percent: sector.avg_grade_percent,
                        status: SegmentSectorStatus::Completed,
                        timer_seconds: Some(done.timer_seconds),
                        elapsed_seconds: Some(done.elapsed_seconds),
                        avg_power_watts: done.avg_power_watts,
                        avg_heart_rate_bpm: done.avg_heart_rate_bpm,
                        avg_cadence_rpm: done.avg_cadence_rpm,
                        avg_speed_kmh: Some(done.avg_speed_kmh),
                        vam_m_per_h: Some(done.vam_m_per_h),
                    }
                } else if Some(i) == self.current_sector {
                    let avg_speed_kmh = if self.split.time > 0.0 {
                        Some((s - sector.start_meters).max(0.0) * 3.6 / self.split.time)
                    } else {
                        None
                    };
                    SegmentSectorSnapshot {
                        id: sector.id.clone(),
                        index: i as u32,
                        name: sector.name.clone(),
                        start_meters: sector.start_meters,
                        end_meters: sector.end_meters,
                        distance_meters: sector.distance_meters,
                        avg_grade_percent: sector.avg_grade_percent,
                        status: SegmentSectorStatus::Active,
                        timer_seconds: Some(self.split.time),
                        elapsed_seconds: Some(self.split.time),
                        avg_power_watts: self.split.average(0),
                        avg_heart_rate_bpm: self.split.average(2),
                        avg_cadence_rpm: self.split.average(1),
                        avg_speed_kmh,
                        vam_m_per_h: Some(self.vam),
                    }
                } else {
                    SegmentSectorSnapshot {
                        id: sector.id.clone(),
                        index: i as u32,
                        name: sector.name.clone(),
                        start_meters: sector.start_meters,
                        end_meters: sector.end_meters,
                        distance_meters: sector.distance_meters,
                        avg_grade_percent: sector.avg_grade_percent,
                        status: SegmentSectorStatus::Upcoming,
                        timer_seconds: None,
                        elapsed_seconds: None,
                        avg_power_watts: None,
                        avg_heart_rate_bpm: None,
                        avg_cadence_rpm: None,
                        avg_speed_kmh: None,
                        vam_m_per_h: None,
                    }
                }
            })
            .collect()
    }
}

/// 1Hz-throttled, 3%/s slew-rate-limited, 0.15%-deadband SIM grade scheduler matching
/// `segment.py:503-526` with exact Python `round(x, 2)` semantics (`domain::py_round_ndigits`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SimGradeController {
    pub last_at: Option<f64>,
    pub last_grade: f64,
    pub last_attempt_at: Option<f64>,
}

impl SimGradeController {
    pub fn new() -> Self {
        Self::default()
    }

    /// Maps raw route grade (%) and trainer difficulty (30..=100%) to clamped trainer target grade
    /// (`[-10.0, 20.0]`, halving negative descent grades).
    pub fn target(raw_pct: f64, difficulty: i32) -> f64 {
        let scale = if raw_pct < 0.0 { 0.5 } else { 1.0 };
        (raw_pct * f64::from(difficulty) / 100.0 * scale).clamp(-10.0, 20.0)
    }

    /// Computes the next SIM grade command (%) or `None` when throttled / inside deadband.
    pub fn plan(&self, now: f64, target: f64, force: bool, settling: bool) -> Option<f64> {
        if !force && self.last_attempt_at.is_some_and(|last| now - last < 1.0) {
            return None;
        }
        let Some(last_at) = self.last_at else {
            return Some(py_round_ndigits(target, 2));
        };
        let elapsed = (now - last_at).max(0.0);
        // Quantize toward the previous command if at the slew limit (3%/s = 300 cents/s).
        let limit_cents = (300.0 * elapsed + 1e-8).floor().clamp(0.0, i64::MAX as f64) as i64;
        let target_cents = (target * 100.0).round_ties_even() as i64;
        let last_cents = (self.last_grade * 100.0).round_ties_even() as i64;
        let delta = (target_cents - last_cents).clamp(-limit_cents, limit_cents);
        let grade = py_round_ndigits(self.last_grade + (delta as f64) / 100.0, 2);
        if force
            || (elapsed >= 1.0
                && (delta.abs() >= 15
                    || (settling && grade == 0.0 && self.last_grade.abs() >= 0.05)))
        {
            Some(grade)
        } else {
            None
        }
    }

    pub fn record_attempt(&mut self, now: f64) {
        self.last_attempt_at = Some(now);
    }

    pub fn record_confirmed(&mut self, now: f64, grade: f64) {
        self.last_at = Some(now);
        self.last_grade = grade;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::ActivityState;
    use std::path::PathBuf;


    fn assert_close(actual: f64, expected: f64, tol: f64, label: &str) {
        let diff = (actual - expected).abs();
        assert!(
            diff <= tol,
            "{label}: actual={actual:.15} expected={expected:.15} diff={diff:.3e} > tol={tol:.1e}"
        );
    }

    fn assert_opt_close(actual: Option<f64>, expected: Option<f64>, tol: f64, label: &str) {
        match (actual, expected) {
            (None, None) => {}
            (Some(a), Some(e)) => assert_close(a, e, tol, label),
            (a, e) => panic!("{label}: actual={a:?} expected={e:?}"),
        }
    }

    fn parse_phase(raw: &str) -> SegmentPhase {
        match raw {
            "warmup" => SegmentPhase::Warmup,
            "lead_in" => SegmentPhase::LeadIn,
            "in_segment" => SegmentPhase::InSegment,
            "descent" => SegmentPhase::Descent,
            "turnaround" => SegmentPhase::Turnaround,
            "cooldown" => SegmentPhase::Cooldown,
            other => panic!("unexpected phase: {other}"),
        }
    }

    #[test]
    fn built_in_provenance_accepts_community_and_branded_cyclestop_identities() {
        assert!(is_valid_built_in_author("CycleStop"));
        assert!(is_valid_built_in_author("CycleStop Studio"));
        assert!(is_valid_built_in_author("CycleStop Pro-2"));
        assert!(!is_valid_built_in_author(""));
        assert!(!is_valid_built_in_author("CycleStop "));
        assert!(!is_valid_built_in_author("CycleStop/Bad"));
        assert!(!is_valid_built_in_author("ThirdParty"));

        assert!(is_valid_built_in_source_id(
            "cyclestop-cyclekit:sample-climb:r1",
            "sample-climb",
            1
        ));
        assert!(is_valid_built_in_source_id(
            "cyclestop-studio:sample-climb:r2",
            "sample-climb",
            2
        ));
        assert!(!is_valid_built_in_source_id(
            "cyclestop-studio:sample-climb:r1",
            "sample-climb",
            2
        ));
        assert!(!is_valid_built_in_source_id(
            "cyclestop-studio:other-climb:r2",
            "sample-climb",
            2
        ));
        assert!(!is_valid_built_in_source_id(
            "other-brand:sample-climb:r1",
            "sample-climb",
            1
        ));
        assert!(!is_valid_built_in_source_id(
            "cyclestop-:sample-climb:r1",
            "sample-climb",
            1
        ));
        assert!(!is_valid_built_in_source_id(
            "cyclestop-BAD:sample-climb:r1",
            "sample-climb",
            1
        ));
    }

    #[test]
    fn segment_route_from_json_value_validates_built_in_provenance_and_jcs_hash() {
        let count = 102usize;
        let zeros = vec![0.0_f64; count];
        let xs: Vec<f64> = (0..count).map(|i| (i * 5) as f64).collect();
        let make_payload = |author: &str, source_id: &str| {
            let mut body = serde_json::json!({
                "schemaVersion": 2,
                "id": "sample-climb",
                "revision": 2,
                "name": "Sample Climb",
                "nameSortKey": "sample-climb",
                "region": "Test Region",
                "description": "Synthetic regression test route",
                "biomeTheme": "alpine",
                "provenance": {
                    "source": "BUILT_IN",
                    "author": author,
                    "sourceId": source_id
                },
                "geoAnchor": {
                    "originLatDeg": 0.0,
                    "originLonDeg": 0.0,
                    "originAltitudeMeters": 100.0,
                    "hasRealGeoPath": false
                },
                "metrics": {
                    "distanceMeters": 5,
                    "totalAscentMeters": 0,
                    "totalDescentMeters": 0,
                    "avgGradePercent": 0.0,
                    "maxGradePercent": 0.0,
                    "climbCategory": "ROLLING",
                    "catalogRank": 1
                },
                "trackBounds": {
                    "segmentStartMeters": 200,
                    "segmentEndMeters": 205,
                    "totalTrackMeters": 505
                },
                "profileGrid": {
                    "stepMeters": 5,
                    "pointCount": count,
                    "xMeters": xs,
                    "yAltitudeMeters": zeros,
                    "zMeters": zeros,
                    "gradePercent": zeros,
                    "curvature": zeros
                },
                "sectors": [{
                    "id": "sec-1",
                    "index": 0,
                    "name": "Main",
                    "startMeters": 200,
                    "endMeters": 205,
                    "distanceMeters": 5,
                    "elevationGainMeters": 0,
                    "avgGradePercent": 0.0,
                    "maxGradePercent": 0.0
                }]
            });
            let digest = canonical_content_hash(&body).expect("canonical_content_hash");
            body.as_object_mut()
                .expect("object")
                .insert("contentHash".to_string(), serde_json::json!(digest));
            body
        };

        let community = make_payload("CycleStop", "cyclestop-cyclekit:sample-climb:r2");
        assert!(SegmentRoute::from_json_value(&community).is_ok());

        let branded = make_payload("CycleStop Studio", "cyclestop-studio:sample-climb:r2");
        assert!(SegmentRoute::from_json_value(&branded).is_ok());

        let bad_author = make_payload("ThirdParty", "cyclestop-studio:sample-climb:r2");
        assert!(SegmentRoute::from_json_value(&bad_author).is_err());

        let bad_source = make_payload("CycleStop Studio", "thirdparty:sample-climb:r2");
        assert!(SegmentRoute::from_json_value(&bad_source).is_err());

        let wrong_rev = make_payload("CycleStop Studio", "cyclestop-studio:sample-climb:r1");
        assert!(SegmentRoute::from_json_value(&wrong_rev).is_err());
    }
}
