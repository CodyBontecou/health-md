use std::{
    cell::RefCell,
    io::{self, Read},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{ClientError, raw_receiver::RawReceiveArtifact};

const MAXIMUM_SYNTHETIC_BYTES: usize = 2 * 1024 * 1024;
const FRAME_BYTES: usize = 64 * 1024;

pub(super) struct RawResponseShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    frames: Vec<Value>,
    bytes: usize,
    supported: bool,
}

tokio::task_local! {
    pub(super) static RAW_RESPONSE_SHADOW: RawResponseShadow;
}

pub(crate) fn begin(project: impl FnOnce() -> Value) {
    let _ = RAW_RESPONSE_SHADOW.try_with(|shadow| {
        let frames = if shadow.control.runner.is_some() {
            vec![json!({"version":1,"role":"direct_v1_raw_response_compare","input":project()})]
        } else {
            Vec::new()
        };
        assert!(
            shadow
                .observation
                .replace(Some(Observation {
                    frames,
                    bytes: 0,
                    supported: shadow.control.runner.is_some(),
                }))
                .is_none()
        );
    });
}

pub(crate) fn active() -> bool {
    RAW_RESPONSE_SHADOW
        .try_with(|shadow| {
            shadow
                .observation
                .borrow()
                .as_ref()
                .is_some_and(|observation| observation.supported)
        })
        .unwrap_or(false)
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
            let _ = RAW_RESPONSE_SHADOW.try_with(|shadow| {
                let mut state = shadow.observation.borrow_mut();
                let observation = state.as_mut().unwrap();
                if observation.supported {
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
    let _ = RAW_RESPONSE_SHADOW.try_with(|shadow| {
        if let Some(observation) = shadow
            .observation
            .borrow_mut()
            .as_mut()
            .filter(|entry| entry.supported)
        {
            observation.frames.push(frame());
        }
    });
}

pub(super) async fn compare(result: &Result<RawReceiveArtifact, ClientError>) {
    let Ok((runner, Some(observation))) = RAW_RESPONSE_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let expected = match result {
        Ok(artifact) => Some(json!({
            "status":"written","responseStatus":artifact.status,"byteCount":artifact.byte_count.to_string(),"sha256":artifact.sha256,
        })),
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
        Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
        Err(_) => None,
    };
    let verdict = match expected {
        Some(expected) if observation.supported => {
            replay_with(runner, observation.frames, expected).await
        }
        _ => Verdict::Unavailable,
    };
    RAW_RESPONSE_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
