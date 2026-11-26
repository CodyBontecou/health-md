use std::{cell::Cell, sync::Arc, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{
    encoding::canonical_json,
    transfer::sha256_hex,
    wire::{DirectMessage, DirectQueryRequest, PeerCapabilities, Unlabeled},
};
use serde_json::{Value, json};
use tokio::time::Instant;

use crate::ClientError;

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
    pub(super) verdict: Cell<Option<Verdict>>,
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
    let deadline = Instant::now() + Duration::from_secs(30);
    let runner = REQUEST_SHADOW.with(|shadow| shadow.runner.clone());
    let verdict = if let Some(runner) = runner {
        match runner
            .replay_synthetic_v3_query_request(frame, deadline)
            .await
        {
            Ok(value) if value == expected => Verdict::Matched,
            Ok(_) => Verdict::Mismatch,
            Err(_) => Verdict::Unavailable,
        }
    } else {
        Verdict::Unavailable
    };
    REQUEST_SHADOW.with(|shadow| {
        assert!(shadow.verdict.replace(Some(verdict)).is_none());
    });
}
