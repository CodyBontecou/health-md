//! Private file-only actual IdentityStore oracle. Never DirectClient/discovery/credentials.
use std::{fs, path::Path};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use chrono::{Timelike as _, Utc};
use healthmd_client::{ClientError, storage::{IdentityStore, StorageLayout}};
use serde_json::json;
use sha2::{Digest as _, Sha256};

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    assert!(args.len() == 2, "synthetic identity oracle case and slot required");
    assert!(matches!(args[0].as_str(), "stale-prune" | "active-holder" | "interrupted" | "unsafe-entry"));
    let slot: u8 = args[1].parse().expect("synthetic slot");
    assert!(slot < 8, "synthetic slot");
    let root = Path::new(env!("HEALTHMD_IDENTITY_QUOTA_ROOT"));
    assert!(root.is_absolute() && root.ends_with("native-identity-quota-oracle/state"));
    let directory = root.join(&args[0]).join(slot.to_string());
    // The Python owner precreates only this private synthetic root. No implicit HOME lookup.
    let metadata = fs::symlink_metadata(&directory).expect("synthetic root");
    assert!(metadata.is_dir() && !metadata.file_type().is_symlink(), "synthetic root");
    let provided_now = Utc::now();
    let result = IdentityStore::new(StorageLayout { root: directory.clone() }).load_or_create(provided_now);
    let mut output = json!({"phase":"finished","slot":slot,"provided_now_utc":provided_now.to_rfc3339()});
    match result {
        Ok(identity) => {
            output["status"] = json!("success");
            output["returned_identity_utf8"] = json!(String::from_utf8(serde_json::to_vec(&identity).unwrap()).unwrap());
            output["returned_created_at_nanos"] = json!(identity.created_at.nanosecond());
            output["returned_uuid_version"] = json!(identity.installation_id.0.get_version_num());
        }
        Err(error) => {
            output["status"] = json!("failure");
            output["native_error_message"] = json!(error.to_string());
            output["error"] = json!(match error { ClientError::InvalidIdentity => "invalid_identity", ClientError::Storage(_) => "storage_unavailable", _ => "other" });
        }
    }
    if let Ok(bytes) = fs::read(directory.join("identity.json")) {
        output["file_base64"] = json!(STANDARD.encode(&bytes));
        output["file_byte_count"] = json!(bytes.len());
        output["file_sha256"] = json!(format!("{:x}", Sha256::digest(&bytes)));
    }
    println!("{output}");
}
