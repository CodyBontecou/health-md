use std::{cell::RefCell, sync::Arc};

use serde_json::{Value, json};

use super::v3_query_shadow::{Runner, Verdict, replay_with};
use crate::ClientError;

pub(super) struct FileAdmissionShadow {
    pub(super) runner: Option<Arc<Runner>>,
    pub(super) verdicts: RefCell<Vec<(&'static str, Verdict)>>,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    frame: Option<Value>,
    decision: Option<&'static str>,
}

tokio::task_local! {
    pub(super) static FILE_ADMISSION_SHADOW: FileAdmissionShadow;
}

pub(crate) fn begin(manifest: impl FnOnce() -> Value, journal: impl FnOnce() -> Option<Value>) {
    let _ = FILE_ADMISSION_SHADOW.try_with(|shadow| {
        let frame = shadow.runner.as_ref().map(|_| {
            json!({
                "version": 1, "role": "direct_v1_file_admission_compare",
                "manifest": manifest(), "journal": journal(), "destination": null,
            })
        });
        assert!(
            shadow
                .observation
                .replace(Some(Observation {
                    frame,
                    decision: None
                }))
                .is_none()
        );
    });
}

pub(crate) fn observe_root(result: &Result<bool, &ClientError>) {
    let _ = FILE_ADMISSION_SHADOW.try_with(|shadow| {
        if let Some(frame) = shadow
            .observation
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
    let _ = FILE_ADMISSION_SHADOW.try_with(|shadow| {
        if let Some(frame) = shadow
            .observation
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
    let _ = FILE_ADMISSION_SHADOW.try_with(|shadow| {
        shadow.observation.borrow_mut().as_mut().unwrap().decision = Some(action);
    });
}

pub(super) async fn compare(admission: &Result<(), ClientError>) {
    let Ok((runner, Some(observed))) =
        FILE_ADMISSION_SHADOW.try_with(|shadow| (shadow.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let action = match admission {
        Ok(()) => observed.decision.unwrap(),
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        Err(ClientError::Storage(_)) => "storage_error",
        Err(_) => "unavailable",
    };
    let verdict = match observed.frame {
        Some(frame)
            if action != "unavailable"
                && !(action == "storage_error" && observed.decision == Some("store")) =>
        {
            replay_with(runner, vec![frame], json!({"action":action})).await
        }
        _ => Verdict::Unavailable,
    };
    FILE_ADMISSION_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push((action, verdict)));
}
