use std::cell::RefCell;

use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{
    ClientError, file_receiver::FileExportReceipt, job::JobRecord, raw_receiver::RawReceiveArtifact,
};

#[cfg(test)]
pub(super) struct RetainedShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static RETAINED_SHADOW: RetainedShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending)) {
        return;
    }
    #[cfg(test)]
    let _ = RETAINED_SHADOW.try_with(|shadow| f.take().unwrap()(&shadow.observation));
}

pub(crate) fn begin(mode: &str, record: &JobRecord) {
    with_observation(|pending| {
        let frame = json!({
            "version":1,"role":"direct_v1_retained_result_compare",
            "job":super::retained_job_projection(mode, record),"facts":[],
        });
        assert!(
            pending
                .replace(Some(Observation::new(Some(frame))))
                .is_none()
        );
    });
}

pub(crate) fn observe<T>(
    op: &str,
    result: &Result<T, ClientError>,
    project: impl FnOnce(&T) -> Result<Value, ClientError>,
) {
    with_observation(|pending| {
        let mut pending = pending.borrow_mut();
        let Some(observation) = pending.as_mut().filter(|entry| entry.frame.is_some()) else {
            return;
        };
        let fact = match result {
            Ok(value) => project(value)
                .ok()
                .map(|value| json!({"status":"read","value":value})),
            Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
            Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
            Err(_) => None,
        };
        if let Some(fact) = fact {
            observation.frame.as_mut().unwrap()["facts"]
                .as_array_mut()
                .unwrap()
                .push(json!({"op":op,"result":fact}));
        } else {
            observation.frame = None;
        }
    });
}

pub(crate) fn integrity(value: &(i64, String)) -> Result<Value, ClientError> {
    Ok(json!({"byteCount":value.0.to_string(),"sha256":value.1}))
}

pub(super) fn raw_comparison(
    observed: Observation,
    result: &Result<RawReceiveArtifact, ClientError>,
) -> Option<(Value, Value)> {
    comparison(
        observed,
        result,
        |artifact| json!({"status":"verified","mode":"raw","responseStatus":artifact.status}),
    )
}

pub(super) fn file_comparison(
    observed: Observation,
    result: &Result<FileExportReceipt, ClientError>,
) -> Option<(Value, Value)> {
    comparison(
        observed,
        result,
        |_| json!({"status":"verified","mode":"file"}),
    )
}

fn comparison<T>(
    observed: Observation,
    result: &Result<T, ClientError>,
    verified: impl FnOnce(&T) -> Value,
) -> Option<(Value, Value)> {
    let expected = match result {
        Ok(value) => verified(value),
        Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
        Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
        Err(_) => return None,
    };
    Some((observed.frame?, expected))
}

#[cfg(test)]
pub(super) async fn compare_raw(result: &Result<RawReceiveArtifact, ClientError>) {
    compare(|observed| raw_comparison(observed, result)).await;
}

#[cfg(test)]
pub(super) async fn compare_file(result: &Result<FileExportReceipt, ClientError>) {
    compare(|observed| file_comparison(observed, result)).await;
}

#[cfg(test)]
async fn compare(project: impl FnOnce(Observation) -> Option<(Value, Value)>) {
    let Ok((runner, Some(observation))) = RETAINED_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let verdict = match project(observation) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    RETAINED_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
