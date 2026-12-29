use crate::transport::{BleError, BoxFuture};

/// Reserved ANT+ USB transport trait per ADR (`v0.6.0-python-freeze`).
///
/// M0–M3 intentionally ship `NoopAntPlusTransport` only; USB dongle drivers
/// (`nusb`/`rusb`) are deferred to post-v1.0 without breaking `cyclekit-ble` APIs.
pub trait AntPlusTransport: Send + Sync {
    fn is_supported(&self) -> bool;
    fn start_scan(&self, timeout_ms: u64) -> BoxFuture<'_, Result<(), BleError>>;
    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoopAntPlusTransport;

impl AntPlusTransport for NoopAntPlusTransport {
    fn is_supported(&self) -> bool {
        false
    }

    fn start_scan(&self, _timeout_ms: u64) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async {
            Err(BleError::Unsupported {
                message: "ANT+ USB transport is reserved for post-v1.0".to_string(),
            })
        })
    }

    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async { Ok(()) })
    }
}
