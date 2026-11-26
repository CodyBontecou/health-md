use std::cell::RefCell;

use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::ClientError;

#[cfg(test)]
pub(super) struct RawAdmissionShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static RAW_ADMISSION_SHADOW: RawAdmissionShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>, bool)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending, true)) {
        return;
    }
    #[cfg(test)]
    let _ = RAW_ADMISSION_SHADOW.try_with(|shadow| {
        f.take().unwrap()(&shadow.frame, shadow.control.runner.is_some());
    });
}

pub(crate) fn begin(manifest: impl FnOnce() -> Value, journal: impl FnOnce() -> Option<Value>) {
    with_observation(|pending, enabled| {
        let frame = enabled.then(|| json!({
            "version":1,"role":"direct_v1_raw_admission_compare","manifest":manifest(),"journal":journal(),
        }));
        assert!(pending.replace(Some(Observation::new(frame))).is_none());
    });
}

pub(crate) fn observe_store() {
    with_observation(|pending, _| {
        if let Some(observed) = pending.borrow_mut().as_mut() {
            observed.decision = Some("store");
        }
    });
}

pub(super) fn comparison(
    observed: Observation,
    native: &Result<(), ClientError>,
) -> Option<(Value, Value)> {
    // Compare the native admission decision even if the subsequent durable write fails.
    let action = observed.decision.or_else(|| {
        matches!(native, Err(ClientError::InvalidTransfer(_))).then_some("invalid_transfer")
    })?;
    Some((observed.frame?, json!({"action":action})))
}

#[cfg(test)]
pub(super) async fn compare(native: &Result<(), ClientError>) {
    let Ok((runner, Some(observed))) = RAW_ADMISSION_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.frame.take()))
    else {
        return;
    };
    let verdict = match comparison(observed, native) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    RAW_ADMISSION_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
