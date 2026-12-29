use thiserror::Error;

/// Typed error surface shared across desktop N-API and iPadOS UniFFI boundaries.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Error))]
pub enum CycleKitCoreError {
    #[error("invalid runtime config: {message}")]
    InvalidConfig { message: String },

    #[error("invalid input: {message}")]
    InvalidInput { message: String },

    #[error("invalid state transition: {message}")]
    InvalidState { message: String },

    #[error("control blocked ({code}): {message}")]
    ControlBlocked { code: String, message: String },

    #[error("unsupported operation ({code}): {message}")]
    Unsupported { code: String, message: String },

    #[error("fit encoding error: {message}")]
    FitEncoding { message: String },

    #[error("io error: {message}")]
    Io { message: String },
}

impl CycleKitCoreError {
    /// Stable machine-readable error code projected across N-API and UniFFI boundaries.
    pub fn code(&self) -> &str {
        match self {
            Self::InvalidConfig { .. } => "INVALID_CONFIG",
            Self::InvalidInput { .. } => "INVALID_INPUT",
            Self::InvalidState { .. } => "INVALID_STATE",
            Self::ControlBlocked { code, .. } => code.as_str(),
            Self::Unsupported { code, .. } => code.as_str(),
            Self::FitEncoding { .. } => "FIT_ENCODING_ERROR",
            Self::Io { .. } => "IO_ERROR",
        }
    }

    /// Error attribution stage aligned with `WorkerErrorPayload.stage`.
    pub fn stage(&self) -> &'static str {
        match self {
            Self::ControlBlocked { .. } => "device",
            _ => "runtime",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exposes_stable_codes_and_stages() {
        let cfg = CycleKitCoreError::InvalidConfig {
            message: "bad schema".to_string(),
        };
        assert_eq!(cfg.code(), "INVALID_CONFIG");
        assert_eq!(cfg.stage(), "runtime");

        let blocked = CycleKitCoreError::ControlBlocked {
            code: "AMBIGUOUS_OPCODE_QUARANTINED".to_string(),
            message: "previous write timed out".to_string(),
        };
        assert_eq!(blocked.code(), "AMBIGUOUS_OPCODE_QUARANTINED");
        assert_eq!(blocked.stage(), "device");
    }
}
