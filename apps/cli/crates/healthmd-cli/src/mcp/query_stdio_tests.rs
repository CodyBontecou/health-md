use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

use async_trait::async_trait;
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader, duplex},
    time::timeout,
};

use super::*;
use crate::mcp_export_shadow::{ResultComparison, observe_stdio, tests::pinned_installation};

#[path = "metadata_stdio_tests.rs"]
mod metadata_stdio_tests;

struct Fixture {
    calls: AtomicUsize,
    chart: Value,
}

impl Fixture {
    fn new() -> Self {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../../../packages/healthmd-typescript/tests/fixtures/private-ios-v3-metric-series-native-v1.json"
        )).unwrap();
        Self {
            calls: AtomicUsize::new(0),
            chart: serde_json::from_str(cases["cases"][0]["response_json_utf8"].as_str().unwrap())
                .unwrap(),
        }
    }
}

#[async_trait]
impl HealthDataBackend for Fixture {
    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            source_kind: "synthetic_fixture".into(),
            transport: "in_process".into(),
            supports_queries: true,
            supports_local_file_exports: false,
            requires_foreground_source: false,
            instructions: "Synthetic fixture".into(),
        }
    }

    async fn readiness(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!()
    }

    async fn doctor(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!()
    }

    async fn query_page(
        &self,
        _: &CallContext,
        request: QueryPageRequest,
    ) -> Result<Value, BackendError> {
        let call = self.calls.fetch_add(1, Ordering::Relaxed);
        match request
            .query
            .pointer("/operation/type")
            .and_then(Value::as_str)
        {
            Some("metric_series") => Ok(self.chart.clone()),
            Some("sleep_session_listing") if call == 1 => Ok(json!({
                "schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":"synthetic-next"
            })),
            Some("sleep_session_listing") => Ok(json!({
                "schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":null
            })),
            Some("workout_listing") => Err(BackendError::new(
                "synthetic_unavailable",
                "Synthetic source unavailable",
            )),
            Some("coverage") => Err(BackendError::new(
                "healthmd_request_cancelled",
                "Synthetic query cancelled",
            )),
            Some("workout_sleep_alignment") => Ok(json!({"synthetic":"opaque legacy reply"})),
            operation => panic!("unexpected synthetic query: {operation:?}"),
        }
    }
}

#[tokio::test]
async fn frozen_comparison_admits_only_the_pinned_wire_pair_and_apps_mode() {
    let plain = r#"{"jsonrpc":"2.0","id":7,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#;
    let apps = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}}}}"#;
    let query = |id| {
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{
            "name":"healthmd_workouts","arguments":{"dates":{"type":"all_available"}}
        }})
        .to_string()
    };
    let good = query(2);
    let crossed = query(3);
    let alternate_spelling = query(4);
    let crossed_apps = query(6);
    let baseline = stdio_dispatcher(Arc::new(Fixture::new()), StdioSurface::ReadOnly);
    baseline
        .handle(plain, CancellationToken::new())
        .await
        .unwrap();
    let expected = baseline
        .handle(&good, CancellationToken::new())
        .await
        .unwrap();
    let reply_for = |frame| baseline.handle(frame, CancellationToken::new());
    let expected_spelling = reply_for(&alternate_spelling).await.unwrap();
    let expected_apps = reply_for(&crossed_apps).await.unwrap();
    let pin = |value: &str| -> &'static str { data_backend::sha256_hex(value.as_bytes()).leak() };
    let witnesses = Vec::leak(vec![
        FrozenQueryResult {
            apps: false,
            request_sha256: pin(&good),
            reply_sha256: pin(&expected),
        },
        FrozenQueryResult {
            apps: false,
            request_sha256: pin(&crossed),
            reply_sha256: pin(&expected),
        },
        FrozenQueryResult {
            apps: false,
            request_sha256: pin(&alternate_spelling),
            reply_sha256: pin(&expected_spelling),
        },
        FrozenQueryResult {
            apps: false,
            request_sha256: pin(&crossed_apps),
            reply_sha256: pin(&expected_apps),
        },
    ]);
    let (input, lines) = mpsc::channel(4);
    let (producer, consumer) = duplex(32);
    let (sender, mut reports) = mpsc::channel(4);
    let server = tokio::spawn(dispatch_stdio(
        stdio_dispatcher(Arc::new(Fixture::new()), StdioSurface::ReadOnly),
        lines,
        producer,
        None,
        None,
        Some(StdioResultObserver {
            kind: StdioResultKind::Query,
            sender,
            witnesses: Some(witnesses),
        }),
    ));
    let mut responses = BufReader::new(consumer).lines();
    for frame in [
        apps.to_owned(),
        crossed_apps,
        plain.to_owned(),
        crossed,
        format!(" {alternate_spelling}"),
        good,
        r#"{"jsonrpc":"2.0","id":8,"method":"ping"}"#.to_owned(),
    ] {
        input
            .send(StdioLine {
                bytes: frame.into_bytes(),
                complete: true,
            })
            .await
            .unwrap();
        responses.next_line().await.unwrap().unwrap();
    }
    drop(input);
    server.await.unwrap();
    assert_eq!(reports.recv().await.unwrap().response, expected);
    assert!(reports.recv().await.is_none());
}

#[tokio::test]
#[ignore = "requires a pinned private installed preview"]
async fn sealed_query_comparison_follows_identical_local_stdio_deliveries() {
    exercise_sealed_query_comparison(StdioSurface::LocalDirect).await;
    println!("Ten sealed query observations matched native stdio deliveries.");
}

#[tokio::test]
#[ignore = "requires a pinned private installed preview"]
async fn sealed_read_only_query_comparison_preserves_native_admission_and_delivery() {
    exercise_sealed_query_comparison(StdioSurface::ReadOnly).await;
    println!(
        "Ten sealed LocalReadOnly query observations matched; the 13-tool profile refused pairing and export calls."
    );
}

async fn exercise_sealed_query_comparison(surface: StdioSurface) {
    for apps in [false, true] {
        let backend = Arc::new(Fixture::new());
        let dispatcher = stdio_dispatcher(backend.clone(), surface);
        let baseline = stdio_dispatcher(Arc::new(Fixture::new()), surface);
        let (input, lines) = mpsc::channel(4);
        let (producer, consumer) = duplex(32);
        let mut responses = BufReader::new(consumer).lines();
        let (statuses, mut reports) = mpsc::channel(1);
        let serve = observe_stdio(
            pinned_installation(),
            StdioResultKind::Query,
            None,
            statuses,
            |observer| dispatch_stdio(dispatcher, lines, producer, None, None, Some(observer)),
        );
        let client = async {
            let capabilities = if apps {
                json!({"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}})
            } else {
                json!({})
            };
            let dates = json!({"type":"all_available"});
            for (id, (method, params, observed)) in [
                ("initialize", json!({"protocolVersion":"2025-11-25","capabilities":capabilities}), false),
                ("tools/call", json!({"name":"healthmd_metric_chart","arguments":{
                    "dates":dates,"metrics":{"type":"explicit","metric_ids":["steps"]}
                }}), true),
                ("tools/call", json!({"name":"healthmd_sleep_sessions","arguments":{"dates":dates,"all_pages":true}}), true),
                ("tools/call", json!({"name":"healthmd_workouts","arguments":{"dates":dates}}), true),
                ("tools/call", json!({"name":"healthmd_query","arguments":{}}), false),
                ("tools/call", json!({"name":"healthmd_data_records","arguments":{}}), false),
                ("tools/call", json!({"name":"healthmd_export_job_status","arguments":
                    if surface == StdioSurface::ReadOnly {
                        json!({"job_id":"00000000-0000-4000-8000-000000000001"})
                    } else { json!({}) }
                }), false),
                ("tools/list", json!({}), false),
                ("tools/call", json!({"name":"healthmd_coverage","arguments":{
                    "dates":dates,"metrics":{"type":"explicit","metric_ids":["steps"]}
                }}), true),
                ("tools/call", json!({"name":"healthmd_training_alignment","arguments":{"dates":dates}}), true),
            ].into_iter().enumerate() {
                let frame = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
                let expected = baseline.handle(&frame, CancellationToken::new()).await.unwrap();
                input.send(StdioLine { bytes: frame.into_bytes(), complete: true }).await.unwrap();
                let wire = responses.next_line().await.unwrap().unwrap();
                assert_eq!(wire, expected);
                let reply: Value = serde_json::from_str(&wire).unwrap();
                if observed {
                    let result = &reply["result"];
                    assert_eq!(result["isError"], matches!(id, 3 | 8));
                    if id == 1 {
                        assert_eq!(result.get("structuredContent").is_some(), apps);
                        assert_eq!(result["content"][1]["type"] == "image", !apps);
                    }
                    if id == 2 {
                        let page: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
                        assert_eq!(page["pages"].as_array().unwrap().len(), 2);
                    }
                    if id == 8 || id == 9 {
                        let receipt: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
                        if id == 8 {
                            assert_eq!(receipt["operation_outcome"], "cancelled");
                        } else {
                            assert_eq!(receipt, json!({"synthetic":"opaque legacy reply"}));
                        }
                    }
                    assert_eq!(reports.recv().await, Some(ResultComparison::Match), "request {id}, Apps {apps}");
                } else {
                    assert!(reports.try_recv().is_err());
                    if surface == StdioSurface::ReadOnly && id == 6 {
                        assert_eq!(reply["error"]["code"], -32602);
                    }
                    if surface == StdioSurface::ReadOnly && id == 7 {
                        let tools = reply["result"]["tools"].as_array().unwrap();
                        assert_eq!(tools.len(), 13);
                        assert!(tools.iter().all(|tool| {
                            let name = tool["name"].as_str().unwrap();
                            !name.contains("pairing") && !name.contains("export") && !name.contains("artifact")
                        }));
                    }
                }
            }
            if surface == StdioSurface::ReadOnly {
                let frame = r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"healthmd_pairing_start","arguments":{}}}"#;
                let expected = baseline
                    .handle(frame, CancellationToken::new())
                    .await
                    .unwrap();
                input
                    .send(StdioLine {
                        bytes: frame.as_bytes().to_vec(),
                        complete: true,
                    })
                    .await
                    .unwrap();
                let wire = responses.next_line().await.unwrap().unwrap();
                assert_eq!(wire, expected);
                let reply: Value = serde_json::from_str(&wire).unwrap();
                assert_eq!(reply["error"]["code"], -32602);
                assert!(reports.try_recv().is_err());
            }
            drop(input);
        };
        timeout(Duration::from_secs(65), async {
            tokio::join!(serve, client);
        })
        .await
        .unwrap();
        assert_eq!(backend.calls.load(Ordering::Relaxed), 6);
    }
}
