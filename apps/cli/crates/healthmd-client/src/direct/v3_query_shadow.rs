#[cfg(test)]
use std::cell::Cell;
use std::{cell::RefCell, sync::Arc, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
#[cfg(test)]
use healthmd_protocol::{
    MAXIMUM_PACKET_BYTES,
    models::ExportRequest,
    transfer::{TransferNegotiation, request_fingerprint},
    wire::TransferCapabilities,
};
use healthmd_protocol::{
    encoding::{SwiftUuid, canonical_json},
    transfer::sha256_hex,
    wire::{
        DirectMessage, DirectQueryFailure, DirectQueryRequest, DirectQueryResponse,
        PeerCapabilities, PeerPlatform, Unlabeled,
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

#[cfg(test)]
pub(super) struct Shadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) request_verdict: Cell<Option<Verdict>>,
    pub(super) reply_verdict: Cell<Option<Verdict>>,
}

#[cfg(test)]
pub(super) struct ControlShadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) verdicts: RefCell<Vec<Verdict>>,
}

#[cfg(test)]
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
    if let Ok(installed) = INSTALLED_QUERY.try_with(Clone::clone)
        && installed.compare_hello
    {
        if let Some((frame, expected)) =
            hello_frames(local, peer, trusted_platform, extensions, enrolled)
        {
            replay(vec![frame], expected, Stage::Hello).await;
        } else {
            installed.report(Stage::Hello, Verdict::Unavailable);
        }
        return;
    }
    #[cfg(test)]
    {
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

#[cfg(test)]
pub(super) async fn compare_transfer(
    local: &TransferCapabilities,
    peer: &TransferCapabilities,
    negotiated: Option<TransferNegotiation>,
) {
    let Ok(runner) = TRANSFER_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if let Some(frame) = super::v1_negotiation::frame(local, peer) {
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

#[cfg(test)]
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

#[cfg(test)]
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

#[derive(Clone)]
pub(super) struct InstalledQuery {
    pub(super) runner: Arc<Runner>,
    #[cfg(unix)]
    pub(super) report: fn(&str, bool),
    #[cfg(windows)]
    pub(super) report: Arc<std::sync::Mutex<super::WindowsSettledResultFixture>>,
    pub(super) compare_hello: bool,
}

#[derive(Clone, Copy)]
enum Stage {
    Hello,
    Request,
    Reply,
}

impl InstalledQuery {
    fn report(&self, stage: Stage, verdict: Verdict) {
        #[cfg(unix)]
        {
            let stage = match stage {
                Stage::Hello => "hello",
                Stage::Request => "query request",
                Stage::Reply => "query reply",
            };
            (self.report)(stage, verdict == Verdict::Matched);
        }
        #[cfg(windows)]
        {
            use super::WindowsSettledResultRole as Role;

            let role = match stage {
                Stage::Hello => Role::DirectQueryHello,
                Stage::Request => Role::DirectQueryRequest,
                Stage::Reply => Role::DirectQueryReply,
            };
            let verdict = match verdict {
                Verdict::Matched => "match",
                Verdict::Mismatch => "mismatch",
                Verdict::Unavailable => "unavailable",
            };
            if let Ok(report) = self.report.lock() {
                report.report(role, verdict);
            }
        }
    }
}

tokio::task_local! {
    pub(super) static INSTALLED_QUERY: InstalledQuery;
}

fn active() -> bool {
    if INSTALLED_QUERY.try_with(|_| ()).is_ok() {
        return true;
    }
    #[cfg(test)]
    return REQUEST_SHADOW.try_with(|_| ()).is_ok();
    #[cfg(not(test))]
    false
}

pub(super) fn input(request: &DirectQueryRequest, peer: &PeerCapabilities) -> Option<Value> {
    if !active() {
        return None;
    }
    let query = canonical_json(&request.query).ok()?;
    Some(json!({
        "version": 1, "role": "direct_v3_query_request_compare",
        "requestId": request.request_id,
        "createdAt": request.created_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "detailLevel": request.detail_level, "query": STANDARD.encode(query),
        "peer": {"platform": peer.platform, "protocolVersions": peer.protocol_versions, "query": peer.query},
    }))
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
    let verdict = replay(vec![frame], expected, Stage::Request).await;
    #[cfg(test)]
    REQUEST_SHADOW
        .try_with(|shadow| {
            assert!(shadow.request_verdict.replace(Some(verdict)).is_none());
        })
        .ok();
    #[cfg(not(test))]
    let _ = verdict;
}

async fn replay(frames: Vec<Value>, expected: Value, stage: Stage) -> Verdict {
    if let Ok(installed) = INSTALLED_QUERY.try_with(Clone::clone) {
        let result = installed
            .runner
            .replay_synthetic_direct_control_frames(
                frames,
                Instant::now() + Duration::from_secs(15),
            )
            .await;
        let verdict = classify(result, &expected);
        installed.report(stage, verdict);
        return verdict;
    }
    #[cfg(test)]
    if let Ok(runner) = REQUEST_SHADOW.try_with(|shadow| shadow.runner.clone()) {
        return replay_with(runner, frames, expected).await;
    }
    Verdict::Unavailable
}

fn classify(result: Result<Value, ClientError>, expected: &Value) -> Verdict {
    match result {
        Ok(value) if value == *expected => Verdict::Matched,
        Ok(_) => Verdict::Mismatch,
        Err(_) => Verdict::Unavailable,
    }
}

#[cfg(test)]
pub(super) async fn replay_with(
    runner: Option<Arc<Runner>>,
    frames: Vec<Value>,
    expected: Value,
) -> Verdict {
    let deadline = Instant::now() + Duration::from_secs(30);
    if let Some(runner) = runner {
        classify(
            runner
                .replay_synthetic_direct_control_frames(frames, deadline)
                .await,
            &expected,
        )
    } else {
        Verdict::Unavailable
    }
}

pub(super) async fn receive(
    channel: &mut SecureChannel,
    remaining: Duration,
) -> (Result<DirectMessage, ClientError>, Option<Vec<u8>>) {
    if !active() {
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
    let verdict = replay(vec![frame, context], expected, Stage::Reply).await;
    #[cfg(test)]
    REQUEST_SHADOW
        .try_with(|shadow| {
            assert!(shadow.reply_verdict.replace(Some(verdict)).is_none());
        })
        .ok();
    #[cfg(not(test))]
    let _ = verdict;
}
