use super::{DirectMessage, SecurePayload, SwiftUuid};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    any(test, all(unix, feature = "private-android-typescript")),
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "snake_case")
)]
pub(super) enum TerminalAction {
    Dispatch,
    Ignore,
    Complete,
    Cancel,
    UnexpectedMessage,
}

pub(super) fn transfer_action(
    payload: &SecurePayload,
    job_id: SwiftUuid,
    finalized: bool,
) -> TerminalAction {
    use TerminalAction as Action;
    let SecurePayload::Message(message) = payload else {
        return if finalized {
            Action::UnexpectedMessage
        } else {
            Action::Dispatch
        };
    };
    match message.as_ref() {
        DirectMessage::Ping(_) => Action::Dispatch,
        DirectMessage::CompletionConfirmed(value) if finalized && value.job_id == job_id => {
            Action::Complete
        }
        DirectMessage::TransferFinalize(value) if finalized && value.value.job_id == job_id => {
            Action::Dispatch
        }
        _ if finalized => Action::UnexpectedMessage,
        DirectMessage::CancelAcknowledged(value) if value.job_id == job_id => Action::Cancel,
        DirectMessage::CompletionConfirmed(_) | DirectMessage::CancelAcknowledged(_) => {
            Action::Ignore
        }
        _ => Action::Dispatch,
    }
}

pub(super) fn cancellation_action(message: &DirectMessage, job_id: SwiftUuid) -> TerminalAction {
    if matches!(message, DirectMessage::CancelAcknowledged(value) if value.job_id == job_id) {
        TerminalAction::Cancel
    } else {
        TerminalAction::UnexpectedMessage
    }
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
pub(super) fn message_projection(message: &DirectMessage) -> serde_json::Value {
    use serde_json::json;
    match message {
        DirectMessage::Ping(_) => json!({"kind":"ping"}),
        DirectMessage::TransferFinalize(value) => {
            json!({"kind":"finalize","jobID":value.value.job_id})
        }
        DirectMessage::CompletionConfirmed(value) => {
            json!({"kind":"completion_confirmed","jobID":value.job_id})
        }
        DirectMessage::CancelAcknowledged(value) => {
            json!({"kind":"cancel_acknowledged","jobID":value.job_id})
        }
        _ => json!({"kind":"other"}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::{Empty, JobIdPayload, Unlabeled};
    use healthmd_protocol::models::{RequestFingerprint, TransferFinalize};
    use serde_json::json;
    use uuid::Uuid;

    #[test]
    fn synthetic_direct_v1_terminal_control_oracle() {
        use TerminalAction as Action;
        let job = SwiftUuid(Uuid::from_u128(1));
        let crossed = SwiftUuid(Uuid::from_u128(2));
        let note = |job_id| JobIdPayload { job_id };
        let finalize = |job_id| {
            DirectMessage::TransferFinalize(Unlabeled::from(TransferFinalize {
                session_id: SwiftUuid(Uuid::from_u128(3)),
                job_id,
                request_fingerprint: RequestFingerprint {
                    version: 1,
                    sha256: "a".repeat(64),
                },
                total_partitions: 0,
                total_bytes: 0,
                final_partition_sha256: None,
                outcome: None,
            }))
        };
        let messages = [
            (
                "ping",
                DirectMessage::Ping(Empty {}),
                Action::Dispatch,
                Action::Dispatch,
                Action::UnexpectedMessage,
            ),
            (
                "other",
                DirectMessage::Pong(Empty {}),
                Action::Dispatch,
                Action::UnexpectedMessage,
                Action::UnexpectedMessage,
            ),
            (
                "bound-confirmation",
                DirectMessage::CompletionConfirmed(note(job)),
                Action::Ignore,
                Action::Complete,
                Action::UnexpectedMessage,
            ),
            (
                "crossed-confirmation",
                DirectMessage::CompletionConfirmed(note(crossed)),
                Action::Ignore,
                Action::UnexpectedMessage,
                Action::UnexpectedMessage,
            ),
            (
                "bound-cancel",
                DirectMessage::CancelAcknowledged(note(job)),
                Action::Cancel,
                Action::UnexpectedMessage,
                Action::Cancel,
            ),
            (
                "crossed-cancel",
                DirectMessage::CancelAcknowledged(note(crossed)),
                Action::Ignore,
                Action::UnexpectedMessage,
                Action::UnexpectedMessage,
            ),
            (
                "bound-finalization",
                finalize(job),
                Action::Dispatch,
                Action::Dispatch,
                Action::UnexpectedMessage,
            ),
            (
                "crossed-finalization",
                finalize(crossed),
                Action::Dispatch,
                Action::UnexpectedMessage,
                Action::UnexpectedMessage,
            ),
        ];
        let mut rows = Vec::new();
        for (name, message, before, after, cancel) in messages {
            for (phase, finalized, expected) in [
                ("before", Some(false), before),
                ("after", Some(true), after),
                ("wait", None, cancel),
            ] {
                let actual = match finalized {
                    Some(finished) => transfer_action(
                        &SecurePayload::Message(Box::new(message.clone())),
                        job,
                        finished,
                    ),
                    None => cancellation_action(&message, job),
                };
                assert_eq!(actual, expected, "{phase}-{name}");
                rows.push(json!({"name":format!("{phase}-{name}"),
                    "input":{"jobID":job,"finalized":finalized,"message":message_projection(&message)},
                    "expected":{"action":actual}}));
            }
        }
        for (finalized, expected) in [(false, Action::Dispatch), (true, Action::UnexpectedMessage)]
        {
            let actual =
                transfer_action(&SecurePayload::BinaryTransferFrame(vec![1]), job, finalized);
            assert_eq!(actual, expected);
            rows.push(json!({"name":format!("binary-{finalized}"),
                "input":{"jobID":job,"finalized":finalized,"message":{"kind":"binary"}},
                "expected":{"action":actual}}));
        }
        assert_eq!(rows.len(), 26);
        if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_TERMINAL_CONTROL_ORACLE") {
            std::fs::write(path, serde_json::to_vec(&rows).unwrap()).unwrap();
        }
    }
}
