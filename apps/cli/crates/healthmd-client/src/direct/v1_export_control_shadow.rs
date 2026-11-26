use std::cell::RefCell;

use serde_json::{Value, json};

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use super::{ClientError, JobRecord, SwiftUuid, v1_export_control_projection};

pub(super) struct ExportControlShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    frame: Option<Value>,
    transition: Option<Value>,
}

tokio::task_local! {
    pub(super) static EXPORT_CONTROL_SHADOW: ExportControlShadow;
}

pub(super) fn begin(job_id: SwiftUuid, event: impl FnOnce() -> Value) {
    let _ = EXPORT_CONTROL_SHADOW.try_with(|shadow| {
        let frame = shadow.control.runner.as_ref().map(|_| {
            json!({
                "version":1,"role":"direct_v1_export_control_compare","jobID":job_id,
                "event":event(),"record":null,
            })
        });
        assert!(
            shadow
                .observation
                .replace(Some(Observation {
                    frame,
                    transition: None
                }))
                .is_none()
        );
    });
}

pub(super) fn record(record: &JobRecord) {
    let _ = EXPORT_CONTROL_SHADOW.try_with(|shadow| {
        if let Some(frame) = shadow
            .observation
            .borrow_mut()
            .as_mut()
            .unwrap()
            .frame
            .as_mut()
        {
            frame["record"] = v1_export_control_projection::record(record);
        }
    });
}

pub(super) fn transition(expected: impl FnOnce() -> Value) {
    let _ = EXPORT_CONTROL_SHADOW.try_with(|shadow| {
        let mut slot = shadow.observation.borrow_mut();
        let observation = slot.as_mut().unwrap();
        if observation.frame.is_some() {
            observation.transition = Some(expected());
        }
    });
}

pub(super) async fn compare(result: &Result<(), ClientError>) {
    let Ok((runner, Some(observed))) = EXPORT_CONTROL_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let expected = match result {
        Ok(()) => observed.transition,
        Err(ClientError::UnexpectedMessage) => Some(json!({"action":"unexpected_message"})),
        Err(_) => None,
    };
    let verdict = match (observed.frame, expected) {
        (Some(frame), Some(expected)) => replay_with(runner, vec![frame], expected).await,
        _ => Verdict::Unavailable,
    };
    EXPORT_CONTROL_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
