use std::{path::Path, process::Command};

pub(super) const DATABASE_REVISION: &str =
    "89baa5f3b5c8aee1d2dde34df27a41f59cb7ed7ee90c461a3448196e865165e5";

pub(super) fn import_database(database: &Path, exports: &Path) {
    let output = Command::new(env!("CARGO_BIN_EXE_healthmd"))
        .args(["data", "import", "--database"])
        .arg(database)
        .arg("--directory")
        .arg(exports)
        .output()
        .unwrap();
    assert!(output.status.success(), "synthetic import failed");
}

pub(super) fn freeze_empty_database(database: &Path, empty: &Path) {
    std::fs::create_dir(empty).unwrap();
    import_database(database, empty);
    // Pin the randomly allocated identity only while the synthetic database is empty.
    let store_id = "00112233445546778899aabbccddeeff";
    let revision = healthmd_protocol::transfer::sha256_hex(
        format!("healthmd.agent-data.sqlite.revision.v1\n{store_id}").as_bytes(),
    );
    let connection = rusqlite::Connection::open(database).unwrap();
    for (key, value) in [("store_id", store_id), ("content_revision", &revision)] {
        assert_eq!(
            connection
                .execute(
                    "UPDATE store_meta SET value = ?1 WHERE key = ?2",
                    [value, key]
                )
                .unwrap(),
            1
        );
    }
}
