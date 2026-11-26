use super::*;

#[test]
fn installed_preview_members_reject_win32_aliases_and_native_modules() {
    for invalid in [
        "preview/dist/../main.js",
        "preview/dist/CON.js",
        "preview/dist/com1/report.json",
        "preview/dist/name./index.mjs",
        "preview/dist/name /index.mjs",
        "preview/dist/index.mjs:extra",
        "preview/dist/runtime.dll",
        "preview/dist/folder\\index.mjs",
    ] {
        assert!(!preview_member(invalid), "{invalid}");
    }
    assert!(preview_member(ENTRY));
    assert!(preview_member("preview/dist/desktop/internal/query-v3.ts"));
}

#[test]
#[ignore = "requires the exact offline Windows preview manifest"]
fn pinned_windows_archive_manifest_and_refusals() {
    let path = std::env::var_os("HEALTHMD_TEST_WINDOWS_OAUTH_MANIFEST").unwrap();
    let bytes = std::fs::read(path).unwrap();
    let pin = "b29521395983e7c87130d069265aa2bba10f99e4ad9d08d2714a26a10e66d3cd";
    let manifest = parse_manifest(&bytes, pin).unwrap();
    assert_eq!(manifest.files.len(), 562);
    assert!(manifest.files[ENTRY].bytes > 0);
    assert!(parse_manifest(&bytes, &"0".repeat(64)).is_err());

    let original: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let original_entry = original["files"][ENTRY].clone();
    for (path, remove_entry) in [
        (
            "preview/dist/desktop/internal/PRIVATE-OAUTH-HTTP-MAIN.mjs",
            false,
        ),
        ("preview/dist/Desktop/other.mjs", false),
        ("preview/dist/COM2.mjs", false),
        ("preview/dist/runtime.dll", false),
        ("preview/dist/other.mjs", true),
    ] {
        let mut changed = original.clone();
        let files = changed["files"].as_object_mut().unwrap();
        if remove_entry {
            files.remove(ENTRY).unwrap();
        }
        files.insert(path.into(), original_entry.clone());
        let changed = serde_json::to_vec(&changed).unwrap();
        assert!(
            parse_manifest(&changed, &sha256_hex(&changed)).is_err(),
            "{path}"
        );
    }
    let compact = original.to_string();
    let duplicate = compact.replacen(
        "\"files\":{",
        "\"files\":{\"runtime/node.exe\":{\"bytes\":0,\"mode\":493,\"sha256\":\"\"},",
        1,
    );
    assert_ne!(duplicate, compact);
    assert!(parse_manifest(duplicate.as_bytes(), &sha256_hex(duplicate.as_bytes())).is_err());
}

#[test]
#[ignore = "requires the exact offline Windows protected preview manifest"]
fn pinned_protected_manifest_binds_the_fixed_launcher() {
    let path = std::env::var_os("HEALTHMD_TEST_WINDOWS_PROTECTED_MANIFEST").unwrap();
    let bytes = std::fs::read(path).unwrap();
    let pin = "fdbf1d569c40e979369572e80ea7d0a30973195c04688a093371c52b30522262";
    let launcher = "c3db1cb2721eed9b9d6629ceb26425ec8ff934546d0226ccf3b6cce873df795e";
    let manifest = parse_manifest(&bytes, pin).unwrap();
    assert_eq!(manifest.files.len(), 563);
    assert_eq!(
        manifest.windows_oauth_launcher_sha256.as_deref(),
        Some(launcher)
    );
    assert_eq!(manifest.files[OAUTH_LAUNCHER].sha256, launcher);

    let original: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let mut without_pin = original.clone();
    without_pin
        .as_object_mut()
        .unwrap()
        .remove("windows_oauth_launcher_sha256");
    let mut wrong_size = original.clone();
    wrong_size["files"][OAUTH_LAUNCHER]["bytes"] = (16 * MIB + 1).into();
    let mut wrong_mode = original.clone();
    wrong_mode["files"][OAUTH_LAUNCHER]["mode"] = 0o644.into();
    let mut wrong_pin = original;
    wrong_pin["windows_oauth_launcher_sha256"] = "0".repeat(64).into();
    for altered in [without_pin, wrong_mode, wrong_size, wrong_pin] {
        let altered = serde_json::to_vec(&altered).unwrap();
        assert!(parse_manifest(&altered, &sha256_hex(&altered)).is_err());
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
#[ignore = "requires the exact synthetic installed preview on a local NTFS volume"]
fn holds_the_exact_ntfs_slot_until_the_guard_is_dropped() {
    use std::{
        os::windows::fs::OpenOptionsExt as _,
        path::{Path, PathBuf},
    };
    let open_for_delete = |path: &Path| {
        std::fs::OpenOptions::new()
            .access_mode(0x0001_0000) // DELETE access without a mutation
            .share_mode(0x7) // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
            .open(path)
    };
    let root = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_OAUTH_SLOT").unwrap());
    let archive = "5a37e39ea70eab50ebe3c4bf51bedf1ff4629a989c3e69859f380d129213a8c6";
    let pin = "b29521395983e7c87130d069265aa2bba10f99e4ad9d08d2714a26a10e66d3cd";
    assert!(WindowsInstalledOAuthSlot::open(&root, archive, &"0".repeat(64)).is_err());
    let held = WindowsInstalledOAuthSlot::open(&root, archive, pin).unwrap();
    assert!(held.runtime_path().ends_with(Path::new(RUNTIME)));
    let entry = held.entry_path();
    assert!(entry.ends_with(Path::new(ENTRY)));
    assert!(
        std::fs::OpenOptions::new()
            .write(true)
            .open(&entry)
            .is_err()
    );
    assert!(open_for_delete(&entry).is_err());
    drop(held);
    assert!(open_for_delete(&entry).is_ok());
    assert!(std::fs::OpenOptions::new().write(true).open(entry).is_ok());
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the exact protected synthetic slot and native Windows loader"]
async fn held_protected_launcher_runs_the_fixed_node_probe() {
    use std::{path::PathBuf, process::Stdio, time::Duration};

    use tokio::io::AsyncWriteExt as _;

    let root = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_PROTECTED_SLOT").unwrap());
    let archive = "9aedeef0d9811b4a33bfa735855e2ea47d58ec41e8584ef8722a2e255c9668b7";
    let manifest = "fdbf1d569c40e979369572e80ea7d0a30973195c04688a093371c52b30522262";
    let held = WindowsInstalledOAuthSlot::open(&root, archive, manifest).unwrap();
    let helper = held.launcher_path().unwrap();
    let system = winsafe::GetSystemDirectory().unwrap();
    let launch = || {
        let mut command = tokio::process::Command::new(&helper);
        command
            .current_dir(&system)
            .env_clear()
            .env("NODE_OPTIONS", "--deliberately-invalid-healthmd-fixture")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        command
    };

    let denied = tokio::time::timeout(Duration::from_secs(15), launch().arg("unexpected").output())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(denied.status.code(), Some(1));
    assert!(denied.stdout.is_empty());

    let mut child = launch().spawn().unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(b"{\"probe\":1}\n").await.unwrap();
    drop(input);
    let result = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.status.code(), Some(2)); // The fixture closes without serving a request.
    let report: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["version"], 1);
    assert!(!report["loadedLibraries"].as_array().unwrap().is_empty());
    drop(held);
}

#[test]
fn loader_paths_admit_only_the_fixed_image_and_direct_system_dlls() {
    let runtime = loader_path_key(r"C:\Preview Lane\runtime\node.exe").unwrap();
    let system = loader_path_key(r"C:\Windows\System32").unwrap();
    assert_eq!(
        loader_member(
            &loader_path_key(r"\\?\C:\WINDOWS\SYSTEM32\NTDLL.DLL").unwrap(),
            &runtime,
            &system
        ),
        Some(LoaderMember::System),
    );
    assert_eq!(
        loader_member(&runtime, &runtime, &system),
        Some(LoaderMember::Runtime)
    );
    for path in [
        r"C:\Preview Lane\runtime\ntdll.dll",
        r"C:\Windows\System32-old\ntdll.dll",
        r"C:\Windows\System32\nested\ntdll.dll",
        r"C:\Windows\System32\node.exe",
    ] {
        assert_eq!(
            loader_member(&loader_path_key(path).unwrap(), &runtime, &system),
            None
        );
    }
    for alias in [
        r"\\?\UNC\server\share\ntdll.dll",
        r"\\.\C:\Windows\System32\ntdll.dll",
        r"C:\Windows\System32\..\ntdll.dll",
        r"C:\Windows\System32\ntdll.dll::$DATA",
        r"C:\Windows/System32/ntdll.dll",
        r"C:\Windows\System32\ntdll.dll.",
    ] {
        assert!(loader_path_key(alias).is_none(), "{alias}");
    }
}

#[test]
#[ignore = "requires the exact offline Windows export preview manifest"]
fn export_role_binds_its_entry_and_independent_launcher() {
    let bytes =
        std::fs::read(std::env::var_os("HEALTHMD_TEST_WINDOWS_EXPORT_MANIFEST").unwrap()).unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_EXPORT_MANIFEST_SHA256").unwrap();
    let manifest = parse_manifest(&bytes, &pin).unwrap();
    let export_pin = manifest.windows_export_launcher_sha256.as_ref().unwrap();
    assert_eq!(manifest.files[EXPORT_LAUNCHER].sha256, *export_pin);
    assert!(manifest.files[EXPORT_ENTRY].bytes > 0);

    let original: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let mut missing_entry = original.clone();
    missing_entry["files"]
        .as_object_mut()
        .unwrap()
        .remove(EXPORT_ENTRY);
    let mut missing_pin = original.clone();
    missing_pin
        .as_object_mut()
        .unwrap()
        .remove("windows_export_launcher_sha256");
    let mut wrong_mode = original.clone();
    wrong_mode["files"][EXPORT_LAUNCHER]["mode"] = 0o644.into();
    let mut too_large = original.clone();
    too_large["files"][EXPORT_LAUNCHER]["bytes"] = (2 * MIB + 1).into();
    let mut crossed = original;
    let oauth_sha = crossed["windows_oauth_launcher_sha256"].clone();
    crossed["files"][EXPORT_LAUNCHER]["sha256"] = oauth_sha.clone();
    crossed["windows_export_launcher_sha256"] = oauth_sha;
    for mutation in [missing_entry, missing_pin, wrong_mode, too_large, crossed] {
        let raw = serde_json::to_vec(&mutation).unwrap();
        assert!(parse_manifest(&raw, &sha256_hex(&raw)).is_err());
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires the attested raw comparison NTFS slot and native Windows loader"]
async fn verifies_pinned_kotlin_raw_snapshots_through_the_protected_offline_launcher() {
    use std::{path::PathBuf, time::Duration};

    use healthmd_protocol::v2::RawSnapshotFormat;
    use tokio::time::Instant;
    use tokio_util::sync::CancellationToken;

    let root = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_ARCHIVE").unwrap();
    let manifest = std::env::var("HEALTHMD_TEST_WINDOWS_KOTLIN_RAW_MANIFEST").unwrap();
    let runner =
        PrivateExportResultRunner::from_installed_slot(&root, &archive, &manifest).unwrap();
    let cancellation = CancellationToken::new();
    for (format, exact, crossed) in [
        (RawSnapshotFormat::Json, include_bytes!("../../../../../../../../packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1/partial.json").as_slice(), RawSnapshotFormat::Ndjson),
        (RawSnapshotFormat::Ndjson, include_bytes!("../../../../../../../../packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1/partial.ndjson").as_slice(), RawSnapshotFormat::Json),
    ] {
        assert!(matches!(runner.compare_kotlin_raw_snapshot(
            crossed, exact, Instant::now(), Duration::ZERO, &cancellation,
        ).await, Err(ClientError::UnexpectedMessage)));
        runner.compare_kotlin_raw_snapshot(format, exact, Instant::now() + Duration::from_secs(30),
                                          Duration::from_secs(10), &cancellation).await.unwrap();
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn windows_raw_copy_requires_exact_order_lengths_and_digests() {
    use super::super::VerificationBudget;
    use crate::{direct::android_runner::kotlin_direct_raw, v2_receiver::RawSnapshotSegment};
    use healthmd_protocol::v2::RawSnapshotFormat;
    use std::fs;

    let raw = include_bytes!(
        "../../../../../../../../packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1/partial.json"
    );
    let root = tempfile::TempDir::new().unwrap();
    let directory = root.path().canonicalize().unwrap();
    let (first, second) = raw.split_at(raw.len() / 2);
    let mut segments: Vec<_> = [first, second]
        .into_iter()
        .enumerate()
        .map(|(index, bytes)| {
            let path = directory.join(format!("partition-{index:08}.bin"));
            fs::write(&path, bytes).unwrap();
            RawSnapshotSegment {
                path,
                offset: (index * first.len()) as u64,
                byte_count: bytes.len() as u64,
                sha256: sha256_hex(bytes),
            }
        })
        .collect();
    let pin = kotlin_direct_raw::pin(RawSnapshotFormat::Json);
    let copy = |segments: &[RawSnapshotSegment]| {
        ntfs::copy_pinned_partitions(&directory, segments, &pin, &VerificationBudget::unlimited())
    };
    assert_eq!(copy(&segments).unwrap(), raw.as_slice());
    segments.swap(0, 1);
    assert!(copy(&segments).is_err());
    segments.swap(0, 1);
    fs::write(&segments[1].path, vec![0; second.len()]).unwrap();
    assert!(copy(&segments).is_err());
    fs::write(&segments[1].path, &second[..second.len() - 1]).unwrap();
    assert!(copy(&segments).is_err());
    assert_eq!(fs::read(&segments[0].path).unwrap(), first);
}
