//! Drive the installed qualification executable with an encrypted synthetic peer.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use chrono::{Timelike, Utc};
use healthmd_client::{
    secure_channel::SecurePayload,
    storage::{IdentityStore, StorageLayout},
    trust::{TrustState, TrustedClient},
};
use healthmd_operations::{QueryDetailLevel, query_invocation};
use healthmd_protocol::{
    crypto,
    encoding::SwiftUuid,
    transfer::sha256_hex,
    wire::{DirectMessage, DirectQueryResponse, PeerPlatform, Unlabeled},
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt as _, BufReader},
    net::TcpListener,
    process::Command,
    time::timeout,
};
use uuid::Uuid;

use super::synthetic_query_peer::paired_channel_with_wait;

fn frame(id: u32, method: &str, params: Value) -> String {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string()
}

fn query(id: u32, name: &str, arguments: Value) -> String {
    frame(id, "tools/call", json!({"name":name,"arguments":arguments}))
}

async fn send(input: &mut tokio::process::ChildStdin, frame: &str) {
    input.write_all(frame.as_bytes()).await.unwrap();
    input.write_all(b"\n").await.unwrap();
    input.flush().await.unwrap();
}

async fn read_line<T: tokio::io::AsyncBufRead + Unpin>(reader: &mut tokio::io::Lines<T>) -> String {
    timeout(Duration::from_secs(38), reader.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
}

async fn prepare(root: &Path) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let store = root.join("synthetic-store");
    // Reconnect re-encodes the trust state. Whole seconds survive the Apple date codec exactly.
    let now = Utc::now().with_nanosecond(0).unwrap();
    let identity = IdentityStore::new(StorageLayout { root: store })
        .load_or_create(now)
        .unwrap();
    let owner = identity.installation_id;
    let mut trust = TrustState::empty(owner);
    trust
        .save_client(TrustedClient {
            installation_id: SwiftUuid(Uuid::new_v4()),
            display_name: "Synthetic iPhone".into(),
            platform: Some(PeerPlatform::Ios),
            reconnect_secret: crypto::random_bytes::<32>().unwrap().to_vec(),
            paired_at: now,
            last_connected_at: now,
            wake: None,
        })
        .unwrap();
    let fixture = json!({"port":port,"trust":trust}).to_string();
    let decoded: Value = serde_json::from_str(&fixture).unwrap();
    let decoded_trust: TrustState = serde_json::from_value(decoded["trust"].clone()).unwrap();
    assert!(
        trust == decoded_trust,
        "synthetic trust changed during encoding"
    );
    fs::write(root.join("fixture.json"), fixture).unwrap();
}

async fn answer(
    port: u16,
    peer: &TrustedClient,
    owner: SwiftUuid,
    operation: &str,
    cursor: Value,
    receipt: Value,
) -> String {
    let mut channel = paired_channel_with_wait(port, peer, owner, Duration::from_secs(38)).await;
    let SecurePayload::Message(message) = channel.receive().await.unwrap() else {
        panic!("expected encrypted query");
    };
    let DirectMessage::QueryRequest(Unlabeled { value }) = *message else {
        panic!("expected native query request");
    };
    assert_eq!(value.query["operation"]["type"], operation);
    assert_eq!(value.query["page"]["cursor"], cursor);
    let wire = json!({"query":value.query,"detail":value.detail_level}).to_string();
    channel
        .send(&DirectMessage::QueryResponse(Unlabeled::from(
            DirectQueryResponse {
                request_id: value.request_id,
                response: receipt,
            },
        )))
        .await
        .unwrap();
    assert!(
        timeout(Duration::from_secs(5), channel.receive())
            .await
            .unwrap()
            .is_err()
    );
    sha256_hex(wire.as_bytes())
}

fn empty_page(next: Value) -> Value {
    json!({
        "schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":next,
        "coverage":{"status":"complete_empty","days_considered":0,"days_with_values":0,"missing":[]},
        "sources":[],"evidence":[],"limitations":[]
    })
}

struct QueryCase {
    tool: &'static str,
    arguments: Value,
    query: Value,
    detail: QueryDetailLevel,
}

fn expanded_query_cases() -> Vec<QueryCase> {
    macro_rules! frozen_query {
        ($tool:literal, $fixture:literal, $sha:literal, $detail:ident) => {{
            let bytes = include_str!(concat!(
                "../../../../../../packages/healthmd-typescript/tests/fixtures/private-ios-v3-",
                $fixture,
                "-native-v1.json"
            ));
            assert_eq!(sha256_hex(bytes.as_bytes()), $sha);
            let fixture: Value = serde_json::from_str(bytes).unwrap();
            let first = &fixture["cases"][0];
            QueryCase {
                tool: $tool,
                arguments: serde_json::from_str(first["arguments_utf8"].as_str().unwrap()).unwrap(),
                query: serde_json::from_str(first["query_json_utf8"].as_str().unwrap()).unwrap(),
                detail: QueryDetailLevel::$detail,
            }
        }};
    }

    let training = frozen_query!(
        "healthmd_training_evidence",
        "training-evidence",
        "1a700aae575d1d141217641b8a644dcd271351c8453e47cbe371c609886f4093",
        Summary
    );
    let packet = QueryCase {
        tool: "healthmd_evidence_packet",
        arguments: json!({"request":training.query,"detail_level":"lossless"}),
        query: training.query.clone(),
        detail: QueryDetailLevel::Lossless,
    };
    vec![
        frozen_query!(
            "healthmd_training_alignment",
            "training-alignment",
            "9e3ca4ce50aa352fc5c60019450e5d7e55c7fc97a36736f527a23b1d88aa8fa5",
            Lossless
        ),
        frozen_query!(
            "healthmd_workouts",
            "workouts",
            "29b581b504e6efe9af46741aed6eafcfd5548143eb57d5a256cdd4719b92fa46",
            Summary
        ),
        frozen_query!(
            "healthmd_coverage",
            "coverage",
            "67d0c6588aa6327ea1c16c5a83e9e19c37f61bb6934beb5c2a1717440d26bf79",
            Summary
        ),
        frozen_query!(
            "healthmd_compare_periods",
            "period-comparison",
            "f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be",
            Summary
        ),
        training,
        frozen_query!(
            "healthmd_query",
            "source-records",
            "37871f1a2b5b087d4abdccdae74f4c5339a58a578f74d6f6d16e3c02e4ff95c8",
            Lossless
        ),
        packet,
    ]
}

async fn assert_reports<T: tokio::io::AsyncBufRead + Unpin>(
    reports: &mut tokio::io::Lines<T>,
    plan: Option<&str>,
) {
    let presentation = "healthmd MCP query result shadow: match";
    let first = read_line(reports).await;
    if let Some(plan) = plan {
        let second = read_line(reports).await;
        assert!(
            (first == presentation && second == plan) || (second == presentation && first == plan),
            "unexpected planner and presentation reports: {first:?}, {second:?}"
        );
    } else {
        assert_eq!(first, presentation);
    }
}

#[tokio::test]
#[ignore = "requires a private installed executable, wrapper and pinned synthetic qualification configuration"]
async fn installed_commands_replay_successful_encrypted_peer_queries() {
    let root = PathBuf::from(std::env::var_os("HEALTHMD_MCP_ENCRYPTED_FIXTURE_ROOT").unwrap());
    let phase = std::env::var("HEALTHMD_MCP_ENCRYPTED_FIXTURE_PHASE").unwrap();
    if phase == "prepare" {
        prepare(&root).await;
        return;
    }
    assert!(matches!(
        phase.as_str(),
        "baseline" | "compare" | "plan" | "plan-fallback"
    ));
    let compare = phase != "baseline";
    let planned = matches!(phase.as_str(), "plan" | "plan-fallback");
    let plan_fallback = phase == "plan-fallback";
    let expanded = std::env::var("HEALTHMD_MCP_ENCRYPTED_FIXTURE_QUERY_MATRIX")
        .is_ok_and(|matrix| matrix == "expanded");
    let extra_cases = if expanded {
        expanded_query_cases()
    } else {
        Vec::new()
    };
    let accepted_plan = planned.then_some("healthmd MCP query plan: used");
    let info: Value =
        serde_json::from_slice(&fs::read(root.join("fixture.json")).unwrap()).unwrap();
    let port = u16::try_from(info["port"].as_u64().unwrap()).unwrap();
    let trust: TrustState = serde_json::from_value(info["trust"].clone()).unwrap();
    let peer = &trust.trusted_clients[0];
    let owner = trust.owner_installation_id;
    let fixture = include_str!(
        "../../../../../../packages/healthmd-typescript/tests/fixtures/private-ios-v3-metric-series-native-v1.json"
    );
    assert_eq!(
        sha256_hex(fixture.as_bytes()),
        "edef35052b4d9e7126eb94aa9f03051d66a24a670096b24584f5024dfe94b7a7"
    );
    let chart_fixture: Value = serde_json::from_str(fixture).unwrap();
    let chart_fixture = &chart_fixture["cases"][0];
    let chart: Value =
        serde_json::from_str(chart_fixture["response_json_utf8"].as_str().unwrap()).unwrap();
    let chart_args: Value =
        serde_json::from_str(chart_fixture["arguments_utf8"].as_str().unwrap()).unwrap();
    let mut transcripts = Vec::new();
    let argument_pin = |request: &str| {
        let frame: Value = serde_json::from_str(request).unwrap();
        let arguments = &frame["params"]["arguments"];
        let operation = frame["params"]["name"].as_str().unwrap();
        let invocation = query_invocation(operation, arguments).unwrap();
        let detail = match invocation.detail_level {
            QueryDetailLevel::Summary => "summary",
            QueryDetailLevel::Lossless => "lossless",
        };
        let wire =
            json!({"query":invocation.query,"detailLevel":detail,"allPages":invocation.all_pages});
        json!({"operation":operation,"arguments_sha256":sha256_hex(arguments.to_string().as_bytes()),
               "invocation_sha256":sha256_hex(wire.to_string().as_bytes())})
    };

    let port_arg = port.to_string();
    for apps in [false, true] {
        for (program, profile, args) in [
            (
                "healthmd",
                "LocalDirect",
                vec![
                    "--port",
                    &port_arg,
                    "mcp",
                    "serve",
                    "--timeout-seconds",
                    "7",
                ],
            ),
            (
                "healthmd",
                "LocalReadOnly",
                vec![
                    "--port",
                    &port_arg,
                    "mcp",
                    "serve-read-only",
                    "--timeout-seconds",
                    "7",
                ],
            ),
            (
                "healthmd-mcp",
                "LocalDirect",
                vec!["--port", &port_arg, "--timeout-seconds", "7"],
            ),
        ] {
            if plan_fallback && !(apps && profile == "LocalReadOnly") {
                continue;
            }
            let mut process = Command::new(root.join("synthetic-bin").join(program))
                .args(args)
                .env_clear()
                .env("PATH", "/usr/bin:/bin")
                .env("HOME", &root)
                .env("TMPDIR", &root)
                .env("HEALTHMD_CLI_DATA_DIR", root.join("synthetic-store"))
                .env("HEALTHMD_WAKE_TIMEOUT", "0")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let mut input = process.stdin.take().unwrap();
            let mut output = BufReader::new(process.stdout.take().unwrap()).lines();
            let mut reports = BufReader::new(process.stderr.take().unwrap()).lines();
            let capabilities = if apps {
                json!({"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}})
            } else {
                json!({})
            };
            send(
                &mut input,
                &frame(
                    1,
                    "initialize",
                    json!({
                        "capabilities":capabilities,"protocolVersion":"2025-11-25"
                    }),
                ),
            )
            .await;
            let init = read_line(&mut output).await;
            let result: Value = serde_json::from_str(&init).unwrap();
            assert_eq!(
                result.pointer("/result/capabilities/extensions").is_some(),
                apps
            );

            let chart_frame = query(2, "healthmd_metric_chart", chart_args.clone());
            send(&mut input, &chart_frame).await;
            let chart_wire = answer(
                port,
                peer,
                owner,
                "metric_series",
                Value::Null,
                chart.clone(),
            )
            .await;
            let chart_reply = read_line(&mut output).await;
            let reply: Value = serde_json::from_str(&chart_reply).unwrap();
            assert_eq!(reply["result"]["isError"], false);
            assert_eq!(reply["result"]["content"][0]["text"], chart.to_string());
            assert_eq!(
                reply["result"]["content"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|block| block["type"] == "image")
                    .count(),
                usize::from(!apps)
            );
            assert_eq!(
                reply["result"].get("structuredContent"),
                apps.then_some(&chart)
            );
            if compare {
                assert_reports(&mut reports, accepted_plan).await;
            }

            let sleep_frame = query(
                3,
                "healthmd_sleep_sessions",
                json!({"dates":{"type":"all_available"},"all_pages":true}),
            );
            send(&mut input, &sleep_frame).await;
            let cursor = json!("synthetic-next");
            let sleep_first_wire = answer(
                port,
                peer,
                owner,
                "sleep_session_listing",
                Value::Null,
                empty_page(cursor.clone()),
            )
            .await;
            let sleep_second_wire = answer(
                port,
                peer,
                owner,
                "sleep_session_listing",
                cursor,
                empty_page(Value::Null),
            )
            .await;
            let sleep_reply = read_line(&mut output).await;
            let reply: Value = serde_json::from_str(&sleep_reply).unwrap();
            let grouped: Value =
                serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(reply["result"]["isError"], false);
            assert_eq!(grouped["pages"].as_array().unwrap().len(), 2);
            assert_eq!(
                reply["result"].get("structuredContent"),
                apps.then_some(&grouped)
            );
            if compare {
                let expected = if plan_fallback {
                    Some("healthmd MCP query plan: native fallback")
                } else {
                    accepted_plan
                };
                assert_reports(&mut reports, expected).await;
            }
            let mut witnesses = vec![
                json!({"request":chart_frame,"reply":chart_reply,"peer_wire_sha256":[chart_wire],"plan":argument_pin(&chart_frame)}),
                json!({"request":sleep_frame,"reply":sleep_reply,"peer_wire_sha256":[sleep_first_wire,sleep_second_wire],"plan":argument_pin(&sleep_frame)}),
            ];
            let expanded_session = program == "healthmd"
                && ((apps && profile == "LocalDirect") || (!apps && profile == "LocalReadOnly"));
            if expanded_session {
                for (index, case) in extra_cases.iter().enumerate() {
                    let invocation = query_invocation(case.tool, &case.arguments).unwrap();
                    assert_eq!(invocation.query, case.query, "{}", case.tool);
                    assert_eq!(invocation.detail_level, case.detail, "{}", case.tool);
                    assert!(!invocation.all_pages, "{}", case.tool);
                    let id = 4 + u32::try_from(index).unwrap();
                    let request = query(id, case.tool, case.arguments.clone());
                    let receipt = empty_page(Value::Null);
                    send(&mut input, &request).await;
                    let wire = answer(
                        port,
                        peer,
                        owner,
                        case.query["operation"]["type"].as_str().unwrap(),
                        Value::Null,
                        receipt.clone(),
                    )
                    .await;
                    let reply = read_line(&mut output).await;
                    let result: Value = serde_json::from_str(&reply).unwrap();
                    assert_eq!(result["id"], id);
                    assert_eq!(result["result"]["isError"], false, "{}", case.tool);
                    assert_eq!(
                        result["result"]["content"],
                        json!([
                            {"type":"text","text":receipt.to_string()},
                            {"type":"text","text":"History: legacy/unassessed. Completed capture and empty results do not prove full history."}
                        ]),
                        "{}",
                        case.tool
                    );
                    assert_eq!(
                        result["result"].get("structuredContent"),
                        apps.then_some(&receipt)
                    );
                    if compare {
                        assert_reports(&mut reports, accepted_plan).await;
                    }
                    witnesses.push(json!({
                        "request":request,"reply":reply,"peer_wire_sha256":[wire],
                        "plan":argument_pin(&request)
                    }));
                }
            }
            drop(input);
            assert!(
                timeout(Duration::from_secs(10), process.wait())
                    .await
                    .unwrap()
                    .unwrap()
                    .success()
            );
            assert!(output.next_line().await.unwrap().is_none());
            assert!(reports.next_line().await.unwrap().is_none());
            transcripts.push(json!({
                "program":program,"profile":profile,"apps":apps,"initialize":init,
                "witnesses":witnesses,
            }));
            println!("{phase} {program} {profile} Apps={apps} passed");
        }
    }
    let captured = json!(transcripts);
    if compare {
        let native: Value =
            serde_json::from_slice(&fs::read(root.join("baseline.json")).unwrap()).unwrap();
        if plan_fallback {
            let expected = native
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["profile"] == "LocalReadOnly" && row["apps"] == true)
                .unwrap();
            assert!(
                captured == json!([expected]),
                "fallback changed the native encrypted transcript"
            );
            println!(
                "A crossed TypeScript plan pin fell back to the identical native encrypted query."
            );
        } else {
            assert!(
                captured == native,
                "comparison changed the native encrypted transcript"
            );
            if expanded {
                let matches = 12 + extra_cases.len() * 2;
                println!("{matches} installed encrypted queries matched the exact native replies.");
                if planned {
                    println!(
                        "{matches} verified TypeScript plans drove the native encrypted queries."
                    );
                }
            } else {
                println!(
                    "Twelve installed encrypted queries matched and preserved the exact native replies."
                );
                if planned {
                    println!(
                        "Twelve verified TypeScript plans drove the native encrypted queries."
                    );
                }
            }
        }
    } else {
        fs::write(
            root.join("baseline.json"),
            serde_json::to_vec(&captured).unwrap(),
        )
        .unwrap();
    }
}
