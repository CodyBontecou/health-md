use healthmd_protocol::{
    models::{ExportAccepted, ExportRequest, PeerBinding, TransferSession},
    transfer::request_fingerprint,
};
use serde_json::{Value, json};

use super::{
    v1_transfer_acceptance,
    v3_query_shadow::{ControlShadow, Verdict, replay_with},
};
use crate::ClientError;

#[derive(Clone, Copy)]
pub(super) enum ReceiverMode {
    Raw,
    File,
}

tokio::task_local! {
    pub(super) static SESSION_SHADOW: ControlShadow;
}

pub(super) async fn compare_before_journal(
    mode: ReceiverMode,
    request: &ExportRequest,
    accepted: Option<&ExportAccepted>,
    session: &TransferSession,
    peer: PeerBinding,
    history_version: Option<i32>,
    target: i64,
) {
    let Ok(runner) = SESSION_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let native =
        v1_transfer_acceptance(accepted, session, target).and_then(|accepted| match mode {
            ReceiverMode::Raw => crate::raw_receiver::validate_prepare(request, accepted, session),
            ReceiverMode::File => {
                crate::file_receiver::validate_file_session(request, accepted, session)
            }
        });
    let expected = match native {
        Ok(()) => "admitted",
        Err(ClientError::UnexpectedMessage) => "unexpected_message",
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        Err(_) => return,
    };
    let Ok(fingerprint) = request_fingerprint(request) else {
        return;
    };
    let mut request_value = json!({
        "jobID":request.job_id, "responseMode":request.response_mode,
        "dateSelection":request.date_selection, "fingerprint":fingerprint.sha256,
    });
    if let Some(profile) = request.raw_profile {
        request_value["rawProfile"] = json!(profile);
    }
    let frame = json!({
        "version":1, "role":"direct_v1_session_binding_compare",
        "input":{
            "mode":match mode { ReceiverMode::Raw => "raw", ReceiverMode::File => "file" },
            "request":request_value, "accepted":accepted.map(project_acceptance),
            "session":{"jobID":session.job_id,"peerBinding":session.peer_binding,
                "requestFingerprint":session.request_fingerprint,
                "partitionTargetBytes":session.partition_target_bytes.to_string()},
            "authenticatedPeer":peer, "historyVersion":history_version,
            "partitionTargetBytes":target.to_string(),
        },
        "calendar":project_calendar(accepted),
    });
    let verdict = replay_with(runner, vec![frame], json!({"verdict":expected})).await;
    SESSION_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}

fn project_acceptance(accepted: &ExportAccepted) -> Value {
    let mut value = json!({
        "jobID":accepted.job_id, "peerBinding":accepted.peer_binding,
        "resolvedDateIdentifiers":accepted.resolved_date_identifiers,
        "sourceDeviceName":accepted.source_device_name,
        "sourceTimeZoneIdentifier":accepted.source_time_zone_identifier,
    });
    if let Some(selection) = &accepted.resolved_canonical_selection {
        value["resolvedCanonicalSelection"] = json!({"metricIDs":selection.metric_ids});
    }
    if let Some(observation) = &accepted.history_observation {
        let mut history =
            serde_json::to_value(observation).expect("decoded observation must encode");
        history.as_object_mut().unwrap().retain(|field, _| {
            matches!(
                field.as_str(),
                "operation_id"
                    | "request_binding_sha256"
                    | "source_installation_id"
                    | "destination_installation_id"
                    | "time_zone_identifier"
                    | "range_semantics"
                    | "metric_ids"
                    | "requested_start"
                    | "requested_end"
                    | "all_available"
            )
        });
        value["historyObservation"] = history;
    }
    value
}

fn project_calendar(accepted: Option<&ExportAccepted>) -> Value {
    let zone = accepted.map(|value| value.source_time_zone_identifier.as_str());
    let timezone = zone.and_then(|value| value.parse::<chrono_tz::Tz>().ok());
    let mut dates = serde_json::Map::new();
    if let Some((observation, timezone)) = accepted
        .and_then(|value| value.history_observation.as_ref())
        .zip(timezone)
    {
        let fields = serde_json::to_value(observation).expect("decoded observation must encode");
        for key in ["requested_start", "requested_end"] {
            let instant = fields[key].as_str().unwrap();
            if let Ok(timestamp) = chrono::DateTime::parse_from_rfc3339(instant) {
                dates.insert(
                    instant.into(),
                    json!(
                        timestamp
                            .with_timezone(&timezone)
                            .format("%Y-%m-%d")
                            .to_string()
                    ),
                );
            }
        }
    }
    json!({"zone":zone,"recognized":timezone.is_some(),"ownerDates":dates})
}
