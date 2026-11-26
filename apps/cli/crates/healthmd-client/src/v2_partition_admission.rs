use super::{ClientError, ReceiverJournal, TransferOpen, invalid, validate_open};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Admission {
    AlreadyCommitted,
    Needed { replacement_index: Option<usize> },
}

pub(super) fn admit(
    open: &TransferOpen,
    journal: Option<&ReceiverJournal>,
    pending: bool,
    probe: impl FnOnce(&ReceiverJournal) -> Result<bool, ClientError>,
) -> Result<Admission, ClientError> {
    #[cfg(test)]
    let mut spool = "unobserved";
    let result = decide(open, journal, pending, |journal| {
        let result = probe(journal);
        #[cfg(test)]
        {
            spool = match &result {
                Ok(true) => "verified",
                Ok(false) => "stale",
                Err(_) => "storage_error",
            };
        }
        result
    });
    #[cfg(test)]
    witness::observe(open, journal, pending, spool, &result);
    result
}

fn decide(
    open: &TransferOpen,
    journal: Option<&ReceiverJournal>,
    pending: bool,
    probe: impl FnOnce(&ReceiverJournal) -> Result<bool, ClientError>,
) -> Result<Admission, ClientError> {
    let journal = journal.ok_or_else(|| invalid("v2 receiver is not prepared"))?;
    validate_open(open, journal)?;
    let descriptor = &open.partition;
    let index = usize::try_from(descriptor.index)
        .map_err(|_| invalid("partition index does not fit this platform"))?;
    let replacement_index = if let Some(existing) = journal.committed_partitions.get(index) {
        if existing != descriptor {
            return Err(invalid("committed v2 partition changed"));
        }
        if probe(journal)? {
            return Ok(Admission::AlreadyCommitted);
        }
        Some(index)
    } else {
        None
    };
    if (replacement_index.is_none() && index != journal.committed_partitions.len()) || pending {
        return Err(invalid("v2 partitions must be globally contiguous"));
    }
    Ok(Admission::Needed { replacement_index })
}

#[cfg(test)]
pub(super) mod witness {
    use super::*;
    use crate::v2_receiver::{TransferSession, v2};
    use healthmd_protocol::encoding::canonical_json;
    use serde_json::{Value, json};
    use std::cell::RefCell;

    type Trace = Vec<(Value, Value)>;
    tokio::task_local! {
        static TRACE: RefCell<Trace>;
    }

    pub(in crate::v2_receiver) fn capture(work: impl FnOnce()) -> Trace {
        TRACE.sync_scope(RefCell::new(Vec::new()), || {
            work();
            TRACE.with(RefCell::take)
        })
    }

    fn session(value: &TransferSession) -> Value {
        json!({
            "body":String::from_utf8(canonical_json(value).unwrap()).unwrap(),
            "nanos":value.created_at.timestamp_subsec_nanos(),
            "targetBytes":value.partition_target_bytes.to_string(),
        })
    }

    fn descriptor(value: &v2::TransferPartition) -> Value {
        json!({
            "index":value.index.to_string(),"transfer":value.transfer_id,"artifact":value.artifact_id,
            "offset":value.artifact_offset.to_string(),"bytes":value.byte_count.to_string(),
            "chunks":value.chunk_count.to_string(),"sha256":value.sha256,"previous":value.previous_sha256,
        })
    }

    pub(super) fn observe(
        open: &TransferOpen,
        journal: Option<&ReceiverJournal>,
        pending: bool,
        spool: &str,
        result: &Result<Admission, ClientError>,
    ) {
        let _ = TRACE.try_with(|trace| {
            let saved = journal.map(|journal| json!({
                "session":session(&journal.session),
                "manifestBytes":journal.manifests.get(&open.partition.artifact_id)
                    .map(|manifest| manifest.byte_count.to_string()),
                "committed":journal.committed_partitions.iter().map(descriptor).collect::<Vec<_>>(),
            }));
            let action = match result {
                Ok(Admission::AlreadyCommitted) => json!({"action":"already_committed"}),
                Ok(Admission::Needed { replacement_index }) => {
                    json!({"action":"needed","replace":replacement_index})
                }
                Err(ClientError::InvalidTransfer(reason)) => {
                    json!({"action":"refuse","reason":reason})
                }
                Err(ClientError::Storage(_)) => json!({"action":"storage_error"}),
                Err(error) => panic!("unexpected synthetic partition admission error: {error:?}"),
            };
            trace.borrow_mut().push((
                json!({
                    "session":session(&open.session),"partition":descriptor(&open.partition),
                    "journal":saved,"pending":pending,"spool":spool,
                }),
                action,
            ));
        });
    }
}
