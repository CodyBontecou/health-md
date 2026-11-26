use super::{
    ClientError, PendingPartition, ReceiverJournal, TRANSFER_FRAME_BYTES,
    TransferPartitionComplete, invalid, sha256_hex,
};
use healthmd_protocol::models::TransferChunk;

pub(super) fn append(
    pending: Option<&PendingPartition>,
    chunk: Option<&TransferChunk>,
) -> Result<(u32, u64), ClientError> {
    let result = check_append(pending, chunk);
    #[cfg(test)]
    witness::observe_append(pending, chunk, &result);
    result
}

fn check_append(
    pending: Option<&PendingPartition>,
    chunk: Option<&TransferChunk>,
) -> Result<(u32, u64), ClientError> {
    let chunk = chunk.ok_or_else(|| invalid("Android binary transfer frame is invalid"))?;
    let pending = pending.ok_or_else(|| invalid("no v2 partition is open"))?;
    let sequence =
        u32::try_from(chunk.sequence).map_err(|_| invalid("binary chunk sequence is invalid"))?;
    if chunk.transfer_id.0 != pending.descriptor.transfer_id
        || sequence != pending.next_sequence
        || chunk.data.len() > TRANSFER_FRAME_BYTES
        || sha256_hex(&chunk.data) != chunk.sha256
    {
        return Err(invalid("Android binary chunk changed or is out of order"));
    }
    let chunk_bytes =
        u64::try_from(chunk.data.len()).map_err(|_| invalid("binary chunk is too large"))?;
    let next_bytes = pending
        .received_bytes
        .checked_add(chunk_bytes)
        .ok_or_else(|| invalid("partition byte count overflow"))?;
    if next_bytes > pending.descriptor.byte_count {
        return Err(invalid("binary chunk exceeds partition byte count"));
    }
    Ok((sequence, next_bytes))
}

pub(super) fn complete(
    journal: &ReceiverJournal,
    pending: Option<&PendingPartition>,
    message: &TransferPartitionComplete,
) -> Result<(), ClientError> {
    let result = check_completion(journal, pending, message);
    #[cfg(test)]
    witness::observe_completion(journal, pending, message, &result);
    result
}

fn check_completion(
    journal: &ReceiverJournal,
    pending: Option<&PendingPartition>,
    message: &TransferPartitionComplete,
) -> Result<(), ClientError> {
    let pending = pending.ok_or_else(|| invalid("no v2 partition is open"))?;
    if message.session_id != journal.session.session_id
        || message.job_id != journal.request.job_id
        || message.partition_index != pending.descriptor.index
        || message.transfer_id != pending.descriptor.transfer_id
        || message.partition_sha256 != pending.descriptor.sha256
        || pending.received_bytes != pending.descriptor.byte_count
        || u64::from(pending.next_sequence - 1) != pending.descriptor.chunk_count
    {
        return Err(invalid(
            "v2 partition completion does not match pending bytes",
        ));
    }
    Ok(())
}

pub(super) fn verify_spool(
    pending: &PendingPartition,
    inspected: Result<(u64, String), ClientError>,
) -> Result<(u64, String), ClientError> {
    let matches = inspected.as_ref().is_ok_and(|(bytes, digest)| {
        *bytes == pending.descriptor.byte_count && *digest == pending.descriptor.sha256
    });
    #[cfg(test)]
    witness::observe_spool(pending, &inspected, matches);
    let inspected = inspected?;
    if !matches {
        return Err(invalid("v2 partition digest mismatch"));
    }
    Ok(inspected)
}

#[cfg(test)]
pub(super) mod witness {
    use super::*;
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

    fn pending(value: &PendingPartition) -> Value {
        let descriptor = &value.descriptor;
        json!({
            "transfer":descriptor.transfer_id,"index":descriptor.index.to_string(),
            "bytes":descriptor.byte_count.to_string(),"chunks":descriptor.chunk_count.to_string(),
            "sha256":descriptor.sha256,"received":value.received_bytes.to_string(),"nextSequence":value.next_sequence,
        })
    }

    fn action(result: Result<Value, &ClientError>) -> Value {
        match result {
            Ok(output) => output,
            Err(ClientError::InvalidTransfer(reason)) => json!({"action":"refuse","reason":reason}),
            Err(ClientError::Storage(_)) => json!({"action":"storage_error"}),
            Err(error) => panic!("unexpected synthetic progress error: {error:?}"),
        }
    }

    pub(super) fn observe_append(
        current: Option<&PendingPartition>,
        chunk: Option<&TransferChunk>,
        result: &Result<(u32, u64), ClientError>,
    ) {
        let _ = TRACE.try_with(|trace| {
            let chunk = chunk.map(|chunk| json!({
                "transfer":chunk.transfer_id.0,"sequence":chunk.sequence.to_string(),
                "bytes":chunk.data.len().to_string(),"sha256":chunk.sha256,"measuredSha256":sha256_hex(&chunk.data),
            }));
            let input = json!({"kind":"append","pending":current.map(pending),"chunk":chunk});
            let output = action(result.as_ref().map(|(sequence, bytes)| {
                json!({"action":"append","sequence":sequence,"nextBytes":bytes.to_string()})
            }));
            trace.borrow_mut().push((input, output));
        });
    }

    pub(super) fn observe_completion(
        journal: &ReceiverJournal,
        current: Option<&PendingPartition>,
        completion: &TransferPartitionComplete,
        result: &Result<(), ClientError>,
    ) {
        let _ = TRACE.try_with(|trace| {
            let input = json!({
                "kind":"complete","job":journal.request.job_id,"session":journal.session.session_id,
                "pending":current.map(pending),"completion":{
                    "job":completion.job_id,"session":completion.session_id,
                    "index":completion.partition_index.to_string(),"transfer":completion.transfer_id,
                    "sha256":completion.partition_sha256,
                },
            });
            trace.borrow_mut().push((input, action(result.as_ref().map(|()| json!({"action":"inspect"})))));
        });
    }

    pub(super) fn observe_spool(
        current: &PendingPartition,
        inspected: &Result<(u64, String), ClientError>,
        matches: bool,
    ) {
        let _ = TRACE.try_with(|trace| {
            let spool = if let Ok((bytes, sha256)) = inspected {
                json!({"bytes":bytes.to_string(),"sha256":sha256})
            } else {
                json!("storage_error")
            };
            let input = json!({"kind":"spool","pending":pending(current),"spool":spool});
            let output = if let Err(error) = inspected {
                action(Err(error))
            } else if matches {
                json!({"action":"publish"})
            } else {
                json!({"action":"refuse","reason":"v2 partition digest mismatch"})
            };
            trace.borrow_mut().push((input, output));
        });
    }
}
