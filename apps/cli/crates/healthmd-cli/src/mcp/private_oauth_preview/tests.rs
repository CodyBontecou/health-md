use std::{path::Path, sync::Mutex, time::Duration};

use async_trait::async_trait;
use chrono::Utc;
use healthmd_client::{
    ClientError,
    credentials::CredentialStore,
    direct::DirectClient,
    packet::PacketConnection,
    secure_channel::{SecureChannel, SecurePayload},
    storage::StorageLayout,
    trust::{TrustState, TrustStore, TrustedClient},
};
use healthmd_mcp::transport::{
    private_oauth_preview::MetricChartComparison, streamable_http::HttpServerOptions,
};
use healthmd_protocol::{
    crypto,
    encoding::SwiftUuid,
    wire::{
        DirectMessage, DirectQueryCapabilities, DirectQueryFailure, DirectQueryResponse, IphoneStatus, PairingRequest,
        PeerCapabilities, PeerPlatform, SyncPacket, TransferCapabilities, Unlabeled,
    },
};
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::{TcpListener, TcpStream},
    time::{sleep, timeout},
};
use uuid::Uuid;

use super::*;

#[derive(Clone, Default)]
struct MemoryCredentials(Arc<Mutex<Option<SecretString>>>);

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
        unreachable!("read operations must not delete trust")
    }
}

async fn paired_channel(port: u16, peer: &TrustedClient, owner: SwiftUuid) -> SecureChannel {
    let stream = timeout(Duration::from_secs(6), async {
        loop {
            if let Ok(stream) = TcpStream::connect(("127.0.0.1", port)).await {
                break stream;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let (private_key, public_key) = crypto::ephemeral_key_pair().unwrap();
    let nonce = crypto::random_bytes::<32>().unwrap();
    let mut packet = PacketConnection::new(stream);
    packet
        .send(&SyncPacket::PairingRequest(Unlabeled::from(
            PairingRequest {
                protocol_version: 1,
                device_name: peer.display_name.clone(),
                client_public_key: public_key.to_vec(),
                client_nonce: nonce.to_vec(),
                code_verifier: Vec::new(),
                client_installation_id: Some(peer.installation_id),
                trusted_verifier: Some(
                    crypto::trusted_client_verifier(
                        &peer.reconnect_secret,
                        peer.installation_id.0,
                        &public_key,
                        &nonce,
                    )
                    .to_vec(),
                ),
            },
        )))
        .await
        .unwrap();
    let SyncPacket::PairingResponse(Unlabeled { value }) = packet.receive().await.unwrap() else {
        panic!("encrypted synthetic reconnect refused");
    };
    assert_eq!(value.mac_installation_id, Some(owner));
    let expected = crypto::trusted_server_verifier(
        &peer.reconnect_secret,
        peer.installation_id.0,
        &public_key,
        &nonce,
        owner.0,
        &value.server_public_key,
        &value.server_nonce,
    );
    assert!(crypto::constant_time_equal(
        value.authentication_verifier.as_deref().unwrap(),
        &expected
    ));
    let shared = crypto::x25519_shared_secret(&private_key, &value.server_public_key).unwrap();
    let session = crypto::session_key(&shared, &nonce, &value.server_nonce);
    let mut channel = SecureChannel::new(packet, session, owner.0, value.mac_name);
    channel
        .send(&DirectMessage::Hello(Unlabeled::from(PeerCapabilities {
            export_history_observation_versions: None,
            scoped_daily_note_versions: None,
            protocol_versions: vec![1, 3],
            platform: PeerPlatform::Ios,
            installation_id: peer.installation_id,
            supported_raw_profiles: Vec::new(),
            supports_durable_jobs: false,
            supports_canonical_extraction: false,
            transfer: TransferCapabilities::default(),
            query: Some(DirectQueryCapabilities::current()),
            wake: None,
        })))
        .await
        .unwrap();
    let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
        panic!("expected native hello");
    };
    assert!(
        matches!(*message, DirectMessage::Hello(Unlabeled { value }) if value.installation_id == owner)
    );
    channel
}

async fn rpc(
    address: SocketAddr,
    token: &str,
    session: Option<&str>,
    value: Value,
) -> (u16, Option<String>, Value) {
    let mut stream = TcpStream::connect(address).await.unwrap();
    let body = value.to_string();
    let session_headers = session.map_or_else(String::new, |id| {
        format!("Mcp-Session-Id: {id}\r\nMcp-Protocol-Version: 2025-11-25\r\n")
    });
    let head = format!(
        "POST /mcp HTTP/1.1\r\nHost: mcp.example.test\r\nConnection: close\r\nAuthorization: Bearer {token}\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{session_headers}\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(body.as_bytes()).await.unwrap();
    let mut reply = Vec::new();
    stream.read_to_end(&mut reply).await.unwrap();
    let reply = String::from_utf8(reply).unwrap();
    let (head, body) = reply.split_once("\r\n\r\n").unwrap();
    let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    let session = head
        .lines()
        .filter_map(|line| line.split_once(": "))
        .find_map(|(key, value)| {
            key.eq_ignore_ascii_case("mcp-session-id")
                .then(|| value.to_owned())
        });
    let value = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(body).unwrap()
    };
    (status, session, value)
}

fn call(id: u32, name: &str, arguments: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":arguments}})
}

async fn exercise_chart_comparison(
    address: SocketAddr, token: &str, foreign: &str, apps_session: &str, source_port: u16,
    peer: &TrustedClient, owner: SwiftUuid, observations: &mut tokio::sync::mpsc::Receiver<MetricChartComparison>,
    compare_apps: bool,
) {
    let (status, session, _) = rpc(address, token, None, json!({
        "jsonrpc":"2.0","id":10,"method":"initialize",
        "params":{"protocolVersion":"2025-11-25","capabilities":{}}
    })).await;
    assert_eq!(status, 200);
    let session = session.unwrap();
    let arguments = json!({
        "dates":{"type":"exact","range":{"start_date":"2026-03-15","end_date":"2026-03-17"}},
        "metrics":{"type":"explicit","metric_ids":["steps","heart_rate"]},
        "sources":{"type":"all_available"},"page":{"max_items":25,"max_bytes":65536}
    });
    assert_eq!(rpc(address, foreign, Some(&session),
        call(11, "healthmd_metric_chart", arguments.clone())).await.0, 403);

    let metric = |id, title, date, value| json!({"type":"metric","metric":{
        "metric_id":id,"display_name":title,"owner_date":date,"status":"available",
        "value":value,"evidence":[],"limitations":[]
    }});
    let chart = json!([
        metric("steps","Steps","2026-03-15",json!({"type":"count","value":9007199254740993_u64})),
        metric("steps","Steps","2026-03-17",json!({"type":"count","value":9007199254740891_u64})),
        metric("heart_rate","Heart Rate","2026-03-15",json!({"type":"quantity","unit":"bpm","value":61.25})),
        metric("heart_rate","Heart Rate","2026-03-17",json!({"type":"quantity","unit":"bpm","value":65.75})),
    ]);
    for (id, session, items, available, apps) in [
        (12, session.as_str(), chart.clone(), true, false),
        (13, session.as_str(), json!([]), false, false),
        (14, apps_session, chart, true, true),
    ] {
        let response = json!({
            "schema":"healthmd.query_response","schema_version":1,"items":items,"next_cursor":null,
            "coverage":{"status":if available {"available"} else {"complete_empty"},
                "days_considered":3,"days_with_values":if available {2} else {0},"missing":[]},
            "sources":[],"evidence":[],"limitations":[]
        });
        let request = rpc(address, token, Some(session), call(id, "healthmd_metric_chart", arguments.clone()));
        let peer_reply = async {
            let mut channel = paired_channel(source_port, peer, owner).await;
            let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected chart query"); };
            let DirectMessage::QueryRequest(Unlabeled { value }) = *message else { panic!("expected native metric series"); };
            assert_eq!(value.query["operation"]["type"], "metric_series");
            assert_eq!(value.query["metrics"]["metric_ids"], json!(["steps","heart_rate"]));
            channel.send(&DirectMessage::QueryResponse(Unlabeled::from(DirectQueryResponse {
                request_id:value.request_id,response:response.clone(),
            }))).await.unwrap();
        };
        let ((status,_,reply),()) = tokio::join!(request, peer_reply);
        assert_eq!(status, 200);
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(reply["result"]["content"][0]["text"], response.to_string());
        let content = reply["result"]["content"].as_array().unwrap();
        assert_eq!(content.iter().filter(|block| block["type"]=="image").count(),
                   usize::from(available && !apps));
        if apps {
            assert_eq!(reply["result"]["structuredContent"], response);
        }
        if !apps || compare_apps {
            assert_eq!(timeout(Duration::from_secs(4), observations.recv()).await.unwrap(),
                       Some(MetricChartComparison::Match));
        }
    }
}

async fn exercise_query_result_comparison(
    address: SocketAddr, token: &str, session: &str, source_port: u16,
    peer: &TrustedClient, owner: SwiftUuid, observations: &mut tokio::sync::mpsc::Receiver<MetricChartComparison>,
) {
    let dates = json!({"type":"all_available"});
    let query = rpc(address, token, Some(session), call(15, "healthmd_sleep_sessions",
        json!({"dates":dates,"all_pages":true})));
    let peer_query = async {
        for (requested, next) in [(Value::Null, json!("synthetic-next")), (json!("synthetic-next"), Value::Null)] {
            let mut channel = paired_channel(source_port, peer, owner).await;
            let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected sleep query"); };
            let DirectMessage::QueryRequest(Unlabeled { value }) = *message else { panic!("expected sleep query"); };
            assert_eq!(value.query["operation"]["type"], "sleep_session_listing");
            assert_eq!(value.query["page"]["cursor"], requested);
            channel.send(&DirectMessage::QueryResponse(Unlabeled::from(DirectQueryResponse {
                request_id:value.request_id,
                response:json!({
                    "schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":next,
                    "coverage":{"status":"complete_empty","days_considered":0,"days_with_values":0,"missing":[]},
                    "sources":[],"evidence":[],"limitations":[]
                }),
            }))).await.unwrap();
            // Reconnect for the next page only after the previous native connection closes.
            assert!(timeout(Duration::from_secs(4), channel.receive()).await.unwrap().is_err());
        }
    };
    let ((status, _, reply), ()) = tokio::join!(query, peer_query);
    assert_eq!(status, 200);
    assert_eq!(reply["result"]["structuredContent"]["pages"].as_array().unwrap().len(), 2);
    assert_eq!(timeout(Duration::from_secs(4), observations.recv()).await.unwrap(), Some(MetricChartComparison::Match));

    let query = rpc(address, token, Some(session), call(16, "healthmd_workouts", json!({"dates":dates})));
    let peer_query = async {
        let mut channel = paired_channel(source_port, peer, owner).await;
        let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected workout query"); };
        let DirectMessage::QueryRequest(Unlabeled { value }) = *message else { panic!("expected workout query"); };
        assert_eq!(value.query["operation"]["type"], "workout_listing");
        channel.send(&DirectMessage::QueryRejected(Unlabeled::from(DirectQueryFailure {
            request_id:value.request_id, code:"synthetic_denial".into(), message:"Synthetic refusal".into(), retryable:false,
        }))).await.unwrap();
    };
    let ((status, _, reply), ()) = tokio::join!(query, peer_query);
    assert_eq!(status, 200);
    assert_eq!(reply["result"]["isError"], true);
    assert_eq!(timeout(Duration::from_secs(4), observations.recv()).await.unwrap(), Some(MetricChartComparison::Match));
}

#[tokio::test]
#[ignore = "requires an explicitly sealed preview and a synthetic local JWKS issuer"]
async fn installed_oauth_preview_uses_product_native_encrypted_read_backend() {
    // The sealed bundle is hashed before launch, including on emulated qualification hosts.
    let startup_budget = Duration::from_secs(90);
    timeout(startup_budget + Duration::from_secs(25), async {
        let bundle = std::env::var_os("HEALTHMD_TEST_OAUTH_BUNDLE").unwrap();
        let pin = std::env::var("HEALTHMD_TEST_OAUTH_MANIFEST").unwrap();
        let jwks_uri = std::env::var("HEALTHMD_TEST_OAUTH_JWKS").unwrap().parse().unwrap();
        let token = std::env::var("HEALTHMD_TEST_OAUTH_OWNER_TOKEN").unwrap();
        let foreign = std::env::var("HEALTHMD_TEST_OAUTH_FOREIGN_TOKEN").unwrap();
        #[cfg(unix)]
        let preview = PrivateOAuthPreview::from_installed_bundle(Path::new(&bundle), &pin).unwrap();
        #[cfg(windows)]
        let preview = PrivateOAuthPreview::from_installed_slot(
            Path::new(&bundle),
            &std::env::var("HEALTHMD_TEST_OAUTH_ARCHIVE").unwrap(),
            &pin,
        ).unwrap();
        #[cfg(windows)]
        let helper = Path::new(&bundle).join("install/oauth-launcher.exe");

        let comparison = std::env::var_os("HEALTHMD_TEST_OAUTH_COMPARE_CHART").is_some();
        let compare_queries = std::env::var_os("HEALTHMD_TEST_OAUTH_COMPARE_QUERY").is_some();
        assert!(!(comparison && compare_queries));
        let (observe, mut observations) = tokio::sync::mpsc::channel(4);
        let preview = if comparison {
            preview.with_metric_chart_comparison(Arc::new(move |outcome| observe.try_send(outcome).unwrap()))
        } else if compare_queries {
            preview.with_query_result_comparison(Arc::new(move |outcome| observe.try_send(outcome).unwrap()))
        } else {
            preview
        };

        let root = tempfile::tempdir().unwrap();
        let credentials = MemoryCredentials::default();
        let client = DirectClient::with_credentials(StorageLayout { root: root.path().join("fixture") }, credentials.clone())
            .unwrap().with_loopback_reads();
        let owner = client.identity.installation_id;
        let now = Utc::now();
        let peer = TrustedClient {
            installation_id: SwiftUuid(Uuid::new_v4()),
            display_name: "Synthetic iPhone".into(),
            platform: Some(PeerPlatform::Ios),
            reconnect_secret: crypto::random_bytes::<32>().unwrap().to_vec(),
            paired_at: now, last_connected_at: now, wake: None,
        };
        let mut trust = TrustState::empty(owner);
        trust.save_client(peer.clone()).unwrap();
        TrustStore::new(credentials).save(&trust).await.unwrap();

        let probe = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let source_port = probe.local_addr().unwrap().port();
        drop(probe);
        let options = ServeOptions {
            device_id: Some(peer.installation_id.0), port: source_port, timeout_seconds: 7, wake_timeout_seconds: Some(0),
        };
        let backend = DirectIphoneBackend::with_synthetic_client(&options, client).unwrap();
        let config = PrivateOAuthPreviewConfig {
            http: HttpServerOptions {
                bind: "127.0.0.1:0".parse().unwrap(), allowed_hosts: vec!["mcp.example.test".into()],
                allowed_origins: Vec::new(),
            },
            resource: "https://mcp.example.test/mcp".parse().unwrap(),
            issuer: "https://auth.example.test/".parse().unwrap(),
            jwks_uri,
            owner_subject: "synthetic-owner".into(),
        };

        let shutdown = CancellationToken::new();
        let (ready, address) = oneshot::channel();
        let running = tokio::spawn(preview.serve_with_backend(
            backend, config, Instant::now()+startup_budget, shutdown.clone(), ready,
        ));
        if std::env::var_os("HEALTHMD_TEST_OAUTH_EXPECT_UNSUPPORTED").is_some() {
            assert!(compare_queries);
            assert!(address.await.is_err());
            assert!(running.await.unwrap().is_err());
            assert!(observations.try_recv().is_err());
            println!("Retained preview rejected the new query mode before readiness");
            return;
        }
        let address = address.await.unwrap();
        #[cfg(windows)]
        assert!(std::fs::OpenOptions::new().write(true).open(&helper).is_err());
        let (status, session, _) = rpc(address, &token, None, json!({
            "jsonrpc":"2.0","id":1,"method":"initialize","params":{
                "protocolVersion":"2025-11-25","capabilities":{"extensions":{
                    "io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}
                }}
            }
        })).await;
        assert_eq!(status, 200);
        let session = session.unwrap();
        assert_eq!(rpc(address, &foreign, Some(&session), call(2,"healthmd_status",json!({}))).await.0, 403);
        let (_, _, denied) = rpc(address, &token, Some(&session), call(3,"healthmd_export_raw",json!({}))).await;
        assert_eq!(denied["error"]["message"], "Unknown tool");

        let readiness = rpc(address, &token, Some(&session), call(4,"healthmd_status",json!({})));
        let peer_status = async {
            let mut channel = paired_channel(source_port, &peer, owner).await;
            let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected status"); };
            assert!(matches!(*message, DirectMessage::StatusRequest(_)));
            channel.send(&DirectMessage::StatusResponse(Unlabeled::from(IphoneStatus {
                name: peer.display_name.clone(), app_active: true, protected_data_available: true, export_in_progress: false,
                can_trigger_raw_exports: true, can_trigger_file_exports: true, query_in_progress: Some(false),
                can_trigger_queries: Some(true), active_job_id: None, active_query_request_id: None, message: None,
            }))).await.unwrap();
        };
        let ((status, _, reply), ()) = tokio::join!(readiness, peer_status);
        assert_eq!(status, 200);
        assert_eq!(reply["result"]["isError"], false);
        let content: Value = serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(content["ready"], true);

        let args = json!({"request":{
            "schema":"healthmd.query_request","schema_version":1,"operation":{"type":"coverage"},
            "dates":{"type":"all_available"},"metrics":{"type":"explicit","metric_ids":["steps"]},
            "sources":{"type":"all_available"},"page":{"max_items":25,"max_bytes":65536,"cursor":null}
        },"all_pages":false});
        let query = rpc(address, &token, Some(&session), call(5,"healthmd_query",args.clone()));
        let peer_query = async {
            let mut channel = paired_channel(source_port, &peer, owner).await;
            let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected query"); };
            let DirectMessage::QueryRequest(Unlabeled { value }) = *message else { panic!("expected typed query"); };
            assert_eq!(value.query["operation"]["type"], "coverage");
            channel.send(&DirectMessage::QueryResponse(Unlabeled::from(DirectQueryResponse {
                request_id: value.request_id,
                response: json!({
                    "schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":null,
                    "coverage":{"status":"complete_empty","days_considered":0,"days_with_values":0,"missing":[]},
                    "sources":[],"evidence":[],"limitations":[]
                }),
            }))).await.unwrap();
        };
        let ((status, _, reply), ()) = tokio::join!(query, peer_query);
        assert_eq!(status, 200);
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(reply["result"]["structuredContent"]["schema"], "healthmd.query_response");

        if compare_queries {
            assert_eq!(timeout(Duration::from_secs(4), observations.recv()).await.unwrap(), Some(MetricChartComparison::Match));
        }
        if comparison || compare_queries {
            exercise_chart_comparison(address, &token, &foreign, &session, source_port, &peer,
                                      owner, &mut observations, compare_queries).await;
        }
        if compare_queries {
            exercise_query_result_comparison(address, &token, &session, source_port, &peer, owner, &mut observations).await;
        }

        let held = rpc(address, &token, Some(&session), call(6,"healthmd_query",args));
        let cancel_at_peer = async {
            let mut channel = paired_channel(source_port, &peer, owner).await;
            let SecurePayload::Message(message) = channel.receive().await.unwrap() else { panic!("expected held query"); };
            assert!(matches!(*message, DirectMessage::QueryRequest(_)));
            let notice = json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":6}});
            assert_eq!(rpc(address,&foreign,Some(&session),notice.clone()).await.0,403);
            assert_eq!(rpc(address,&token,Some(&session),notice).await.0,202);
            assert!(timeout(Duration::from_secs(4),channel.receive()).await.unwrap().is_err());
        };
        let ((status, _, reply),())=tokio::join!(held,cancel_at_peer);
        assert_eq!(status,200);
        assert!(reply["result"]["content"][0]["text"].as_str().unwrap().contains("healthmd_request_cancelled"));
        shutdown.cancel();
        running.await.unwrap().unwrap();
        #[cfg(windows)]
        assert!(std::fs::OpenOptions::new().write(true).open(&helper).is_ok());
        if comparison {
            assert!(observations.try_recv().is_err());
            println!("Two installed chart comparisons matched; Apps and the foreign caller emitted no observation");
        }
        if compare_queries {
            assert!(observations.try_recv().is_err());
            println!("Six installed OAuth typed query comparisons matched; foreign reads and cancellation emitted no observation");
        }
        println!("Signed readiness and typed query used the native encrypted peer; authenticated cancellation disconnected the held query");
    }).await.unwrap();
}
