use std::env;

use cyclekit_core::error::CycleKitCoreError;
use cyclekit_core::fake::FakeAdapterConfig;

/// Reads `CYCLESTOP_FAKE_FAILURES` and `CYCLESTOP_FAKE_DELAYS` from process env
/// (matching Python `__main__.py:29-30`) with optional explicit JSON overrides.
pub fn resolve_fake_adapter_config(
    failures_override: Option<&str>,
    delays_override: Option<&str>,
) -> Result<FakeAdapterConfig, CycleKitCoreError> {
    let env_failures = env::var("CYCLESTOP_FAKE_FAILURES").ok();
    let env_delays = env::var("CYCLESTOP_FAKE_DELAYS").ok();
    FakeAdapterConfig::from_json_maps(
        failures_override.or(env_failures.as_deref()),
        delays_override.or(env_delays.as_deref()),
    )
}
