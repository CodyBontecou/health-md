#[cfg(unix)]
use std::os::fd::OwnedFd as OwnedPipeHandle;
#[cfg(windows)]
use std::os::windows::io::OwnedHandle as OwnedPipeHandle;
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};

use async_trait::async_trait;
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
};
use serde_json::Value;
use tokio::{
    io::{
        AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, BufWriter,
    },
    process::Command,
    sync::mpsc,
    time::timeout,
};

use super::super::{
    StdioSurface, data_backend::sha256_hex, dispatch_stdio, read_stdio, stdio_dispatcher,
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
        self.delivered_bytes_with_dispatcher(input, dispatcher).await
    }

    async fn delivered_bytes_with_dispatcher(
        self,
        input: &str,
        dispatcher: Arc<healthmd_mcp::JsonRpcSession>,
    ) -> Vec<u8> {
        let (input_reader, input_writer) = std::io::pipe().unwrap();
        let (output_reader, output_writer) = std::io::pipe().unwrap();
        let input_file = std::fs::File::from(OwnedPipeHandle::from(input_writer));
        let output_file = std::fs::File::from(OwnedPipeHandle::from(output_reader));
        let native_output_file = std::fs::File::from(OwnedPipeHandle::from(output_writer));
        let (sender, lines) = mpsc::channel(2);
        // Force the native executable's buffered reader to assemble each JSON line
        // byte by byte, including the multibyte cursor in the continuation.
        let reader = std::thread::spawn(move || {
            read_stdio(
                std::io::BufReader::with_capacity(1, input_reader),
                sender,
                None,
            );
        });
        let native = dispatch_stdio(
            dispatcher,
            lines,
            BufWriter::new(tokio::fs::File::from_std(native_output_file)),
            None,
            None,
            None,
        );
        let client = self.exchange(
            input,
            tokio::fs::File::from_std(input_file),
            tokio::fs::File::from_std(output_file),
        );

        let ((), transcript) = timeout(Duration::from_secs(20), async {
            tokio::join!(native, client)
        })
        .await
        .expect("native stdio fixture completed before its deadline");
        reader.join().unwrap();
        transcript
    }

    async fn exchange(
        self,
        input: &str,
        mut writer: impl AsyncWrite + Unpin,
        reader: impl AsyncRead + Unpin,
    ) -> Vec<u8> {
        let mut responses = BufReader::new(reader);
        let mut transcript = Vec::with_capacity(self.reply_bytes);
        let mut replies = 0;
        for frame in input.split_inclusive('\n') {
            let request: Value = serde_json::from_str(frame).unwrap();
            assert!(frame.ends_with('\n'));
            writer.write_all(frame.as_bytes()).await.unwrap();
            writer.flush().await.unwrap();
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
        drop(writer);
        assert_eq!(
            responses.read_until(b'\n', &mut transcript).await.unwrap(),
            0
        );
        assert_eq!(replies, self.reply_count);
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

#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "synthetic_query_peer.rs"]
mod windows_source_records_peer;

#[cfg(any(
    all(unix, feature = "private-mcp-encrypted-fixture"),
    all(windows, target_arch = "x86_64")
))]
mod bound_source_records {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use chrono::Utc;
    use healthmd_client::{
        ClientError,
        credentials::CredentialStore,
        direct::{
            DirectClient,
            synthetic_query_proof::{Outcome, OutcomePin, Pin},
        },
        secure_channel::SecurePayload,
        storage::{ClientIdentity, StorageLayout},
        trust::{TrustState, TrustStore, TrustedClient},
    };
    use healthmd_protocol::{
        crypto,
        encoding::SwiftUuid,
        wire::{
            DirectMessage, DirectQueryCapabilities, DirectQueryDetailLevel, DirectQueryFailure,
            DirectQueryResponse, PeerPlatform, Unlabeled,
        },
    };
    use secrecy::SecretString;
    use serde_json::json;
    use tokio::net::TcpListener;
    use tokio_util::sync::CancellationToken;

    #[cfg(windows)]
    use super::windows_source_records_peer::paired_channel_with_query_capabilities;
    #[cfg(unix)]
    use crate::mcp::synthetic_query_peer::paired_channel_with_query_capabilities;
    use crate::{
        mcp::{ServeOptions, direct_backend::DirectIphoneBackend},
        mcp_export_shadow::{replay, tests::pinned_installation},
    };

    const WITNESS: Witness = Witness {
        prefix: "",
        calls: include_str!(
            "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-source-records-v1.ndjson"
        ),
        input_sha256: "f978920ccd4e2c754e392fb3b8140983bc16c489dd8c81df1796f63899bf23f5",
        reply_count: 5,
        reply_bytes: 4352,
        reply_sha256: "b07d9c03ad7636d1a2d3c84b1f26fb4553c2aa2cd4b5189b2c3e0953b6644ad2",
    };
    const CURSOR: &str = "opaque/é\n";
    const RESUMED_CURSOR: &str = "starting cursor";
    const THIRD_CURSOR: &str = "third/💚";

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum SourceRecordsCase {
        Page,
        PageWithWrongProofPin,
        Rejected,
        Continuation,
        AllPages,
        AllPagesApps,
        ResumedAllPages,
        ResumedPageLimit,
        ResumedByteLimit,
    }

    impl SourceRecordsCase {
        fn fixture_limit(self) -> Option<(&'static str, healthmd_operations::OperationLimits)> {
            let mut limits = healthmd_operations::OperationLimits::default();
            match self {
                Self::ResumedPageLimit => {
                    limits.maximum_traversal_pages = 2;
                    Some(("maximum_pages", limits))
                }
                Self::ResumedByteLimit => {
                    limits.maximum_traversal_pages = 3;
                    limits.maximum_traversal_bytes = 16_384 + 2824 + 2823;
                    Some(("maximum_aggregate_bytes", limits))
                }
                _ => None,
            }
        }
    }

    struct ExecutableFixture {
        binary: PathBuf,
        root: PathBuf,
        port: u16,
        proof_status: Option<String>,
        crossed_input: bool,
        publication: bool,
        presentation: bool,
        traversal: bool,
    }

    impl ExecutableFixture {
        async fn exchange(&self, witness: Witness, input: &str, peer: SwiftUuid) -> Vec<u8> {
            let mut child = Command::new(&self.binary)
                .args([
                    "--port",
                    &self.port.to_string(),
                    "--device",
                    &peer.0.to_string(),
                    "mcp",
                    "serve-read-only",
                    "--timeout-seconds",
                    "7",
                ])
                .env_clear()
                .env("HEALTHMD_CLI_DATA_DIR", &self.root)
                .env("HEALTHMD_NO_WAKE", "1")
                .env("HEALTHMD_WAKE_TIMEOUT", "0")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let stdin = child.stdin.take().unwrap();
            let stdout = child.stdout.take().unwrap();
            let crossed;
            let input = if self.crossed_input {
                crossed = format!(" {input}");
                crossed.as_str()
            } else {
                input
            };
            let transcript = witness.exchange(input, stdin, stdout).await;
            let exited = child.wait_with_output().await.unwrap();
            assert!(exited.status.success());
            if let Some(status) = &self.proof_status {
                assert_eq!(
                    exited.stderr,
                    format!(
                        "healthmd MCP transport proof {}: {status}\n",
                        if self.traversal {
                            "traversal"
                        } else if self.presentation {
                            "presentation"
                        } else if self.publication {
                            "publication"
                        } else {
                            "shadow"
                        },
                    )
                    .as_bytes()
                );
            } else {
                assert!(exited.stderr.is_empty());
            }
            transcript
        }
    }

    #[derive(Clone, Default)]
    struct MemoryCredentials(Arc<std::sync::Mutex<Option<SecretString>>>);

    #[async_trait]
    impl CredentialStore for MemoryCredentials {
        async fn get(&self, _: &str) -> Result<Option<SecretString>, ClientError> {
            Ok(self.0.lock().unwrap().clone())
        }

        async fn set(&self, _: &str, value: SecretString) -> Result<(), ClientError> {
            *self.0.lock().unwrap() = Some(value);
            Ok(())
        }

        async fn delete(&self, _: &str) -> Result<(), ClientError> {
            panic!("source-records query must not delete credentials");
        }
    }

    async fn deliver(case: SourceRecordsCase) -> (Value, Vec<u8>) {
        deliver_with_executable(case, None).await
    }

    async fn deliver_with_executable(
        case: SourceRecordsCase,
        executable: Option<&ExecutableFixture>,
    ) -> (Value, Vec<u8>) {
        let rejected = case == SourceRecordsCase::Rejected;
        let continued = case == SourceRecordsCase::Continuation;
        let apps = case == SourceRecordsCase::AllPagesApps;
        let limit = case.fixture_limit();
        let resumed = case == SourceRecordsCase::ResumedAllPages || limit.is_some();
        let all_pages = case == SourceRecordsCase::AllPages || apps || resumed;
        let cursors: &[Option<&str>] = if resumed {
            &[Some(RESUMED_CURSOR), Some(CURSOR), Some(THIRD_CURSOR)]
        } else if continued || all_pages {
            &[None, Some(CURSOR)]
        } else {
            &[None]
        };
        let next_cursor = |index| cursors.get(index + 1).copied().flatten();
        let witness = match case {
            SourceRecordsCase::Page | SourceRecordsCase::PageWithWrongProofPin => WITNESS,
            SourceRecordsCase::Rejected => Witness {
                reply_bytes: 1117,
                reply_sha256: "805c2d13387265bc706d06aebaf779b34ae184c8954bff08c01cae13892dfefe",
                ..WITNESS
            },
            SourceRecordsCase::Continuation => Witness {
                calls: include_str!(
                    "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-source-records-continuation-v1.ndjson"
                ),
                input_sha256: "bf41c3fbbc4348f85ffb8a956f6b99cbf19b0c2d1856b6f48fbeec5c1c8c5a1e",
                reply_count: 6,
                reply_bytes: 7861,
                reply_sha256: "e8d511b7ea62ca3aa1f7da2ed0934cfac4566262a769bbe6cc09effbfc2dd884",
                ..WITNESS
            },
            SourceRecordsCase::AllPages => Witness {
                calls: include_str!(
                    "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-source-records-all-pages-v1.ndjson"
                ),
                input_sha256: "967c99b1e9b703743e92a0d9dd1fc9989f3a34407ec5676e6fc7e6bae49579fb",
                reply_bytes: 7703,
                reply_sha256: "78a96190f30508c6d8e91f1ca3ca60273754114c9e0cabcc43324a2f4273eafe",
                ..WITNESS
            },
            SourceRecordsCase::AllPagesApps => Witness {
                calls: include_str!(
                    "../../../../../../packages/healthmd-typescript/tests/fixtures/mcp-local-read-only-source-records-all-pages-apps-v1.ndjson"
                ),
                input_sha256: "707468d04e151a30215c33ae4db8445877435775e6ae716db9b01ebf73b6d2ee",
                reply_bytes: 13700,
                reply_sha256: "b40d850bf98cf7698c7ed7d09f2af33c640b9733961f10863cb1b1ee816325fa",
                ..WITNESS
            },
            SourceRecordsCase::ResumedAllPages
            | SourceRecordsCase::ResumedPageLimit
            | SourceRecordsCase::ResumedByteLimit => Witness {
                calls: include_str!(
                    "../../tests/fixtures/mcp-local-read-only-source-records-resumed-all-pages-v1.ndjson"
                ),
                input_sha256: "d1c1286262a7f49236b3a06601e89fd061cf59461f06f92bd8123a6d90582f90",
                reply_bytes: match case {
                    SourceRecordsCase::ResumedPageLimit => 7_737,
                    SourceRecordsCase::ResumedByteLimit => 7_747,
                    _ => 10_813,
                },
                reply_sha256: match case {
                    SourceRecordsCase::ResumedPageLimit =>
                        "b9d738f923c842d757115b3951a507dad44f0240778d680bfa04a35fbd2e21b3",
                    SourceRecordsCase::ResumedByteLimit =>
                        "ba818b2a26a5134193d5d5895854f36fec7016f7cbad6bd1dc72d41944868204",
                    _ => "5443167619c6da32fefd6a9d04f8f62984993409d2654bd92830a3b2202a9710",
                },
                ..WITNESS
            },
        };
        let input = witness.input();
        let fixture_text = include_str!(
            "../../../../../../packages/healthmd-typescript/tests/fixtures/private-bound-source-records-native-v2.json"
        );
        assert_eq!(
            sha256_hex(fixture_text.as_bytes()),
            "703b2b77048e056298711fbd363984aa14193b42ba7e4c0b4d12a8d2f65c52c0"
        );
        let fixture: Value = serde_json::from_str(fixture_text).unwrap();
        let binding = |index: usize, key: &str| {
            let raw = fixture[key].as_str().unwrap();
            let Some(cursor) = cursors[index] else {
                return raw.to_owned();
            };
            let mut query: Value = serde_json::from_str(raw).unwrap();
            query["page"]["cursor"] = json!(cursor);
            query.to_string()
        };
        let mut queries: Vec<_> = input
            .lines()
            .skip(5)
            .enumerate()
            .map(|(index, line)| {
                let frame: Value = serde_json::from_str(line).unwrap();
                let normalized = healthmd_operations::query_invocation(
                    "healthmd_query",
                    &frame["params"]["arguments"],
                )
                .unwrap();
                assert_eq!(normalized.all_pages, all_pages);
                let requested = normalized.query.to_string();
                assert!(requested == binding(index, "requested_query_json_utf8"));
                (requested, binding(index, "admitted_query_json_utf8"))
            })
            .collect();
        let fetched = if case == SourceRecordsCase::ResumedPageLimit {
            2
        } else {
            cursors.len()
        };
        let published_count = if limit.is_some() { 2 } else { cursors.len() };
        if all_pages {
            queries.extend((1..fetched).map(|index| {
                (
                    binding(index, "requested_query_json_utf8"),
                    binding(index, "admitted_query_json_utf8"),
                )
            }));
        }
        assert_eq!(queries.len(), fetched);
        let response: Value =
            serde_json::from_str(fixture["response_json_utf8"].as_str().unwrap()).unwrap();
        let response_page = |index| {
            let mut page = response.clone();
            if cursors.len() > 1 {
                page["next_cursor"] = json!(next_cursor(index));
            }
            page
        };
        let pins = queries
            .iter()
            .enumerate()
            .map(|(index, (requested, admitted))| {
                let outcome = if rejected || case == SourceRecordsCase::PageWithWrongProofPin {
                    OutcomePin::Rejected
                } else {
                    let response = response_page(index).to_string();
                    OutcomePin::Page {
                        bytes: response.len(),
                        sha256: sha256_hex(response.as_bytes()),
                    }
                };
                Pin {
                    requested_sha256: sha256_hex(requested.as_bytes()),
                    admitted_sha256: sha256_hex(admitted.as_bytes()),
                    outcome,
                }
            })
            .collect();
        let (reports, mut proofs) = mpsc::channel(fetched);
        let history = &response["metadata"]["history_assessment"];
        let fixture_id = |key: &str| SwiftUuid(history[key].as_str().unwrap().parse().unwrap());
        let owner = fixture_id("trusted_peer_installation_id");
        let peer_id = fixture_id("source_installation_id");

        let temp = tempfile::tempdir().unwrap();
        let layout = StorageLayout {
            root: temp.path().join("state"),
        };
        layout.prepare().unwrap();
        let now = Utc::now();
        let identity = ClientIdentity {
            installation_id: owner,
            ..ClientIdentity::new(now)
        };
        std::fs::write(
            layout.identity_path(),
            serde_json::to_vec(&identity).unwrap(),
        )
        .unwrap();
        let credentials = MemoryCredentials::default();
        let peer = TrustedClient {
            installation_id: peer_id,
            display_name: "Synthetic iPhone".into(),
            platform: Some(PeerPlatform::Ios),
            reconnect_secret: if executable.is_some() {
                vec![17; 32]
            } else {
                crypto::random_bytes::<32>().unwrap().to_vec()
            },
            paired_at: now,
            last_connected_at: now,
            wake: None,
        };
        let mut trust = TrustState::empty(owner);
        trust.save_client(peer.clone()).unwrap();
        TrustStore::new(credentials.clone())
            .save(&trust)
            .await
            .unwrap();
        let client = DirectClient::with_credentials(layout, credentials)
            .unwrap()
            .with_synthetic_query_proofs(pins, reports);
        let port = if let Some(executable) = executable {
            executable.port
        } else {
            let probe = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            probe.local_addr().unwrap().port()
        };
        let backend = DirectIphoneBackend::with_synthetic_client(
            &ServeOptions {
                device_id: Some(peer_id.0),
                port,
                timeout_seconds: 7,
                wake_timeout_seconds: Some(0),
            },
            client,
        )
        .unwrap();
        let answer_page = |index: usize| {
            let peer = &peer;
            let page = response_page(index);
            let bound = &queries[index].1;
            async move {
                let query = DirectQueryCapabilities {
                    maximum_page_items: 2,
                    ..DirectQueryCapabilities::current()
                };
                let mut channel = paired_channel_with_query_capabilities(
                    port,
                    peer,
                    owner,
                    Duration::from_secs(7),
                    query,
                )
                .await;
                let SecurePayload::Message(request) = channel.receive().await.unwrap() else {
                    panic!("synthetic source expected a query");
                };
                let DirectMessage::QueryRequest(Unlabeled { value }) = *request else {
                    panic!("synthetic source expected exactly one query");
                };
                assert_eq!(value.detail_level, DirectQueryDetailLevel::Lossless);
                let admitted = serde_json::to_string(&value.query).unwrap();
                assert!(admitted == *bound);
                let outcome = if rejected {
                    DirectMessage::QueryRejected(Unlabeled::from(DirectQueryFailure {
                        request_id: value.request_id,
                        code: "synthetic_query_rejected".into(),
                        message: "Synthetic peer detail must stay out of the MCP reply.".into(),
                        retryable: false,
                    }))
                } else {
                    DirectMessage::QueryResponse(Unlabeled::from(DirectQueryResponse {
                        request_id: value.request_id,
                        response: page,
                    }))
                };
                channel.send(&outcome).await.unwrap();
                assert!(
                    timeout(Duration::from_secs(7), channel.receive())
                        .await
                        .unwrap()
                        .is_err()
                );
            }
        };
        let answer = async {
            for index in 0..queries.len() {
                answer_page(index).await;
            }
        };
        let (delivered, ()) = timeout(Duration::from_secs(32), async {
            let native = async {
                if let Some(executable) = executable {
                    executable.exchange(witness, &input, peer_id).await
                } else if let Some((_, limits)) = limit {
                    let surface = StdioSurface::ReadOnly;
                    let application = Arc::new(healthmd_mcp::HealthMdApplication::new(
                        Arc::new(backend), surface.profile(),
                    ).with_limits(limits));
                    let dispatcher = Arc::new(healthmd_mcp::JsonRpcSession::new(
                        application.session(surface.caller()),
                    ));
                    witness.delivered_bytes_with_dispatcher(&input, dispatcher).await
                } else {
                    witness
                        .delivered_bytes_using(&input, Arc::new(backend))
                        .await
                }
            };
            tokio::join!(native, answer)
        })
        .await
        .expect("synthetic read-only source-record witness completed");
        let mut published_pages = Vec::new();
        for (index, line) in delivered
            .strip_suffix(b"\n")
            .unwrap()
            .split(|byte| *byte == b'\n')
            .skip(4)
            .enumerate()
        {
            let reply: Value = serde_json::from_slice(line).unwrap();
            assert_eq!(reply["id"], 5 + index);
            assert_eq!(reply["result"]["isError"], rejected);
            let published = reply["result"]["content"][0]["text"].as_str().unwrap();
            if rejected {
                assert_eq!(
                    sha256_hex(published.as_bytes()),
                    "05805a3a20b43293ce74aae83c99a461946fae6ca2be0d0c959e8b8e40b55221"
                );
                assert_eq!(reply["result"]["content"].as_array().unwrap().len(), 1);
            } else if all_pages {
                let aggregate: Value = serde_json::from_str(published).unwrap();
                if apps {
                    assert_eq!(reply["result"]["structuredContent"], aggregate);
                } else {
                    assert!(reply["result"].get("structuredContent").is_none());
                }
                assert_eq!(aggregate["schema"], "healthmd.mcp_query_pages");
                assert_eq!(aggregate["receipt"]["page_count"], published_count);
                assert_eq!(aggregate["receipt"]["traversal_complete"], limit.is_none());
                assert_eq!(aggregate["receipt"]["limit_reason"], json!(limit.map(|(reason, _)| reason)));
                assert_eq!(aggregate["receipt"]["next_cursor"], json!(limit.map(|_| THIRD_CURSOR)));
                let pages = aggregate["pages"].as_array().unwrap();
                assert_eq!(pages.len(), published_count);
                for (page_index, page) in pages.iter().enumerate() {
                    assert_eq!(page["next_cursor"], json!(next_cursor(page_index)));
                    published_pages.push(page.to_string());
                }
                continue;
            } else if continued {
                let page: Value = serde_json::from_str(published).unwrap();
                assert_eq!(page["next_cursor"], json!(next_cursor(index)));
                assert!(page.get("next_cursor").is_some());
            } else {
                assert!(published == fixture["response_json_utf8"].as_str().unwrap());
            }
            published_pages.push(published.to_owned());
        }
        assert_eq!(published_pages.len(), published_count);
        if executable.is_some() {
            return (Value::Null, delivered);
        }
        if case == SourceRecordsCase::ResumedByteLimit {
            published_pages.push(response_page(2).to_string());
        }
        if case == SourceRecordsCase::PageWithWrongProofPin {
            assert!(matches!(
                proofs.try_recv(),
                Err(mpsc::error::TryRecvError::Disconnected)
            ));
            return (Value::Null, delivered);
        }
        let mut frames: Vec<_> = published_pages
            .iter()
            .enumerate()
            .map(|(index, published)| {
                let proof = proofs
                    .try_recv()
                    .expect("native transport published its validated proof");
                assert!(proof.requested == queries[index].0.as_bytes());
                assert!(proof.admitted == queries[index].1.as_bytes());
                let response = match proof.outcome {
                    Outcome::Page(page) if !rejected => {
                        assert!(page == published.as_bytes());
                        STANDARD.encode(page)
                    }
                    Outcome::Rejected if rejected => STANDARD.encode(published),
                    _ => panic!("unexpected native proof outcome"),
                };
                json!({
                    "requested": STANDARD.encode(proof.requested),
                    "admitted": STANDARD.encode(proof.admitted),
                    "response": response,
                })
            })
            .collect();
        assert!(matches!(
            proofs.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
        if resumed {
            return (Value::Null, delivered);
        }
        let proofs = if cursors.len() > 1 {
            json!(frames)
        } else {
            frames.pop().unwrap()
        };
        let frame = json!({
            "version": 1,
            "role": "mcp_local_read_only_metadata_replay",
            "transcript": STANDARD.encode(input),
            "sourceRecords": proofs
        });
        (frame, delivered)
    }

    #[tokio::test]
    async fn native_local_read_only_source_records_delivers_encrypted_page() {
        deliver(SourceRecordsCase::Page).await;
        deliver(SourceRecordsCase::PageWithWrongProofPin).await;
        deliver(SourceRecordsCase::Rejected).await;
        deliver(SourceRecordsCase::Continuation).await;
        deliver(SourceRecordsCase::AllPages).await;
        deliver(SourceRecordsCase::AllPagesApps).await;
        deliver(SourceRecordsCase::ResumedAllPages).await;
        deliver(SourceRecordsCase::ResumedPageLimit).await;
        deliver(SourceRecordsCase::ResumedByteLimit).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires a build-only encrypted fixture executable and pinned synthetic state"]
    async fn executable_local_read_only_source_records_matches_transport_proof_witness() {
        let binary =
            PathBuf::from(std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_EXECUTABLE").unwrap());
        let expected = std::env::var("HEALTHMD_TEST_SOURCE_RECORDS_EXECUTABLE_SHA256").unwrap();
        assert_eq!(sha256_hex(&std::fs::read(&binary).unwrap()), expected);
        let fixture = ExecutableFixture {
            binary,
            root: PathBuf::from(std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_ROOT").unwrap()),
            port: std::env::var("HEALTHMD_TEST_SOURCE_RECORDS_PORT")
                .unwrap()
                .parse()
                .unwrap(),
            proof_status: std::env::var("HEALTHMD_TEST_SOURCE_RECORDS_PROOF_STATUS").ok(),
            crossed_input: std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_CROSSED_INPUT").is_some(),
            publication: std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_PUBLICATION").is_some(),
            presentation: std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_PRESENTATION").is_some(),
            traversal: std::env::var_os("HEALTHMD_TEST_SOURCE_RECORDS_TRAVERSAL").is_some(),
        };
        let case = match std::env::var("HEALTHMD_TEST_SOURCE_RECORDS_CASE").as_deref() {
            Ok("page") => SourceRecordsCase::Page,
            Ok("rejected") => SourceRecordsCase::Rejected,
            Ok("resumed-aggregate") => SourceRecordsCase::ResumedAllPages,
            Ok("resumed-page-limit") => SourceRecordsCase::ResumedPageLimit,
            Ok("resumed-byte-limit") => SourceRecordsCase::ResumedByteLimit,
            Ok("aggregate") | Err(std::env::VarError::NotPresent) => {
                SourceRecordsCase::AllPagesApps
            }
            _ => panic!("unknown synthetic source-records case"),
        };
        let (frame, reference) = deliver(case).await;
        let (_, executable) = deliver_with_executable(case, Some(&fixture)).await;
        assert!(executable == reference);
        if case == SourceRecordsCase::ResumedAllPages || case.fixture_limit().is_some() {
            return;
        }
        let compared = replay(&pinned_installation(), frame, &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(
            compared,
            json!({"bytes":executable.len(),"sha256":sha256_hex(&executable)})
        );
    }

    #[tokio::test]
    #[ignore = "requires a sealed private preview bundle or Windows slot"]
    async fn sealed_local_read_only_source_records_replay_uses_native_proofs() {
        let installed = pinned_installation();
        let cancellation = CancellationToken::new();
        for case in [
            SourceRecordsCase::Page,
            SourceRecordsCase::Rejected,
            SourceRecordsCase::Continuation,
            SourceRecordsCase::AllPages,
            SourceRecordsCase::AllPagesApps,
        ] {
            let (frame, delivered) = deliver(case).await;
            let result = replay(&installed, frame.clone(), &cancellation)
                .await
                .unwrap();
            assert_eq!(
                result,
                json!({"bytes": delivered.len(), "sha256": sha256_hex(&delivered)})
            );
            let mut crossed = frame.clone();
            if matches!(
                case,
                SourceRecordsCase::Continuation
                    | SourceRecordsCase::AllPages
                    | SourceRecordsCase::AllPagesApps
            ) {
                crossed["sourceRecords"].as_array_mut().unwrap().swap(0, 1);
                let mut missing_page = frame.clone();
                missing_page["sourceRecords"].as_array_mut().unwrap().pop();
                assert!(
                    replay(&installed, missing_page, &cancellation)
                        .await
                        .is_err()
                );
            } else {
                crossed["sourceRecords"]["admitted"] = frame["sourceRecords"]["requested"].clone();
            }
            assert!(replay(&installed, crossed, &cancellation).await.is_err());
            let mut missing = frame;
            missing.as_object_mut().unwrap().remove("sourceRecords");
            assert!(replay(&installed, missing, &cancellation).await.is_err());
        }
    }
}
