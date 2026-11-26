use super::DirectMessage;
use super::v1_terminal_control::{TerminalAction, message_projection};
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use super::{SecurePayload, SwiftUuid};
use serde_json::{Value, json};

#[cfg(test)]
tokio::task_local! {
    pub(super) static TERMINAL_CONTROL_SHADOW: ControlShadow;
}

pub(super) fn transfer_frame(
    payload: &SecurePayload,
    job_id: SwiftUuid,
    finalized: bool,
    action: TerminalAction,
) -> Option<Value> {
    if !finalized && action == TerminalAction::Dispatch {
        return None;
    }
    let message = match payload {
        SecurePayload::Message(message) => message_projection(message),
        SecurePayload::BinaryTransferFrame(_) => json!({"kind":"binary"}),
    };
    Some(frame(job_id, Some(finalized), message))
}

#[cfg(test)]
pub(super) async fn compare_transfer(
    payload: &SecurePayload,
    job_id: SwiftUuid,
    finalized: bool,
    action: TerminalAction,
) {
    if let Some(frame) = transfer_frame(payload, job_id, finalized, action) {
        compare(frame, action).await;
    }
}

pub(super) fn cancel_frame(message: &DirectMessage, job_id: SwiftUuid) -> Value {
    frame(job_id, None, message_projection(message))
}

#[cfg(test)]
pub(super) async fn compare_cancel(
    message: &DirectMessage,
    job_id: SwiftUuid,
    action: TerminalAction,
) {
    compare(cancel_frame(message, job_id), action).await;
}

fn frame(job_id: SwiftUuid, finalized: Option<bool>, message: Value) -> Value {
    json!({"version":1,"role":"direct_v1_terminal_control_compare",
           "input":{"jobID":job_id,"finalized":finalized,"message":message}})
}

#[cfg(test)]
async fn compare(frame: Value, action: TerminalAction) {
    let Ok(runner) = TERMINAL_CONTROL_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if runner.is_some() {
        replay_with(runner, vec![frame], json!({"action":action})).await
    } else {
        Verdict::Unavailable
    };
    TERMINAL_CONTROL_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}
