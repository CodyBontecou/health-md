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
