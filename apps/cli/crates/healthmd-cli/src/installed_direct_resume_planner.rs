//! Qualification-only admission of the installed Direct resume planner.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path};

use healthmd_client::{
    direct::PrivateAndroidRunner,
    job::{JobRecord, JobState},
    storage::StorageLayout,
    v2_job::V2JobRecord,
};
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex, v2::ExportProduct};
use serde::Serialize;
use uuid::Uuid;

include!(env!("HEALTHMD_INSTALLED_DIRECT_RESUME_PLANNER_CONFIG"));

pub(super) fn for_v1(record: &JobRecord) -> Option<PrivateAndroidRunner> {
    admit(1, record.request.job_id.0, record)
}

pub(super) fn for_v2(record: &V2JobRecord) -> Option<PrivateAndroidRunner> {
    admit(2, record.request.job_id, record)
}

#[allow(unexpected_cfgs)]
pub(super) fn transfer_completion(record: &V2JobRecord) -> Option<fn()> {
    if record.state != JobState::Paused {
        return None;
    }
    match record.request.product {
        ExportProduct::GeneratedFilesV1 { .. }
            if cfg!(healthmd_installed_direct_resume_live_android) =>
        {
            Some(|| eprintln!("healthmd Direct v2 generated-file TypeScript receiver completed"))
        }
        ExportProduct::AndroidProviderNativeSnapshotV1 { .. }
            if cfg!(healthmd_installed_direct_resume_live_android_raw) =>
        {
            Some(|| eprintln!("healthmd Direct v2 Android raw TypeScript receiver completed"))
        }
        _ => None,
    }
}

fn admit(version: u8, job_id: Uuid, record: &impl Serialize) -> Option<PrivateAndroidRunner> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let argv = args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()?;
    let job_id = job_id.to_string();
    let (_, _, _, pinned_record) = ADMITTED_RESUMES.iter().find(|(protocol, job, words, _)| {
        *protocol == version && *job == job_id && *words == argv.as_slice()
    })?;
    if !qualification_store() || sha256_hex(&canonical_json(record).ok()?) != *pinned_record {
        return None;
    }
    let runner =
        PrivateAndroidRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
            .ok()?;
    // The paired result verifier reports outside the command's JSONL receipt stream.
    #[allow(unexpected_cfgs)]
    #[cfg(not(healthmd_installed_direct_resume_result_shadow))]
    eprintln!("healthmd Direct v{version} resume planner admitted");
    Some(runner)
}

fn qualification_store() -> bool {
    let expected = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == expected)
        || !expected.canonicalize().is_ok_and(|path| path == expected)
        || !expected
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return false;
    }
    let identity = expected.join("identity.json");
    identity
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096)
        && fs::read(identity).is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256)
}
