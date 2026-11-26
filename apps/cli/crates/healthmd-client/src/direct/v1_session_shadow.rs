use healthmd_protocol::{
    models::{ExportAccepted, ExportRequest, PeerBinding, TransferSession},
    transfer::request_fingerprint,
};
use serde_json::{Value, json};

use super::{v1_transfer_acceptance, validate_v1_export_acceptance};
use crate::ClientError;

#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, replay_with};

#[derive(Clone, Copy)]
pub(super) enum ReceiverMode {
    Raw,
    File,
}

#[derive(Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum SessionVerdict {
    Admitted,
    UnexpectedMessage,
    InvalidTransfer,
}

#[cfg(unix)]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SessionReply {
    pub(super) verdict: SessionVerdict,
}

impl SessionVerdict {
    fn from_native(result: &Result<(), ClientError>) -> Option<Self> {
        match result {
            Ok(()) => Some(Self::Admitted),
            Err(ClientError::UnexpectedMessage) => Some(Self::UnexpectedMessage),
            Err(ClientError::InvalidTransfer(_)) => Some(Self::InvalidTransfer),
            Err(_) => None,
        }
    }
}

pub(super) struct SessionBinding<'a> {
    pub(super) mode: ReceiverMode,
    pub(super) request: &'a ExportRequest,
    pub(super) accepted: Option<&'a ExportAccepted>,
    pub(super) session: &'a TransferSession,
    pub(super) peer: PeerBinding,
    pub(super) history_version: Option<i32>,
    pub(super) target: i64,
}

impl SessionBinding<'_> {
    fn check_native(&self) -> Result<(), ClientError> {
        if let Some(accepted) = self.accepted {
            validate_v1_export_acceptance(
                self.request,
                accepted,
                &self.peer,
                self.history_version,
            )?;
        }
        let accepted = v1_transfer_acceptance(self.accepted, self.session, self.target)?;
        match self.mode {
            ReceiverMode::Raw => {
                crate::raw_receiver::validate_prepare(self.request, accepted, self.session)
            }
            ReceiverMode::File => {
                crate::file_receiver::validate_file_session(self.request, accepted, self.session)
            }
        }
    }

    #[cfg(unix)]
    pub(super) async fn select(
        &self,
        runner: &super::PrivateAndroidRunner,
        deadline: tokio::time::Instant,
        report: fn(bool),
    ) -> Result<(), ClientError> {
        let native = self.check_native();
        let candidate = match self.frame() {
            Some(frame) => runner.v1_session_candidate(frame, deadline).await,
            None => None,
        };
        let matched = candidate.is_some() && candidate == SessionVerdict::from_native(&native);
        report(matched);
        if matched && candidate == Some(SessionVerdict::Admitted) {
            return Ok(());
        }
        native
    }

    #[cfg(test)]
    pub(super) async fn compare_before_journal(&self) {
        let Ok(runner) = SESSION_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
            return;
        };
        let expected = match SessionVerdict::from_native(&self.check_native()) {
            Some(SessionVerdict::Admitted) => "admitted",
            Some(SessionVerdict::UnexpectedMessage) => "unexpected_message",
            Some(SessionVerdict::InvalidTransfer) => "invalid_transfer",
            None => return,
        };
        let Some(frame) = self.frame() else {
            return;
        };
        let verdict = replay_with(runner, vec![frame], json!({"verdict":expected})).await;
        SESSION_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
    }

    fn frame(&self) -> Option<Value> {
        let fingerprint = request_fingerprint(self.request).ok()?;
        let mut request = json!({
            "jobID":self.request.job_id, "responseMode":self.request.response_mode,
            "dateSelection":self.request.date_selection, "fingerprint":fingerprint.sha256,
        });
        if let Some(profile) = self.request.raw_profile {
            request["rawProfile"] = json!(profile);
        }
        Some(json!({
            "version":1, "role":"direct_v1_session_binding_compare",
            "input":{
                "mode":match self.mode { ReceiverMode::Raw => "raw", ReceiverMode::File => "file" },
                "request":request, "accepted":self.accepted.map(project_acceptance),
                "session":{"jobID":self.session.job_id,"peerBinding":self.session.peer_binding,
                    "requestFingerprint":self.session.request_fingerprint,
                    "partitionTargetBytes":self.session.partition_target_bytes.to_string()},
                "authenticatedPeer":self.peer, "historyVersion":self.history_version,
                "partitionTargetBytes":self.target.to_string(),
            },
            "calendar":project_calendar(self.accepted),
        }))
    }
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static SESSION_SHADOW: ControlShadow;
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
