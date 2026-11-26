use super::v1_terminal_control::{TerminalAction, message_projection};
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use super::{DirectMessage, SecurePayload, SwiftUuid};
use serde_json::{Value, json};

tokio::task_local! {
    pub(super) static TERMINAL_CONTROL_SHADOW: ControlShadow;
}

pub(super) async fn compare_transfer(
    payload: &SecurePayload,
    job_id: SwiftUuid,
    finalized: bool,
    action: TerminalAction,
) {
    if !finalized && action == TerminalAction::Dispatch {
        return;
    }
    compare(job_id, Some(finalized), action, || match payload {
        SecurePayload::Message(message) => message_projection(message),
        SecurePayload::BinaryTransferFrame(_) => json!({"kind":"binary"}),
    })
    .await;
}

pub(super) async fn compare_cancel(
    message: &DirectMessage,
    job_id: SwiftUuid,
    action: TerminalAction,
) {
    compare(job_id, None, action, || message_projection(message)).await;
}

async fn compare(
    job_id: SwiftUuid,
    finalized: Option<bool>,
    action: TerminalAction,
    message: impl FnOnce() -> Value,
) {
    let Ok(runner) = TERMINAL_CONTROL_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if runner.is_some() {
        let input = json!({"jobID":job_id,"finalized":finalized,"message":message()});
        let frame = json!({"version":1,"role":"direct_v1_terminal_control_compare","input":input});
        replay_with(runner, vec![frame], json!({"action":action})).await
    } else {
        Verdict::Unavailable
    };
    TERMINAL_CONTROL_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}
