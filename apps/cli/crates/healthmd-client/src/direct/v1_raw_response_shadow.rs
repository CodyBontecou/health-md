use std::{
    cell::RefCell,
    io::{self, Read},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::v1_receive_qualification::with_artifact;
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
use crate::raw_receiver::{JsonlExtractionArtifact, inspect_file};
use crate::{ClientError, raw_receiver::RawReceiveArtifact};

const MAXIMUM_SYNTHETIC_BYTES: usize = 2 * 1024 * 1024;
const FRAME_BYTES: usize = 64 * 1024;

#[cfg(test)]
pub(super) struct RawResponseShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    frames: Vec<Value>,
    bytes: usize,
    supported: bool,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static RAW_RESPONSE_SHADOW: RawResponseShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>, bool)) {
    let mut f = Some(f);
    if with_artifact(|artifact| f.take().unwrap()(&artifact.raw, true)) {
        return;
    }
    #[cfg(test)]
    let _ = RAW_RESPONSE_SHADOW.try_with(|shadow| {
        f.take().unwrap()(&shadow.observation, shadow.control.runner.is_some());
    });
}

pub(crate) fn begin(role: &str, project: impl FnOnce() -> Value) {
    with_observation(|observation, enabled| {
        let frames = if enabled {
            vec![json!({"version":1,"role":role,"input":project()})]
        } else {
            Vec::new()
        };
        assert!(
            observation
                .replace(Some(Observation {
                    frames,
                    bytes: 0,
                    supported: enabled,
                }))
                .is_none()
        );
    });
}

pub(crate) fn active() -> bool {
    let mut active = false;
    with_observation(|observation, _| {
        active = observation
            .borrow()
            .as_ref()
            .is_some_and(|entry| entry.supported);
    });
    active
}

pub(crate) struct ObservedRead<'a, R> {
    inner: &'a mut R,
    date: &'a str,
}

impl<'a, R> ObservedRead<'a, R> {
    pub(crate) fn new(inner: &'a mut R, date: &'a str) -> Self {
        Self { inner, date }
    }
}

impl<R: Read> Read for ObservedRead<'_, R> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        let limit = output.len().min(FRAME_BYTES);
        let count = self.inner.read(&mut output[..limit])?;
        if count != 0 {
            with_observation(|observation, _| {
                let mut state = observation.borrow_mut();
                if let Some(observation) = state.as_mut().filter(|entry| entry.supported) {
                    observation.bytes += count;
                    if observation.bytes > MAXIMUM_SYNTHETIC_BYTES {
                        observation.frames.clear();
                        observation.supported = false;
                    } else {
                        observation.frames.push(
                            json!({"date":self.date,"chunk":STANDARD.encode(&output[..count])}),
                        );
                    }
                }
            });
        }
        Ok(count)
    }
}

pub(crate) fn end_day(date: &str) {
    terminal(|| json!({"date":date,"end":true}));
}

pub(crate) fn read_failed(date: &str) {
    terminal(|| json!({"date":date,"failed":true}));
}

fn terminal(frame: impl FnOnce() -> Value) {
    with_observation(|observation, _| {
        if let Some(observation) = observation
            .borrow_mut()
            .as_mut()
            .filter(|entry| entry.supported)
        {
            observation.frames.push(frame());
        }
    });
}

fn expected(result: &Result<RawReceiveArtifact, ClientError>) -> Option<Value> {
    match result {
        Ok(artifact) => Some(json!({
            "status":"written","responseStatus":artifact.status,"byteCount":artifact.byte_count.to_string(),"sha256":artifact.sha256,
        })),
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
        Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
        Err(_) => None,
    }
}

#[cfg(unix)]
pub(super) fn comparison(
    artifact: super::v1_receive_qualification::ArtifactObservation,
    result: &Result<RawReceiveArtifact, ClientError>,
) -> Option<(Vec<Value>, Value)> {
    artifact_comparison(artifact, expected(result))
}

#[cfg(unix)]
fn artifact_comparison(
    artifact: super::v1_receive_qualification::ArtifactObservation,
    expected: Option<Value>,
) -> Option<(Vec<Value>, Value)> {
    let observation = artifact.raw.into_inner().filter(|item| item.supported)?;
    Some((observation.frames, expected?))
}

#[cfg(all(unix, feature = "private-android-typescript"))]
pub(super) fn comparison_jsonl(
    artifact: super::v1_receive_qualification::ArtifactObservation,
    result: &Result<JsonlExtractionArtifact, ClientError>,
) -> Option<(Vec<Value>, Value)> {
    artifact_comparison(artifact, expected_jsonl(result))
}

#[cfg(test)]
pub(super) async fn compare(result: &Result<RawReceiveArtifact, ClientError>) {
    compare_expected(expected(result)).await;
}

#[cfg(any(test, all(unix, feature = "private-android-typescript")))]
fn expected_jsonl(result: &Result<JsonlExtractionArtifact, ClientError>) -> Option<Value> {
    match result {
        Ok(artifact) => {
            let (data_bytes, data_sha) = inspect_file(&artifact.path).ok()?;
            let (receipt_bytes, receipt_sha) = inspect_file(&artifact.receipt_path).ok()?;
            Some(json!({"status":"written","responseStatus":artifact.status,
                "dataByteCount":data_bytes.to_string(),"dataSha256":data_sha,
                "receiptByteCount":receipt_bytes.to_string(),"receiptSha256":receipt_sha}))
        }
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
        Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
        Err(_) => None,
    }
}

#[cfg(test)]
pub(super) async fn compare_jsonl(result: &Result<JsonlExtractionArtifact, ClientError>) {
    compare_expected(expected_jsonl(result)).await;
}

#[cfg(test)]
async fn compare_expected(expected: Option<Value>) {
    let Ok((runner, Some(observation))) = RAW_RESPONSE_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let verdict = match expected {
        Some(expected) if observation.supported => {
            replay_with(runner, observation.frames, expected).await
        }
        _ => Verdict::Unavailable,
    };
    RAW_RESPONSE_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
