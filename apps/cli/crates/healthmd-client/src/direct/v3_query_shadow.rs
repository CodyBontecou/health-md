use std::{
    cell::{Cell, RefCell},
    sync::Arc,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{
    encoding::{SwiftUuid, canonical_json},
    transfer::sha256_hex,
    wire::{
        DirectMessage, DirectQueryFailure, DirectQueryRequest, DirectQueryResponse,
        PeerCapabilities, Unlabeled,
    },
};
use serde_json::{Value, json};
use tokio::time::Instant;
use uuid::Uuid;

use crate::{
    ClientError,
    secure_channel::{OBSERVED_V1_PLAINTEXT, SecureChannel},
};

#[cfg(unix)]
pub(super) type Runner = super::PrivateAndroidRunner;
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) type Runner = super::PrivateExportResultRunner;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Verdict {
    Matched,
    Mismatch,
    Unavailable,
}

pub(super) struct Shadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) request_verdict: Cell<Option<Verdict>>,
    pub(super) reply_verdict: Cell<Option<Verdict>>,
}

tokio::task_local! {
    pub(super) static REQUEST_SHADOW: Shadow;
}

pub(super) fn input(request: &DirectQueryRequest, peer: &PeerCapabilities) -> Option<Value> {
    REQUEST_SHADOW
        .try_with(|_| {
            let query = canonical_json(&request.query).ok()?;
            Some(json!({
                "version": 1, "role": "direct_v3_query_request_compare",
                "requestId": request.request_id,
                "createdAt": request.created_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
                "detailLevel": request.detail_level, "query": STANDARD.encode(query),
                "peer": {"platform": peer.platform, "protocolVersions": peer.protocol_versions, "query": peer.query},
            }))
        })
        .ok()
        .flatten()
}

pub(super) async fn compare(
    frame: Value,
    request: &DirectQueryRequest,
    result: &Result<(usize, usize), ClientError>,
) {
    let expected = match result {
        Ok((maximum_items, maximum_bytes)) => {
            let message = DirectMessage::QueryRequest(Unlabeled::from(request.clone()));
            let Ok(wire) = canonical_json(&message) else {
                return;
            };
            json!({
                "admitted": true, "maximumItems": maximum_items, "maximumBytes": maximum_bytes,
                "wireBytes": wire.len(), "wireSha256": sha256_hex(&wire),
            })
        }
        Err(_) => json!({"admitted": false}),
    };
    let verdict = replay(vec![frame], expected).await;
    REQUEST_SHADOW.with(|shadow| {
        assert!(shadow.request_verdict.replace(Some(verdict)).is_none());
    });
}

async fn replay(frames: Vec<Value>, expected: Value) -> Verdict {
    let deadline = Instant::now() + Duration::from_secs(30);
    let runner = REQUEST_SHADOW.with(|shadow| shadow.runner.clone());
    if let Some(runner) = runner {
        match runner
            .replay_synthetic_v3_query_frames(frames, deadline)
            .await
        {
            Ok(value) if value == expected => Verdict::Matched,
            Ok(_) => Verdict::Mismatch,
            Err(_) => Verdict::Unavailable,
        }
    } else {
        Verdict::Unavailable
    }
}

pub(super) async fn receive(
    channel: &mut SecureChannel,
    remaining: Duration,
) -> (Result<DirectMessage, ClientError>, Option<Vec<u8>>) {
    if REQUEST_SHADOW.try_with(|_| ()).is_err() {
        return (super::receive_message(channel, remaining).await, None);
    }
    OBSERVED_V1_PLAINTEXT
        .scope(RefCell::new(None), async {
            let result = super::receive_message(channel, remaining).await;
            (result, OBSERVED_V1_PLAINTEXT.with(RefCell::take))
        })
        .await
}

pub(super) fn page_verdict(
    value: &DirectQueryResponse,
    validation: &Result<usize, ClientError>,
    history_valid: bool,
) -> Value {
    validation.as_ref().map_or_else(
        |_| malformed(),
        |bytes| {
            let items = value.response["items"].as_array().map_or(0, Vec::len)
                + value.response["packet"]["facts"]
                    .as_array()
                    .map_or(0, Vec::len);
            json!({"status":"bounded_page","items":items,"responseBytes":bytes,"historyValid":history_valid})
        },
    )
}

pub(super) fn rejection_verdict(
    value: &DirectQueryFailure,
    validation: &Result<(), ClientError>,
) -> Value {
    validation.as_ref().map_or_else(
        |_| malformed(),
        |()| json!({"status":"rejected","code":value.code,"retryable":value.retryable}),
    )
}

pub(super) fn malformed() -> Value {
    json!({"status":"malformed"})
}

pub(super) struct HistoryBinding<'a> {
    pub(super) query: &'a Value,
    pub(super) trusted_peer: Uuid,
    pub(super) source: Uuid,
}

pub(super) async fn compare_reply(
    wire: Vec<u8>,
    request_id: SwiftUuid,
    maximum_items: usize,
    maximum_bytes: usize,
    expected: Value,
    history: &HistoryBinding<'_>,
) {
    let frame = json!({
        "version":2,"role":"direct_v3_query_reply_compare",
        "requestId":request_id,"maximumItems":maximum_items,"maximumBytes":maximum_bytes,
        "wire":STANDARD.encode(wire)
    });
    let query = canonical_json(history.query).expect("synthetic query must encode");
    let context = json!({
        "query": STANDARD.encode(query), "trustedPeer": SwiftUuid(history.trusted_peer), "source": SwiftUuid(history.source),
    });
    let verdict = replay(vec![frame, context], expected).await;
    REQUEST_SHADOW.with(|shadow| {
        assert!(shadow.reply_verdict.replace(Some(verdict)).is_none());
    });
}
