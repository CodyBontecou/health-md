use std::cell::RefCell;

use healthmd_protocol::models::{
    TransferDisposition, TransferDispositionKind, TransferOpen, TransferPartition, TransferSession,
};
use serde_json::{Value, json};

use super::{
    v1_partition_projection::{partition_projection, session_projection},
    v3_query_shadow::{ControlShadow, Verdict, replay_with},
};
use crate::ClientError;

pub(super) struct PartitionShadow {
    pub(super) control: ControlShadow,
    pub(super) pending: RefCell<Option<Observation>>,
}

pub(super) struct Observation {
    frame: Value,
    rewind: Option<usize>,
}

tokio::task_local! {
    pub(super) static PARTITION_SHADOW: PartitionShadow;
}

pub(crate) fn active() -> bool {
    PARTITION_SHADOW.try_with(|_| ()).is_ok()
}

pub(crate) fn observe_open(
    mode: &str,
    open: &TransferOpen,
    session: &TransferSession,
    committed: &[TransferPartition],
    manifest: Option<(String, i64, bool)>,
) {
    PARTITION_SHADOW.with(|shadow| {
        let retained = usize::try_from(open.partition.index).ok().and_then(|index| committed.get(index));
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
        assert!(shadow.pending.replace(Some(Observation { frame, rewind: None })).is_none());
    });
}

pub(crate) fn observe_integrity(native: &Result<bool, ClientError>) {
    let _ = PARTITION_SHADOW.try_with(|shadow| {
        let mut pending = shadow.pending.borrow_mut();
        let observation = pending.as_mut().unwrap();
        observation.frame["journal"]["integrity"] = json!(match native {
            Ok(true) => "verified",
            Ok(false) => "stale",
            Err(_) => "storage_error",
        });
    });
}

pub(crate) fn observe_rewind(index: usize) {
    let _ = PARTITION_SHADOW.try_with(|shadow| {
        shadow.pending.borrow_mut().as_mut().unwrap().rewind = Some(index);
    });
}

pub(super) async fn compare_disposition(native: &Result<TransferDisposition, ClientError>) {
    let Ok((runner, pending)) =
        PARTITION_SHADOW.try_with(|shadow| (shadow.control.runner.clone(), shadow.pending.take()))
    else {
        return;
    };
    let Some(Observation { frame, rewind }) = pending else {
        return;
    };
    let expected = match native {
        Ok(result) if result.disposition == TransferDispositionKind::AlreadyCommitted => {
            json!({"status":"already_committed"})
        }
        Ok(result) if result.disposition == TransferDispositionKind::Needed => match rewind {
            Some(index) => json!({"status":"needed","rewindFrom":index}),
            None => json!({"status":"needed"}),
        },
        Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
        Err(_) if frame["journal"]["integrity"] == "storage_error" => {
            json!({"status":"storage_error"})
        }
        _ => {
            PARTITION_SHADOW.with(|shadow| {
                shadow
                    .control
                    .verdicts
                    .borrow_mut()
                    .push(Verdict::Unavailable)
            });
            return;
        }
    };
    let verdict = replay_with(runner, vec![frame], expected).await;
    PARTITION_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
