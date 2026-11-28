use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};

use async_trait::async_trait;
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
};
use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, BufWriter, duplex},
    process::Command,
    sync::mpsc,
    time::timeout,
};

use super::super::{
    StdioLine, StdioSurface, data_backend::sha256_hex, dispatch_stdio, stdio_dispatcher,
};

const APPS_ON: &str = r#"{"id":1,"jsonrpc":"2.0","method":"initialize","params":{"capabilities":{"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}},"clientInfo":{"name":"healthmd-c1-capability-oracle","version":"1"},"protocolVersion":"2025-11-25"}}
"#;

const APPS_OFF: &str = r#"{"id":1,"jsonrpc":"2.0","method":"initialize","params":{"capabilities":{},"clientInfo":{"name":"healthmd-c1-capability-oracle","version":"1"},"protocolVersion":"2025-11-25"}}
"#;

const METADATA_CALLS: &str = r#"{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}
{"id":2,"jsonrpc":"2.0","method":"tools/list"}
{"id":3,"jsonrpc":"2.0","method":"resources/list"}
{"id":4,"jsonrpc":"2.0","method":"tools/call","params":{"name":"healthmd_capabilities","arguments":{}}}
{"id":5,"jsonrpc":"2.0","method":"resources/read","params":{"uri":"ui://healthmd/query-visualization-v1"}}
{"id":6,"jsonrpc":"2.0","method":"tools/call","params":{"name":"healthmd_metrics","arguments":{}}}
{"id":7,"jsonrpc":"2.0","method":"resources/read","params":{"uri":"ui://healthmd/pairing-qr-v1"}}
{"id":2,"jsonrpc":"2.0","method":"ping"}
{"id":8,"jsonrpc":"2.0","method":"ping"}
{"id":9,"jsonrpc":"2.0","method":"tools/call","params":{"name":"healthmd_pairing_start","arguments":{}}}
{"id":10,"jsonrpc":"2.0","method":"tools/call","params":{"name":"healthmd_capabilities","arguments":{"unexpected":true}}}
{"id":11,"jsonrpc":"2.0","method":"resources/read","params":{"uri":"ui://healthmd/unregistered"}}
"#;

const LIFECYCLE_CALLS: &str = include_str!(
    "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-metadata-lifecycle-v1.ndjson"
);

struct StaticDirectMetadata;

#[async_trait]
impl HealthDataBackend for StaticDirectMetadata {
    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            source_kind: "paired_mobile".to_owned(),
            transport: "authenticated_encrypted_mobile_direct".to_owned(),
            supports_queries: true,
            supports_local_file_exports: true,
            requires_foreground_source: true,
            instructions: String::new(),
        }
    }

    async fn readiness(&self, _: &CallContext) -> Result<Value, BackendError> {
        panic!("unexpected readiness in fixed metadata fixture");
    }

    async fn doctor(&self, _: &CallContext) -> Result<Value, BackendError> {
        panic!("unexpected doctor in fixed metadata fixture");
    }

    async fn query_page(
        &self,
        _: &CallContext,
        _: QueryPageRequest,
    ) -> Result<Value, BackendError> {
        panic!("unexpected query in fixed metadata fixture");
    }
}

#[derive(Clone, Copy)]
struct Witness {
    prefix: &'static str,
    calls: &'static str,
    input_sha256: &'static str,
    reply_count: usize,
    reply_bytes: usize,
    reply_sha256: &'static str,
}

const WITNESSES: [Witness; 3] = [
    Witness {
        prefix: APPS_ON,
        calls: METADATA_CALLS,
        input_sha256: "92858bba36f74d39cc70999c4ee9fedf3fffc238bf5adc841fb4684592393812",
        reply_count: 12,
        reply_bytes: 137_959,
        reply_sha256: "e18821313b8100dfb1a268cf978102b7fef83ad182df4920ca9886e2cd18cf70",
    },
    Witness {
        prefix: APPS_OFF,
        calls: METADATA_CALLS,
        input_sha256: "7b0dffc4cb928496b3fbc3311b7465cc55cd1d2297f5a11d28583567018c6a26",
        reply_count: 12,
        reply_bytes: 98_542,
        reply_sha256: "71eb9819290c4c90fb19a9887fbdcdce9b8976e5dcc65bd82b23a4bfa60257be",
    },
    Witness {
        prefix: "",
        calls: LIFECYCLE_CALLS,
        input_sha256: "e7e83ea5ee4aeb8f912c839ebc486cbc7faa59b4a59157448bed9c88ba92d4a1",
        reply_count: 17,
        reply_bytes: 52_076,
        reply_sha256: "00f9db26715f44dd845ea2de2b0b7fca219f62f95dffad7bc7080fac74693e87",
    },
];

impl Witness {
    fn input(self) -> String {
        let input = [self.prefix, self.calls].concat();
        assert_eq!(sha256_hex(input.as_bytes()), self.input_sha256);
        input
    }

    async fn delivered_bytes(self, input: &str) -> Vec<u8> {
        self.delivered_bytes_using(input, Arc::new(StaticDirectMetadata))
            .await
    }

    async fn delivered_bytes_using(
        self,
        input: &str,
        backend: Arc<dyn HealthDataBackend>,
    ) -> Vec<u8> {
        let dispatcher = stdio_dispatcher(backend, StdioSurface::ReadOnly);
        let (sender, lines) = mpsc::channel(2);
        let (producer, consumer) = duplex(64);
        let native = dispatch_stdio(
            dispatcher,
            lines,
            BufWriter::new(producer),
            None,
            None,
            None,
        );
        let client = async {
            let mut responses = BufReader::new(consumer);
            let mut transcript = Vec::with_capacity(self.reply_bytes);
            let mut replies = 0;
            for frame in input.lines() {
                let request: Value = serde_json::from_str(frame).unwrap();
                sender
                    .send(StdioLine {
                        bytes: frame.as_bytes().to_vec(),
                        complete: true,
                    })
                    .await
                    .unwrap();
                if let Some(id) = request.get("id") {
                    let start = transcript.len();
                    assert_ne!(
                        responses.read_until(b'\n', &mut transcript).await.unwrap(),
                        0
                    );
                    assert!(transcript.len() <= self.reply_bytes);
                    let reply: Value = serde_json::from_slice(&transcript[start..]).unwrap();
                    assert_eq!(reply.get("id"), Some(id));
                    replies += 1;
                }
            }
            drop(sender);
            assert_eq!(
                responses.read_until(b'\n', &mut transcript).await.unwrap(),
                0
            );
            assert_eq!(replies, self.reply_count);
            transcript
        };

        let ((), transcript) = timeout(Duration::from_secs(20), async {
            tokio::join!(native, client)
        })
        .await
        .expect("native stdio fixture completed before its deadline");
        assert_eq!(transcript.len(), self.reply_bytes);
        assert_eq!(sha256_hex(&transcript), self.reply_sha256);
        transcript
    }
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
async fn deliver_unpaired_metadata_witness(
    witness: Witness,
    expected_reads: usize,
) -> (String, Vec<u8>) {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use healthmd_client::{
        ClientError, credentials::CredentialStore, direct::DirectClient, storage::StorageLayout,
    };
    use secrecy::SecretString;

    use super::super::{ServeOptions, direct_backend::DirectIphoneBackend};

    struct Unpaired(Arc<AtomicUsize>);

    #[async_trait]
    impl CredentialStore for Unpaired {
        async fn get(&self, _: &str) -> Result<Option<SecretString>, ClientError> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Ok(None)
        }

        async fn set(&self, _: &str, _: SecretString) -> Result<(), ClientError> {
            panic!("metadata doctor must not change credentials");
        }

        async fn delete(&self, _: &str) -> Result<(), ClientError> {
            panic!("metadata doctor must not delete credentials");
        }
    }

    let temp = tempfile::tempdir().unwrap();
    let reads = Arc::new(AtomicUsize::new(0));
    let client = DirectClient::with_credentials(
        StorageLayout {
            root: temp.path().join("state"),
        },
        Unpaired(Arc::clone(&reads)),
    )
    .unwrap();
    let backend = DirectIphoneBackend::with_synthetic_client(
        &ServeOptions {
            device_id: None,
            port: 17_647,
            timeout_seconds: 1,
            wake_timeout_seconds: Some(0),
        },
        client,
    )
    .unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 0);
    let input = witness.input();
    let delivered = witness
        .delivered_bytes_using(&input, Arc::new(backend))
        .await;
    assert_eq!(reads.load(Ordering::Relaxed), expected_reads);
    (input, delivered)
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
async fn deliver_doctor_metadata_witness() -> (String, Vec<u8>, Vec<Value>) {
    let witness = Witness {
        prefix: "",
        calls: include_str!(
            "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-metadata-doctor-v1.ndjson"
        ),
        input_sha256: "42e328777feaeb406e36eebdd9444903f4571b4f5a1ed223102d73c7b5016729",
        reply_count: 12,
        reply_bytes: 92_631,
        reply_sha256: "9a531ae4181f97559e6f3947203ceaacb3cb8bfc5ab59ead4db89bcf2fab2721",
    };
    let (input, delivered) = deliver_unpaired_metadata_witness(witness, 4).await;
    let replies: Vec<Value> = delivered
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(replies[3]["error"]["message"], "Invalid tool arguments");
    assert_eq!(replies[4]["error"]["message"], "Unknown tool");
    assert_eq!(
        replies[6]["error"]["message"],
        "Duplicate request identifier"
    );
    assert_eq!(replies[10]["error"]["message"], "Method not found");
    assert_eq!(replies[5]["result"], replies[11]["result"]);
    let proofs = [5, 11]
        .into_iter()
        .map(|index| {
            let state: Value = serde_json::from_str(
                replies[index]["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(state["status"], "not_paired");
            assert_eq!(state["ready"], false);
            assert_eq!(state["wake"]["enabled"], false);
            assert_eq!(state["wake"]["enrollment"]["mode"], "wait_only");
            serde_json::json!({"source": "unpaired", "wake": "disabled_wait_only"})
        })
        .collect();
    (input, delivered, proofs)
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
#[tokio::test]
async fn local_read_only_metadata_with_doctor_matches_native_witness() {
    deliver_doctor_metadata_witness().await;
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
async fn deliver_unpaired_source_witness() -> (String, Vec<u8>) {
    let witness = Witness {
        prefix: "",
        calls: include_str!(
            "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-metadata-unpaired-source-v1.ndjson"
        ),
        input_sha256: "9669858f8469e07701294b7f6ed1f448e2295a7af2b0ff0f83e00ec7bf7c6f2e",
        reply_count: 9,
        reply_bytes: 3_701,
        reply_sha256: "08d4de7be44f01b1713643f7b91be4e63fad2c3da6eae7b96898179e01d4209b",
    };
    let (input, delivered) = deliver_unpaired_metadata_witness(witness, 6).await;
    let replies: Vec<Value> = delivered
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(replies[2]["error"]["message"], "Invalid tool arguments");
    assert_eq!(
        replies[5]["error"]["message"],
        "Duplicate request identifier"
    );
    assert_eq!(replies[6]["error"]["message"], "Unknown tool");
    assert_eq!(replies[3]["result"], replies[8]["result"]);
    assert_eq!(replies[3]["result"]["isError"], true);
    assert_eq!(replies[4]["result"]["isError"], false);
    let payload = |index: usize| -> Value {
        serde_json::from_str(
            replies[index]["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap()
    };
    assert_eq!(payload(3)["error"], "healthmd_not_paired");
    assert_eq!(
        payload(3)["message"],
        "No mobile source is paired. Pair a supported device first."
    );
    assert_eq!(payload(4)["status"], "not_paired");
    assert!(payload(4)["next_tool"].is_null());
    assert_eq!(payload(4)["wake"]["enabled"], false);
    assert_eq!(payload(4)["wake"]["enrollment"]["mode"], "wait_only");
    (input, delivered)
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
#[tokio::test]
async fn local_read_only_metadata_with_unpaired_source_matches_native_witness() {
    deliver_unpaired_source_witness().await;
}

#[tokio::test]
async fn local_read_only_metadata_stdio_matches_native_witnesses() {
    for witness in WITNESSES {
        witness.delivered_bytes(&witness.input()).await;
    }
}

#[tokio::test]
#[ignore = "requires the exact installed private preview and pinned Node"]
async fn installed_local_read_only_metadata_replay_follows_native_delivery() {
    let node = PathBuf::from(std::env::var_os("HEALTHMD_METADATA_FIXTURE_NODE").unwrap());
    let file = PathBuf::from(std::env::var_os("HEALTHMD_METADATA_FIXTURE_MODULE").unwrap());
    assert!(node.is_absolute() && node.is_file());
    assert!(file.is_absolute() && file.is_file());

    const REPLAY: &str = r#"
import { pathToFileURL } from 'node:url';
const { serveSyntheticLocalReadOnlyMetadataSession } = await import(pathToFileURL(process.argv[1]));
const scope = Object.freeze({ version: 1, route: 'local_read_only_mcp_metadata_session', hasRead: true });
await serveSyntheticLocalReadOnlyMetadataSession(scope, process.stdin, line =>
  new Promise((resolve, reject) => process.stdout.write(line, error => error ? reject(error) : resolve())));
"#;

    for witness in [WITNESSES[0], WITNESSES[1], WITNESSES[2], WITNESSES[0]] {
        let input = witness.input();
        let delivered = witness.delivered_bytes(&input).await;
        // The Rust writer completed every flush and closed its pipe before replay could start.
        let mut replay = Command::new(&node)
            .args(["--input-type=module", "--eval", REPLAY, "--"])
            .arg(&file)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .expect("start pinned Node replay");
        let mut stdin = replay.stdin.take().unwrap();
        stdin.write_all(input.as_bytes()).await.unwrap();
        drop(stdin);
        let mut stdout = replay
            .stdout
            .take()
            .unwrap()
            .take(witness.reply_bytes as u64 + 1);
        let mut stderr = replay.stderr.take().unwrap().take(1);
        let mut candidate = Vec::with_capacity(witness.reply_bytes);
        let mut diagnostic = Vec::new();
        let (status, _, _) = timeout(Duration::from_secs(15), async {
            tokio::try_join!(
                replay.wait(),
                stdout.read_to_end(&mut candidate),
                stderr.read_to_end(&mut diagnostic),
            )
        })
        .await
        .expect("installed replay completed before its deadline")
        .expect("read installed replay output");
        assert!(status.success());
        assert!(diagnostic.is_empty());
        assert_eq!(candidate.len(), delivered.len());
        assert_eq!(sha256_hex(&candidate), sha256_hex(&delivered));
    }
}

#[tokio::test]
#[ignore = "requires a sealed private preview bundle or Windows slot"]
async fn sealed_local_read_only_metadata_replay_follows_native_delivery() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::json;
    use tokio_util::sync::CancellationToken;

    use crate::mcp_export_shadow::{replay, tests::pinned_installation};

    let installed = pinned_installation();
    let cancellation = CancellationToken::new();
    for witness in WITNESSES {
        let input = witness.input();
        let delivered = witness.delivered_bytes(&input).await;
        let observed = replay(
            &installed,
            json!({
                "version": 1,
                "role": "mcp_local_read_only_metadata_replay",
                "transcript": STANDARD.encode(input),
            }),
            &cancellation,
        )
        .await
        .expect("attested metadata replay completed and closed cleanly");
        assert_eq!(
            observed,
            json!({"bytes": delivered.len(), "sha256": sha256_hex(&delivered)})
        );
    }
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
#[tokio::test]
#[ignore = "requires a sealed private preview bundle"]
async fn sealed_local_read_only_doctor_replay_uses_native_proofs() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::json;
    use tokio_util::sync::CancellationToken;

    use crate::mcp_export_shadow::{replay, tests::pinned_installation};

    let installed = pinned_installation();
    let cancellation = CancellationToken::new();
    let (input, delivered, proofs) = deliver_doctor_metadata_witness().await;
    let mut frame = json!({
        "version": 1,
        "role": "mcp_local_read_only_metadata_replay",
        "transcript": STANDARD.encode(input),
        "doctorProofs": proofs,
    });
    let observed = replay(&installed, frame.clone(), &cancellation)
        .await
        .unwrap();
    assert_eq!(
        observed,
        json!({"bytes": delivered.len(), "sha256": sha256_hex(&delivered)})
    );
    frame["doctorProofs"][1]["source"] = json!("paired");
    assert!(
        replay(&installed, frame.clone(), &cancellation)
            .await
            .is_err()
    );
    frame.as_object_mut().unwrap().remove("doctorProofs");
    assert!(replay(&installed, frame, &cancellation).await.is_err());
}

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
#[tokio::test]
#[ignore = "requires a sealed private preview bundle or Windows slot"]
async fn sealed_local_read_only_unpaired_source_replay_uses_native_proofs() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::json;
    use tokio_util::sync::CancellationToken;

    use crate::mcp_export_shadow::{replay, tests::pinned_installation};

    let installed = pinned_installation();
    let cancellation = CancellationToken::new();
    let (input, delivered) = deliver_unpaired_source_witness().await;
    let status = json!({"source": "unpaired", "deviceSelection": "unspecified"});
    let mut frame = json!({
        "version": 1,
        "role": "mcp_local_read_only_metadata_replay",
        "transcript": STANDARD.encode(input),
        "doctorProofs": [{"source": "unpaired", "wake": "disabled_wait_only"}],
        "statusProofs": [status.clone(), status],
    });
    let observed = replay(&installed, frame.clone(), &cancellation)
        .await
        .unwrap();
    assert_eq!(
        observed,
        json!({"bytes": delivered.len(), "sha256": sha256_hex(&delivered)})
    );
    frame["statusProofs"][0]["deviceSelection"] = json!("explicit");
    assert!(
        replay(&installed, frame.clone(), &cancellation)
            .await
            .is_err()
    );
    frame.as_object_mut().unwrap().remove("statusProofs");
    assert!(replay(&installed, frame, &cancellation).await.is_err());
}
