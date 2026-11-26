use std::cell::RefCell;
#[cfg(test)]
use std::sync::Arc;

use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};
#[cfg(test)]
use super::v3_query_shadow::{Runner, Verdict, replay_with};
use crate::ClientError;

#[cfg(test)]
pub(super) struct FileAdmissionShadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) verdicts: RefCell<Vec<(&'static str, Verdict)>>,
    pub(super) observation: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static FILE_ADMISSION_SHADOW: FileAdmissionShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>, bool)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending, true)) {
        return;
    }
    #[cfg(test)]
    let _ = FILE_ADMISSION_SHADOW.try_with(|shadow| {
        f.take().unwrap()(&shadow.observation, shadow.runner.is_some());
    });
}

pub(crate) fn begin(manifest: impl FnOnce() -> Value, journal: impl FnOnce() -> Option<Value>) {
    with_observation(|pending, enabled| {
        let frame = enabled.then(|| {
            json!({
                "version": 1, "role": "direct_v1_file_admission_compare",
                "manifest": manifest(), "journal": journal(), "destination": null,
            })
        });
        assert!(pending.replace(Some(Observation::new(frame))).is_none());
    });
}

pub(crate) fn observe_root(result: &Result<bool, &ClientError>) {
    with_observation(|pending, _| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|state| state.frame.as_mut())
        {
            frame["destination"] = match result {
                Ok(matches) => json!({"status":"opened","matchesJournal":matches}),
                Err(error) => failure(error),
            };
        }
    });
}

pub(crate) fn observe_stage(result: &Result<Option<u64>, ClientError>) {
    with_observation(|pending, _| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|state| state.frame.as_mut())
        {
            assert_eq!(frame["destination"]["status"], "opened");
            frame["destination"]["stage"] = match result {
                Ok(Some(bytes)) => json!({"status":"inspected","existingBytes":bytes.to_string()}),
                Ok(None) => json!({"status":"no_parent"}),
                Err(error) => failure(error),
            };
        }
    });
}

fn failure(error: &ClientError) -> Value {
    if matches!(error, ClientError::Storage(_)) {
        json!({"status":"storage_error"})
    } else {
        json!({"status":"invalid_transfer"})
    }
}

pub(crate) fn decision(action: &'static str) {
    with_observation(|pending, _| {
        if let Some(observed) = pending.borrow_mut().as_mut() {
            observed.decision = Some(action);
        }
    });
}

fn action(observed: &Observation, native: &Result<(), ClientError>) -> &'static str {
    match native {
        Ok(()) => observed.decision.unwrap_or("unavailable"),
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        Err(ClientError::Storage(_)) => "storage_error",
        Err(_) => "unavailable",
    }
}

pub(super) fn comparison(
    observed: Observation,
    native: &Result<(), ClientError>,
) -> Option<(Value, Value)> {
    let action = action(&observed, native);
    if action == "unavailable" || (action == "storage_error" && observed.decision == Some("store"))
    {
        return None;
    }
    Some((observed.frame?, json!({"action":action})))
}

#[cfg(test)]
pub(super) async fn compare(native: &Result<(), ClientError>) {
    let Ok((runner, Some(observed))) =
        FILE_ADMISSION_SHADOW.try_with(|shadow| (shadow.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let action = action(&observed, native);
    let verdict = match comparison(observed, native) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    FILE_ADMISSION_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push((action, verdict)));
}
