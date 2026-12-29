//! Pure-Rust BLE cycling protocol codecs (`WP-M1-02`).
//!
//! Zero OS, zero async-runtime, UniFFI-safe binary codecs for:
//! - [`ftms`]: Bluetooth SIG Fitness Machine Service (`0x1826`) — zero-`pycycling` encoder/decoder
//! - [`fec`]: ANT+ FE-C over BLE (`6e40fec1-...`) — all 9 page frames + framing/reassembly
//! - [`hr`]: Bluetooth SIG Heart Rate Service (`0x180D` / `0x2A37`)
//!
//! (Includes `cps.rs` and `csc.rs`; proprietary voice BLE is excluded.)

pub mod cps;
pub mod csc;
pub mod fec;
pub mod ftms;
pub mod hr;
