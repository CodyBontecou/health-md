use std::{
    cell::{Cell, RefCell},
    sync::Arc,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{
    MAXIMUM_PACKET_BYTES,
    encoding::{SwiftUuid, canonical_json},
    models::ExportRequest,
    transfer::{TransferNegotiation, request_fingerprint, sha256_hex},
    wire::{
        DirectMessage, DirectQueryFailure, DirectQueryRequest, DirectQueryResponse,
        PeerCapabilities, PeerPlatform, TransferCapabilities, Unlabeled,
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

pub(super) struct ControlShadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) verdicts: RefCell<Vec<Verdict>>,
}

tokio::task_local! {
    pub(super) static REQUEST_SHADOW: Shadow;
    pub(super) static HELLO_SHADOW: ControlShadow;
    pub(super) static TRANSFER_SHADOW: ControlShadow;
    pub(super) static EXPORT_WIRE_SHADOW: ControlShadow;
}

pub(super) async fn compare_hello(
    local: &PeerCapabilities,
    peer: &PeerCapabilities,
    trusted_platform: Option<PeerPlatform>,
    extensions: super::NegotiatedExportExtensions,
    enrolled: bool,
) {
    let Ok(runner) = HELLO_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if let Some((frame, expected)) =
        hello_frames(local, peer, trusted_platform, extensions, enrolled)
    {
        replay_with(runner, vec![frame], expected).await
    } else {
        Verdict::Unavailable
    };
    HELLO_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}

fn hello_frames(
    local: &PeerCapabilities,
    peer: &PeerCapabilities,
    trusted_platform: Option<PeerPlatform>,
    extensions: super::NegotiatedExportExtensions,
    enrolled: bool,
) -> Option<(Value, Value)> {
    let versions = &peer.protocol_versions;
    let history = peer.export_history_observation_versions.as_deref();
    let notes = peer.scoped_daily_note_versions.as_deref();
    if [Some(versions.as_slice()), history, notes]
        .into_iter()
        .flatten()
        .any(|offered| offered.len() > 32)
    {
        return None;
    }
    let wire = canonical_json(&DirectMessage::Hello(Unlabeled::from(local.clone()))).ok()?;
    Some((
        json!({
            "version":1, "role":"direct_cli_hello_compare",
            "installationId":local.installation_id, "trustedPlatform":trusted_platform,
            "peer":{"protocolVersions":versions, "exportHistoryObservationVersions":history,
                "scopedDailyNoteVersions":notes, "wake":peer.wake},
        }),
        json!({
            "wireBytes":wire.len(), "wireSha256":sha256_hex(&wire),
            "protocolVersion":local.negotiated_protocol_version(peer),
            "historyObservationVersion":extensions.history_observation_version,
            "scopedDailyNoteVersion":extensions.scoped_daily_note_version,
            "expectsWakeEnrollment":enrolled,
        }),
    ))
}

pub(super) async fn compare_transfer(
    local: &TransferCapabilities,
    peer: &TransferCapabilities,
    negotiated: Option<TransferNegotiation>,
) {
    let Ok(runner) = TRANSFER_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if [local, peer]
        .iter()
        .all(|offer| offer.protocol_versions.len() <= 32 && offer.binary_frame_versions.len() <= 32)
    {
        let frame = json!({
            "version":1, "role":"direct_v1_transfer_negotiation_compare",
            "local":transfer_offer(local), "peer":transfer_offer(peer),
        });
        let result = negotiated.map(|result| {
            json!({
                "protocolVersion":result.protocol_version,
                "binaryFrameVersion":result.binary_frame_version,
                "partitionTargetBytes":result.partition_target_bytes.to_string(),
                "maximumInFlightChunks":result.maximum_in_flight_chunks,
            })
        });
        replay_with(runner, vec![frame], json!({"negotiated":result})).await
    } else {
        Verdict::Unavailable
    };
    TRANSFER_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}

fn transfer_offer(offer: &TransferCapabilities) -> Value {
    json!({
        "protocolVersions":offer.protocol_versions,
        "binaryFrameVersions":offer.binary_frame_versions,
        "minimumPartitionBytes":offer.minimum_partition_bytes.to_string(),
        "preferredPartitionBytes":offer.preferred_partition_bytes.to_string(),
        "maximumPartitionBytes":offer.maximum_partition_bytes.to_string(),
        "maximumInFlightChunks":offer.maximum_in_flight_chunks,
    })
}

pub(crate) async fn observe_export_request(request: &ExportRequest, plaintext: &[u8]) {
    let Ok(runner) = EXPORT_WIRE_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if let Some((frame, expected)) = export_request_frames(request, plaintext) {
        replay_with(runner, vec![frame], expected).await
    } else {
        Verdict::Unavailable
    };
    EXPORT_WIRE_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}

fn export_request_frames(request: &ExportRequest, plaintext: &[u8]) -> Option<(Value, Value)> {
    if plaintext.len() > MAXIMUM_PACKET_BYTES {
        return None;
    }
    let body = canonical_json(request).ok()?;
    let fingerprint = request_fingerprint(request).ok()?;
    Some((
        json!({"version":1, "role":"direct_v1_export_request_wire_compare", "body":STANDARD.encode(body)}),
        json!({"fingerprint":fingerprint.sha256, "wireBytes":plaintext.len(), "wireSha256":sha256_hex(plaintext)}),
    ))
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
    let runner = REQUEST_SHADOW.with(|shadow| shadow.runner.clone());
    replay_with(runner, frames, expected).await
}

pub(super) async fn replay_with(
    runner: Option<Arc<Runner>>,
    frames: Vec<Value>,
    expected: Value,
) -> Verdict {
    let deadline = Instant::now() + Duration::from_secs(30);
    if let Some(runner) = runner {
        match runner
            .replay_synthetic_direct_control_frames(frames, deadline)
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
