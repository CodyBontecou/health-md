//! Health-free, read-only characterization seam for the TypeScript migration.
//! Production registry validation/projection remains the only oracle implementation.

use std::io::{self, Read, Write};

use healthmd_core::CoreError;
use healthmd_core::registry::{
    MetricRegistryProfile, MetricRegistrySnapshot, metric_registry_snapshot_at_authority,
};
use serde::{Deserialize, Serialize};

const MAX_REQUEST_BYTES: u16 = 1_024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    profile_id: String,
    registry_version: u32,
    registry_sha256: String,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Response {
    Success {
        ok: bool,
        snapshot: MetricRegistrySnapshot,
    },
    Failure {
        ok: bool,
        error: Error,
    },
}

#[derive(Serialize)]
struct Error {
    code: &'static str,
    message: String,
}

impl From<CoreError> for Response {
    fn from(error: CoreError) -> Self {
        Self::Failure {
            ok: false,
            error: Error {
                code: error.code(),
                message: error.to_string(),
            },
        }
    }
}

fn invalid_request() -> Response {
    Response::Failure {
        ok: false,
        error: Error {
            code: "invalid_request",
            message: "registry request is invalid".to_owned(),
        },
    }
}

fn respond(bytes: &[u8]) -> Response {
    if bytes.len() > usize::from(MAX_REQUEST_BYTES) {
        return invalid_request();
    }
    let Ok(request) = serde_json::from_slice::<Request>(bytes) else {
        return invalid_request();
    };
    let profile = match request.profile_id.as_str() {
        "apple_health_data_v7" => MetricRegistryProfile::AppleHealthDataV7,
        "apple_health_data_v8" => MetricRegistryProfile::AppleHealthDataV8,
        "android_frozen_v4" => MetricRegistryProfile::AndroidFrozenV4,
        "android_analytical_v5" => MetricRegistryProfile::AndroidAnalyticalV5,
        "apple_health_data_v11" => MetricRegistryProfile::AppleHealthDataV11,
        "android_sleep_v6" => MetricRegistryProfile::AndroidSleepV6,
        _ => return CoreError::UnsupportedRegistryProfile.into(),
    };
    match metric_registry_snapshot_at_authority(
        profile,
        request.registry_version,
        &request.registry_sha256,
    ) {
        Ok(snapshot) => Response::Success { ok: true, snapshot },
        Err(error) => error.into(),
    }
}

fn main() -> io::Result<()> {
    let mut bytes = Vec::new();
    let response = if io::stdin()
        .take(u64::from(MAX_REQUEST_BYTES) + 1)
        .read_to_end(&mut bytes)
        .is_ok()
    {
        respond(&bytes)
    } else {
        invalid_request()
    };
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &response)?;
    stdout.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(bytes: &[u8]) -> String {
        serde_json::to_string(&respond(bytes)).unwrap()
    }

    #[test]
    fn rejects_malformed_duplicate_unknown_and_oversized_requests_without_echo() {
        let expected = r#"{"ok":false,"error":{"code":"invalid_request","message":"registry request is invalid"}}"#;
        for bytes in [
            b"private rejected value".as_slice(),
            br#"{"profile_id":"x","profile_id":"y","registry_version":1,"registry_sha256":"x"}"#,
            br#"{"profile_id":"x","registry_version":1,"registry_sha256":"x","extra":true}"#,
            br#"{"profile_id":"x","registry_version":-1,"registry_sha256":"x"}"#,
            br#"{"profile_id":"x","registry_version":4294967296,"registry_sha256":"x"}"#,
        ] {
            assert_eq!(encoded(bytes), expected);
        }
        assert_eq!(encoded(&vec![b' '; 1_025]), expected);
    }

    #[test]
    fn unknown_profile_uses_incumbent_error() {
        assert_eq!(
            encoded(br#"{"profile_id":"unknown","registry_version":1,"registry_sha256":"x"}"#),
            r#"{"ok":false,"error":{"code":"unsupported_registry_profile","message":"metric registry profile is unsupported"}}"#
        );
    }
}
