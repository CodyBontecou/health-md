use std::{cell::RefCell, collections::BTreeMap};

use healthmd_protocol::models::TransferPartition;
use serde_json::{Value, json};

#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::ClientError;

#[cfg(test)]
pub(super) struct CorpusShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    corpus: Value,
    facts: Vec<Value>,
    expected: Option<Value>,
    supported: bool,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static CORPUS_SHADOW: CorpusShadow;
}

#[cfg(unix)]
tokio::task_local! {
    static INSTALLED: RefCell<Option<Observation>>;
}

#[cfg(unix)]
pub(super) fn capture<T>(native: impl FnOnce() -> T) -> (T, Option<Observation>) {
    INSTALLED.sync_scope(RefCell::default(), || {
        let result = native();
        (result, INSTALLED.with(RefCell::take))
    })
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>)) {
    let mut f = Some(f);
    #[cfg(unix)]
    if INSTALLED
        .try_with(|pending| f.take().unwrap()(pending))
        .is_ok()
    {
        return;
    }
    #[cfg(test)]
    let _ = CORPUS_SHADOW.try_with(|shadow| f.take().unwrap()(&shadow.observation));
}

pub(crate) fn begin(snapshot: impl FnOnce() -> Value) {
    with_observation(|pending| {
        let observation = Observation {
            corpus: snapshot(),
            facts: Vec::new(),
            expected: None,
            supported: true,
        };
        assert!(pending.replace(Some(observation)).is_none());
    });
}

pub(crate) fn corpus(
    mode: &str,
    manifests: impl Iterator<Item = (String, i64, Option<String>)>,
    partitions: &[TransferPartition],
) -> Value {
    let manifests: Vec<_> = manifests
        .map(|(id, bytes, digest)| {
            let mut manifest = json!({"itemID":id, "byteCount":bytes.to_string()});
            if let Some(digest) = digest {
                manifest["sha256"] = json!(digest);
            }
            manifest
        })
        .collect();
    let partitions: Vec<_> = partitions.iter().map(|part| {
        let mut value = json!({"index":part.index.to_string(),"byteCount":part.byte_count.to_string()});
        if let Some(segment) = &part.item_segment {
            value["itemSegment"] = json!({
                "itemID":segment.item_id, "offset":segment.offset.to_string(),
                "itemByteCount":segment.item_byte_count.to_string(), "isFinalSegment":segment.is_final_segment,
            });
        }
        value
    }).collect();
    json!({"mode":mode,"manifests":manifests,"partitions":partitions})
}

pub(crate) fn active() -> bool {
    let mut active = false;
    with_observation(|pending| active = pending.borrow().is_some());
    active
}

fn fact(value: impl FnOnce() -> Value) {
    with_observation(|pending| {
        if let Some(observation) = pending.borrow_mut().as_mut() {
            observation.facts.push(value());
        }
    });
}

fn effect(value: impl FnOnce() -> Value, error: Option<&ClientError>) {
    with_observation(|pending| {
        if let Some(observation) = pending.borrow_mut().as_mut() {
            if error.is_none_or(|err| matches!(err, ClientError::Storage(_))) {
                observation.facts.push(value());
            } else {
                observation.supported = false;
            }
        }
    });
}

pub(crate) fn open<T>(item: &str, result: &Result<T, ClientError>) {
    effect(
        || json!({"op":"open","itemID":item,"ok":result.is_ok()}),
        result.as_ref().err(),
    );
}

pub(crate) fn append<T>(index: i64, result: &Result<T, ClientError>) {
    effect(
        || json!({"op":"append","index":index.to_string(),"ok":result.is_ok()}),
        result.as_ref().err(),
    );
}

pub(crate) fn digest<T>(result: &Result<T, ClientError>, value: impl FnOnce(&T) -> String) {
    effect(
        || json!({"op":"digest","sha256":result.as_ref().ok().map(value)}),
        result.as_ref().err(),
    );
}

pub(crate) fn identity<T>(result: &Result<T, ClientError>, project: impl FnOnce(&T) -> Value) {
    fact(|| match result {
        Ok(identity) => json!({"op":"identity","ok":true,"value":project(identity)}),
        Err(ClientError::InvalidTransfer(_)) => json!({"op":"identity","ok":true,"value":null}),
        Err(_) => json!({"op":"identity","ok":false,"value":null}),
    });
}

pub(crate) fn finish<T>(
    result: &Result<T, ClientError>,
    versions: impl FnOnce(&T) -> Vec<(String, i64)>,
) {
    with_observation(|pending| {
        let mut pending = pending.borrow_mut();
        let Some(observation) = pending.as_mut() else {
            return;
        };
        observation.expected = match result {
            Ok(value) => Some(json!({"status":"verified","sourceVersions":versions(value)})),
            Err(ClientError::InvalidTransfer(_)) => Some(json!({"status":"invalid_transfer"})),
            Err(ClientError::Storage(_)) => Some(json!({"status":"storage_error"})),
            Err(_) => None,
        };
    });
}

pub(crate) fn source_versions(versions: &BTreeMap<String, i64>) -> Vec<(String, i64)> {
    versions
        .iter()
        .map(|(date, version)| (date.clone(), *version))
        .collect()
}

pub(super) fn comparison(observation: Observation) -> Option<(Value, Value)> {
    let expected = observation.expected.filter(|_| observation.supported)?;
    let frame = json!({
        "version":1,"role":"direct_v1_corpus_compare",
        "corpus":observation.corpus,"facts":observation.facts,
    });
    Some((frame, expected))
}

#[cfg(test)]
pub(super) async fn compare_pending() {
    let Ok((runner, Some(observation))) =
        CORPUS_SHADOW.try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let verdict = match comparison(observation) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    CORPUS_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
