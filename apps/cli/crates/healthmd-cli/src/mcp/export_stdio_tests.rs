use std::{path::Path, sync::atomic::Ordering, time::Duration};
use tokio::io::{AsyncBufReadExt, BufReader, duplex};
use tokio::time::timeout;

use super::*;
use crate::mcp_export_shadow::{ExportResultComparison, observe_stdio, tests::Fixture};

const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}}}}"#;

fn export(id: u32) -> String {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{
        "name":"healthmd_export_job_status","arguments":{"job_id":"00000000-0000-4000-8000-000000000001"}
    }}).to_string()
}

async fn send(lines: &mpsc::Sender<StdioLine>, frame: &str) {
    lines
        .send(StdioLine {
            bytes: frame.as_bytes().to_vec(),
            complete: true,
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn export_observation_follows_flush_and_never_waits_for_queue_capacity() {
    let backend = Arc::new(Fixture::default());
    let dispatcher = stdio_dispatcher(backend.clone(), StdioSurface::LocalDirect);
    let (input, lines) = mpsc::channel(4);
    let (producer, consumer) = duplex(1);
    let mut responses = BufReader::new(consumer).lines();
    let (send_comparison, mut comparisons) = mpsc::channel(1);
    let server = tokio::spawn(dispatch_stdio(
        dispatcher,
        lines,
        producer,
        None,
        None,
        Some(send_comparison),
    ));
    send(&input, INIT).await;
    responses.next_line().await.unwrap().unwrap();
    send(&input, &export(2)).await;
    // The first output byte can be written, but the one-byte pipe cannot flush a reply.
    assert_eq!(responses.get_mut().fill_buf().await.unwrap().len(), 1);
    assert!(comparisons.try_recv().is_err());
    let first = responses.next_line().await.unwrap().unwrap();
    send(&input, &export(3)).await;
    let second = responses.next_line().await.unwrap().unwrap();
    let parsed: Value = serde_json::from_str(&second).unwrap();
    assert_eq!(parsed["id"], 3);
    send(&input, r#"{"jsonrpc":"2.0","id":4,"method":"ping"}"#).await;
    responses.next_line().await.unwrap().unwrap();
    let observation = comparisons.recv().await.unwrap();
    assert_eq!(observation.operation, "healthmd_export_job_status");
    assert!(observation.apps);
    assert_eq!(observation.response, first);
    assert!(comparisons.try_recv().is_err());
    drop(input);
    server.await.unwrap();
    assert_eq!(backend.0.load(Ordering::Relaxed), 2);
}

#[tokio::test]
#[ignore = "requires a pinned private installed preview"]
async fn sealed_export_comparison_follows_identical_local_stdio_deliveries() {
    let bundle = std::env::var_os("HEALTHMD_TEST_MCP_EXPORT_BUNDLE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_MCP_EXPORT_MANIFEST").unwrap();
    let installation = healthmd_client::direct::PrivateAgentDataRunner::from_installed_bundle(
        Path::new(&bundle),
        &pin,
    )
    .unwrap();
    let backend = Arc::new(Fixture::default());
    let dispatcher = stdio_dispatcher(backend.clone(), StdioSurface::LocalDirect);
    let baseline = stdio_dispatcher(Arc::new(Fixture::default()), StdioSurface::LocalDirect);
    let (input, lines) = mpsc::channel(4);
    let (producer, consumer) = duplex(32);
    let mut responses = BufReader::new(consumer).lines();
    let (statuses, mut reports) = mpsc::channel(2);
    let serve = observe_stdio(installation, statuses, |sender| {
        dispatch_stdio(dispatcher, lines, producer, None, None, Some(sender))
    });
    let client = async {
        for frame in [INIT.to_owned(), export(2)] {
            let expected = baseline
                .handle(&frame, CancellationToken::new())
                .await
                .unwrap();
            send(&input, &frame).await;
            assert_eq!(responses.next_line().await.unwrap().unwrap(), expected);
        }
        assert_eq!(reports.recv().await, Some(ExportResultComparison::Match));
        drop(input);
    };
    timeout(Duration::from_secs(45), async {
        tokio::join!(serve, client);
    })
    .await
    .unwrap();
    assert_eq!(backend.0.load(Ordering::Relaxed), 1);
    println!("Sealed export observation matched a byte-identical native stdio delivery.");
}
