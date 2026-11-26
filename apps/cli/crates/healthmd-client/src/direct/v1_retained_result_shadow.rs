use std::cell::RefCell;

use serde_json::{Value, json};

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{
    ClientError, file_receiver::FileExportReceipt, job::JobRecord, raw_receiver::RawReceiveArtifact,
};

pub(super) struct RetainedShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    job: Value,
    facts: Vec<Value>,
    supported: bool,
}

tokio::task_local! {
    pub(super) static RETAINED_SHADOW: RetainedShadow;
}

pub(crate) fn begin(mode: &str, record: &JobRecord) {
    let _ = RETAINED_SHADOW.try_with(|shadow| {
        let observation = Observation {
            job: super::retained_job_projection(mode, record),
            facts: Vec::new(),
            supported: true,
        };
        assert!(shadow.observation.replace(Some(observation)).is_none());
    });
}

pub(crate) fn observe<T>(
    op: &str,
    result: &Result<T, ClientError>,
    project: impl FnOnce(&T) -> Result<Value, ClientError>,
) {
    let _ = RETAINED_SHADOW.try_with(|shadow| {
        let mut pending = shadow.observation.borrow_mut();
        let Some(observation) = pending.as_mut() else {
            return;
        };
        let fact = match result {
            Ok(value) => match project(value) {
                Ok(value) => json!({"status":"read","value":value}),
                Err(_) => {
                    observation.supported = false;
                    return;
                }
            },
            Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
            Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
            Err(_) => {
                observation.supported = false;
                return;
            }
        };
        observation.facts.push(json!({"op":op,"result":fact}));
    });
}

pub(crate) fn integrity(value: &(i64, String)) -> Result<Value, ClientError> {
    Ok(json!({"byteCount":value.0.to_string(),"sha256":value.1}))
}

pub(super) async fn compare_raw(result: &Result<RawReceiveArtifact, ClientError>) {
    compare(
        result,
        |artifact| json!({"status":"verified","mode":"raw","responseStatus":artifact.status}),
    )
    .await;
}

pub(super) async fn compare_file(result: &Result<FileExportReceipt, ClientError>) {
    compare(result, |_| json!({"status":"verified","mode":"file"})).await;
}

async fn compare<T>(result: &Result<T, ClientError>, verified: impl FnOnce(&T) -> Value) {
    let Ok((runner, Some(observation))) = RETAINED_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let expected = match result {
        Ok(value) => Some(verified(value)),
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
        Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
        Err(_) => None,
    };
    let verdict = match expected {
        Some(expected) if observation.supported => {
            let frame = json!({
                "version":1,"role":"direct_v1_retained_result_compare",
                "job":observation.job,"facts":observation.facts,
            });
            replay_with(runner, vec![frame], expected).await
        }
        _ => Verdict::Unavailable,
    };
    RETAINED_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
