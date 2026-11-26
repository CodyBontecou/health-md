use std::cell::RefCell;

use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use super::{ClientError, JobRecord, SwiftUuid, v1_export_control_projection};

#[cfg(test)]
pub(super) struct ExportControlShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static EXPORT_CONTROL_SHADOW: ExportControlShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>, bool)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending, true)) {
        return;
    }
    #[cfg(test)]
    let _ = EXPORT_CONTROL_SHADOW
        .try_with(|shadow| f.take().unwrap()(&shadow.observation, shadow.control.runner.is_some()));
}

pub(super) fn begin(job_id: SwiftUuid, event: impl FnOnce() -> Value) {
    with_observation(|pending, enabled| {
        let frame = enabled.then(|| {
            json!({
                "version":1,"role":"direct_v1_export_control_compare","jobID":job_id,
                "event":event(),"record":null,
            })
        });
        assert!(pending.replace(Some(Observation::new(frame))).is_none());
    });
}

pub(super) fn record(record: &JobRecord) {
    with_observation(|pending, _| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|entry| entry.frame.as_mut())
        {
            frame["record"] = v1_export_control_projection::record(record);
        }
    });
}

pub(super) fn transition(expected: impl FnOnce() -> Value) {
    with_observation(|pending, _| {
        if let Some(entry) = pending
            .borrow_mut()
            .as_mut()
            .filter(|entry| entry.frame.is_some())
        {
            entry.expected = Some(expected());
        }
    });
}

pub(super) fn comparison(
    observed: Observation,
    result: &Result<(), ClientError>,
) -> Option<(Value, Value)> {
    let expected = match result {
        Ok(()) => observed.expected?,
        Err(ClientError::UnexpectedMessage) => json!({"action":"unexpected_message"}),
        Err(_) => return None,
    };
    Some((observed.frame?, expected))
}

#[cfg(test)]
pub(super) async fn compare(result: &Result<(), ClientError>) {
    let Ok((runner, Some(observed))) = EXPORT_CONTROL_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let verdict = match comparison(observed, result) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    EXPORT_CONTROL_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
