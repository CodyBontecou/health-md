use std::cell::RefCell;

use healthmd_protocol::models::{
    TransferDisposition, TransferDispositionKind, TransferOpen, TransferPartition, TransferSession,
};
use serde_json::{Value, json};

use super::{
    v1_partition_projection::{partition_projection, session_projection},
    v1_receive_qualification::{Observation, with_installed},
};
use crate::ClientError;

#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};

#[cfg(test)]
pub(super) struct PartitionShadow {
    pub(super) control: ControlShadow,
    pub(super) pending: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static PARTITION_SHADOW: PartitionShadow;
}

pub(crate) fn active() -> bool {
    if with_installed(|_| ()) {
        return true;
    }
    #[cfg(test)]
    return PARTITION_SHADOW.try_with(|_| ()).is_ok();
    #[cfg(not(test))]
    false
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending)) {
        return;
    }
    #[cfg(test)]
    let _ = PARTITION_SHADOW.try_with(|shadow| f.take().unwrap()(&shadow.pending));
}

pub(crate) fn observe_open(
    mode: &str,
    open: &TransferOpen,
    session: &TransferSession,
    committed: &[TransferPartition],
    manifest: Option<(String, i64, bool)>,
) {
    with_observation(|pending| {
        let retained = usize::try_from(open.partition.index)
            .ok()
            .and_then(|index| committed.get(index));
        let frame = json!({
            "version":1, "role":"direct_v1_partition_disposition_compare",
            "mode":mode,
            "open":{"session":session_projection(&open.session),"partition":partition_projection(&open.partition)},
            "journal":{
                "session":session_projection(session), "committedCount":committed.len(),
                "previousSHA256":committed.last().map(|partition| &partition.sha256),
                "retained":retained.map(partition_projection),
                "manifest":manifest.map(|(key, bytes, has_digest)| json!({"key":key,"byteCount":bytes.to_string(),"hasDigest":has_digest})),
                "integrity":null,
            },
        });
        assert!(
            pending
                .replace(Some(Observation::new(Some(frame))))
                .is_none()
        );
    });
}

pub(crate) fn observe_integrity(native: &Result<bool, ClientError>) {
    with_observation(|pending| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|observed| observed.frame.as_mut())
        {
            frame["journal"]["integrity"] = json!(match native {
                Ok(true) => "verified",
                Ok(false) => "stale",
                Err(_) => "storage_error",
            });
        }
    });
}

pub(crate) fn observe_rewind(index: usize) {
    with_observation(|pending| {
        if let Some(observed) = pending.borrow_mut().as_mut() {
            observed.rewind = Some(index);
        }
    });
}

pub(super) fn comparison(
    observed: Observation,
    native: &Result<TransferDisposition, ClientError>,
) -> Option<(Value, Value)> {
    let frame = observed.frame?;
    let expected = match native {
        Ok(result) if result.disposition == TransferDispositionKind::AlreadyCommitted => {
            json!({"status":"already_committed"})
        }
        Ok(result) if result.disposition == TransferDispositionKind::Needed => {
            match observed.rewind {
                Some(index) => json!({"status":"needed","rewindFrom":index}),
                None => json!({"status":"needed"}),
            }
        }
        Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
        Err(_) if frame["journal"]["integrity"] == "storage_error" => {
            json!({"status":"storage_error"})
        }
        _ => return None,
    };
    Some((frame, expected))
}

#[cfg(test)]
pub(super) async fn compare_disposition(native: &Result<TransferDisposition, ClientError>) {
    let Ok((runner, Some(observed))) =
        PARTITION_SHADOW.try_with(|shadow| (shadow.control.runner.clone(), shadow.pending.take()))
    else {
        return;
    };
    let verdict = match comparison(observed, native) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    PARTITION_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
