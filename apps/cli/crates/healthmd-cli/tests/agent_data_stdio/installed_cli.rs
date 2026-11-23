//! End-to-end qualification of the private build through the actual serve-data CLI.

use super::*;
use std::{path::Path, time::UNIX_EPOCH};
#[path = "../fixtures/agent_data_shadow_cli.rs"]
mod shadow_cli;
use shadow_cli::{Cli, sequence};

const STDIO_DEADLINE: Duration = Duration::from_secs(45);
const FIXTURE_GRANT: &str = "a99fd36f1072dd74ca7fbf5e6ff7b81b871b420a1240ea13e621218db81bd85b";
const DIRECTORY_REVISION: &str = "8ce17b8072b6b62e5d2e8e691d32a0e7f005c64769d81041a90d04bf846dfd1d";
const DATABASE_REVISION: &str = "89baa5f3b5c8aee1d2dde34df27a41f59cb7ed7ee90c461a3448196e865165e5";
const OBJECT_REVISION: &str = "9339749aa35d907743a4315b0f4ba8076b4c68199d5a2a148b9b6858dfd092b7";

/// Keep the original fixture bytes and make native directory revisions reproducible.
fn frozen_corpus() -> Corpus {
    let corpus = Corpus::build();
    let modified = UNIX_EPOCH + Duration::from_secs(1_767_322_245);
    let times = std::fs::FileTimes::new().set_modified(modified);
    for entry in std::fs::read_dir(corpus.exports()).unwrap() {
        std::fs::File::options()
            .write(true)
            .open(entry.unwrap().path())
            .unwrap()
            .set_times(times)
            .unwrap();
    }
    corpus
}

async fn frozen_database(corpus: &Corpus, grant: &Path) -> StoreEndpoint {
    let empty = corpus.root.path().join("empty");
    std::fs::create_dir(&empty).unwrap();
    let database = corpus.root.path().join("databases/frozen.sqlite");
    healthmd_cli::mcp::import_data(database.clone(), empty)
        .await
        .unwrap();
    // Pin the randomly allocated identity only while the synthetic database is empty.
    let store_id = "00112233445546778899aabbccddeeff";
    let revision = healthmd_protocol::transfer::sha256_hex(
        format!("healthmd.agent-data.sqlite.revision.v1\n{store_id}").as_bytes(),
    );
    let connection = rusqlite::Connection::open(&database).unwrap();
    for (key, value) in [("store_id", store_id), ("content_revision", &revision)] {
        assert_eq!(
            connection
                .execute("UPDATE store_meta SET value = ?1 WHERE key = ?2", [value, key])
                .unwrap(),
            1
        );
    }
    drop(connection);
    StoreEndpoint::database(database, &corpus.exports(), grant.to_path_buf())
}

async fn qualify() {
    let stock = Path::new(env!("CARGO_BIN_EXE_healthmd"));
    let candidate = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_CLI").map(PathBuf::from);
    let unavailable = std::env::var_os("HEALTHMD_AGENT_DATA_SHADOW_EXPECT_UNAVAILABLE").is_some();
    let corpus = frozen_corpus();
    let grant = corpus.grant_bulk();
    let grant: healthmd_operations::data::AgentDataGrant =
        serde_json::from_slice(&std::fs::read(&grant).unwrap()).unwrap();
    let grant_digest =
        healthmd_protocol::transfer::sha256_hex(&serde_json::to_vec(&grant).unwrap());
    assert_eq!(grant_digest, FIXTURE_GRANT);
    let grant_path = corpus.grant_bulk();
    let directory = StoreEndpoint::directory(
        corpus.exports(),
        grant_path.clone(),
        corpus.root.path().join("indexes/qualify.json"),
    );
    let object = corpus.object_store_endpoint(&grant_path);
    let database = frozen_database(&corpus, &grant_path).await;
    let digest = healthmd_protocol::transfer::sha256_hex(&snapshot_ndjson_bytes());
    for (endpoint, pinned_revision) in
        [
            (&directory, DIRECTORY_REVISION),
            (&database, DATABASE_REVISION),
            (&object, OBJECT_REVISION),
        ]
    {
        let mut incumbent = open(stock, endpoint).await;
        let (revision, expected) = sequence(&mut incumbent, &digest).await;
        assert_eq!(revision, pinned_revision);
        assert_eq!(incumbent.close().await, "");
        let kind = endpoint.expected_source_kind();
        println!("qualification-pin {kind} {revision} {grant_digest}");

        if let Some(candidate) = &candidate {
            let mut shadow = open(candidate, endpoint).await;
            assert!(
                sequence(&mut shadow, &digest).await == (revision, expected),
                "native stdio bytes must match"
            );
            let observed = shadow.close().await;
            let expected = [
                "catalog",
                "artifacts",
                "records",
                "record_read",
                "artifact_read",
                "artifact_read",
                "artifact_read",
            ]
            .map(|operation| format!("healthmd Agent Data shadow: {kind} {operation} match"));
            if unavailable {
                assert_eq!(observed, "healthmd Agent Data shadow: unavailable\n");
                println!("qualification-fallback {kind} unchanged native responses");
            } else {
                assert_eq!(observed.lines().collect::<Vec<_>>(), expected);
                println!("qualification-match {kind} seven exact comparisons and clean EOF");
            }

            let scoped = endpoint.with_grant(&corpus.grant_steps_only());
            let mut refused = open(candidate, &scoped).await;
            assert_eq!(
                refused.tool("artifacts", json!({})).await.0["items"],
                json!([])
            );
            assert_eq!(refused.close().await, "");
            println!("qualification-unadmitted-grant {kind} no comparison");
        }
        endpoint.assert_double_clean("installed command qualification");
    }
    if let Some(candidate) = &candidate {
        std::fs::write(corpus.exports().join("unadmitted.json"), BROKEN_JSON).unwrap();
        let mut refused = open(candidate, &directory).await;
        assert_eq!(
            refused.tool("artifacts", json!({})).await.0["items"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        assert_eq!(refused.close().await, "");
        println!("qualification-unadmitted-index directory no comparison");

        let StoreBacking::Database { database: path } = &database.backing else {
            unreachable!()
        };
        let mut day = bare_daily();
        day["activity"]["steps"] = json!(54321);
        write_json(&corpus.exports().join("bare.json"), &day);
        healthmd_cli::mcp::import_data(path.clone(), corpus.exports())
            .await
            .unwrap();
        let mut incumbent = open(stock, &database).await;
        let expected = sequence(&mut incumbent, &digest).await;
        assert_ne!(expected.0, DATABASE_REVISION);
        assert_eq!(incumbent.close().await, "");
        let mut refused = open(candidate, &database).await;
        assert!(sequence(&mut refused, &digest).await == expected);
        assert_eq!(refused.close().await, "");
        println!("qualification-unadmitted-index database unchanged native responses");
    }
}

#[test]
#[ignore = "standalone synthetic CLI qualification and loopback object-store witness"]
fn actual_serve_data_commands() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(STDIO_DEADLINE, qualify())
                .await
                .unwrap();
        });
}

async fn open(binary: &Path, endpoint: &StoreEndpoint) -> Cli {
    let stderr = endpoint.grant.with_extension(format!(
        "{}.stderr",
        INDEX_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    Cli::open(binary, &endpoint.argv(), &endpoint.environment(), stderr).await
}

#[test]
#[ignore = "requires the separately sealed synthetic stalled preview CLI"]
fn stalled_preview_is_reaped_while_native_stdio_stays_live() {
    let candidate = std::env::var_os("HEALTHMD_AGENT_DATA_STALLED_CLI").unwrap();
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        tokio::time::timeout(STDIO_DEADLINE, async {
            let corpus = frozen_corpus();
            let grant = corpus.grant_bulk();
            let endpoints = [
                StoreEndpoint::directory(
                    corpus.exports(), grant.clone(), corpus.root.path().join("indexes/stalled.json"),
                ),
                frozen_database(&corpus, &grant).await,
            ];
            for endpoint in endpoints {
                let mut stock = open(Path::new(env!("CARGO_BIN_EXE_healthmd")), &endpoint).await;
                let catalog = stock.tool("catalog", json!({})).await.1;
                let artifacts = stock.tool("artifacts", json!({})).await.1;
                assert_eq!(stock.close().await, "");

                let mut shadow = open(Path::new(&candidate), &endpoint).await;
                assert!(shadow.tool("catalog", json!({})).await.1 == catalog);
                assert_eq!(shadow.request("ping", json!({})).await, json!({}));
                let kind = endpoint.expected_source_kind();
                let expected = format!("healthmd Agent Data shadow: {kind} catalog timeout reaped\n");
                while shadow.diagnostics().is_empty() {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                assert_eq!(shadow.diagnostics(), expected);
                assert_eq!(shadow.request("ping", json!({})).await, json!({}));
                assert!(shadow.tool("artifacts", json!({})).await.1 == artifacts);
                assert_eq!(shadow.close().await, expected);
                println!("qualification-timeout {kind} sealed stalled preview reaped before further native replies and EOF");
            }
        }).await.unwrap();
    });
}
