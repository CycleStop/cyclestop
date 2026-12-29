//! UTF-8 boundary-safe BLE advertising local-name sanitization.
//!
//! Legacy BLE 4.x advertising packets have a strict 31-byte budget; keeping the
//! local name within `16` UTF-8 bytes leaves ample room for flags and two 16-bit
//! Service UUIDs without triggering OS silent truncation.

use serde::{Deserialize, Serialize};

/// Default maximum UTF-8 byte length for a legacy BLE advertising local name.
pub const MAX_ADV_NAME_BYTES: usize = 16;

/// Result of sanitizing a BLE advertising local name against a UTF-8 byte limit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct AdvertisingNameResult {
    pub name: String,
    pub original_utf8_bytes: u32,
    pub was_truncated: bool,
}

/// Truncates `raw` so its UTF-8 encoding fits within `max_bytes` bytes without
/// ever splitting a multi-byte Unicode scalar value.
pub fn sanitize_advertising_name(raw: &str, max_bytes: usize) -> AdvertisingNameResult {
    let original_bytes = raw.len();
    let original_utf8_bytes = u32::try_from(original_bytes).unwrap_or(u32::MAX);

    if original_bytes <= max_bytes {
        return AdvertisingNameResult {
            name: raw.to_string(),
            original_utf8_bytes,
            was_truncated: false,
        };
    }

    let mut out = String::with_capacity(max_bytes);
    let mut used = 0usize;
    for ch in raw.chars() {
        let ch_len = ch.len_utf8();
        if used + ch_len > max_bytes {
            break;
        }
        out.push(ch);
        used += ch_len;
    }

    AdvertisingNameResult {
        name: out,
        original_utf8_bytes,
        was_truncated: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_names_within_budget() {
        let res = sanitize_advertising_name("CS-RigSim", MAX_ADV_NAME_BYTES);
        assert_eq!(res.name, "CS-RigSim");
        assert_eq!(res.original_utf8_bytes, 9);
        assert!(!res.was_truncated);

        let exact = sanitize_advertising_name("0123456789ABCDEF", MAX_ADV_NAME_BYTES);
        assert_eq!(exact.name, "0123456789ABCDEF");
        assert!(!exact.was_truncated);
    }

    #[test]
    fn truncates_ascii_and_multibyte_utf8_cleanly() {
        let ascii = sanitize_advertising_name("CycleStop-RigSim-VeryLongName", MAX_ADV_NAME_BYTES);
        assert_eq!(ascii.name, "CycleStop-RigSim");
        assert_eq!(ascii.name.len(), 16);
        assert!(ascii.was_truncated);

        // Each CJK char is 3 bytes: 5 chars = 15 bytes <= 16, 6th would be 18 > 16.
        let cjk = sanitize_advertising_name("智能蓝牙功率骑行台模拟器", MAX_ADV_NAME_BYTES);
        assert_eq!(cjk.name, "智能蓝牙功");
        assert_eq!(cjk.name.len(), 15);
        assert!(cjk.was_truncated);

        // 4-byte emoji boundary check.
        let emoji = sanitize_advertising_name("🚴🚴🚴🚴🚴", MAX_ADV_NAME_BYTES);
        assert_eq!(emoji.name, "🚴🚴🚴🚴");
        assert_eq!(emoji.name.len(), 16);
        assert!(emoji.was_truncated);

        let zero = sanitize_advertising_name("abc", 0);
        assert_eq!(zero.name, "");
        assert!(zero.was_truncated);
    }
}
