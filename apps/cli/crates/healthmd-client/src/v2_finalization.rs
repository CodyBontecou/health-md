use super::{
    ClientError, ReceiverJournal, TransferFinalAcknowledgement, TransferFinalize,
    V2ArtifactReceipt, ensure_job_bytes, invalid, v2,
};

pub(super) fn admit(
    finalize: &TransferFinalize,
    journal: &ReceiverJournal,
) -> Result<(), ClientError> {
    let result = validate(finalize, journal);
    #[cfg(test)]
    witness::observe(finalize, journal, &result);
    result
}

fn validate(finalize: &TransferFinalize, journal: &ReceiverJournal) -> Result<(), ClientError> {
    let fingerprint = v2::request_fingerprint(&journal.request)
        .map_err(|_| invalid("v2 request fingerprint failed"))?;
    let total_partitions = u64::try_from(journal.committed_partitions.len())
        .map_err(|_| invalid("too many partitions"))?;
    let total_bytes = journal
        .committed_partitions
        .iter()
        .try_fold(0_u64, |total, partition| {
            total.checked_add(partition.byte_count)
        })
        .ok_or_else(|| invalid("transfer byte count overflow"))?;
    let manifest_bytes = journal
        .manifests
        .values()
        .try_fold(0_u64, |total, manifest| {
            total.checked_add(manifest.byte_count)
        })
        .ok_or_else(|| invalid("manifest byte count overflow"))?;
    ensure_job_bytes(total_bytes)?;
    ensure_job_bytes(manifest_bytes)?;
    if finalize.session_id != journal.session.session_id
        || finalize.job_id != journal.request.job_id
        || finalize.request_fingerprint != fingerprint
        || finalize.total_partitions != total_partitions
        || finalize.total_bytes != total_bytes
        || total_bytes != manifest_bytes
        || finalize.final_partition_sha256.as_deref()
            != journal
                .committed_partitions
                .last()
                .map(|partition| partition.sha256.as_str())
        || journal.manifests.is_empty()
    {
        return Err(invalid(
            "v2 transfer finalization does not match durable state",
        ));
    }
    for manifest in journal.manifests.values() {
        let covered = journal
            .committed_partitions
            .iter()
            .filter(|partition| partition.artifact_id == manifest.artifact_id)
            .try_fold(0_u64, |total, partition| {
                total.checked_add(partition.byte_count)
            })
            .ok_or_else(|| invalid("artifact coverage overflow"))?;
        if covered != manifest.byte_count {
            return Err(invalid("artifact transfer is incomplete"));
        }
    }
    Ok(())
}

pub(super) fn acknowledgement(
    finalize: &TransferFinalize,
    journal: &ReceiverJournal,
    receipt: &V2ArtifactReceipt,
) -> TransferFinalAcknowledgement {
    let output = TransferFinalAcknowledgement {
        session_id: journal.session.session_id,
        job_id: journal.request.job_id,
        accepted: true,
        total_partitions: finalize.total_partitions,
        total_bytes: finalize.total_bytes,
        final_partition_sha256: finalize.final_partition_sha256.clone(),
        response_byte_count: Some(receipt.byte_count),
        response_sha256: Some(receipt.sha256.clone()),
        message: Some(
            if journal.skipped_notes.is_empty() {
                "Android export validated and committed."
            } else {
                "Android export processed with skipped notes."
            }
            .into(),
        ),
    };
    #[cfg(test)]
    witness::observe_ack(finalize, journal, receipt, &output);
    output
}

#[cfg(test)]
pub(super) mod witness {
    use super::*;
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

    fn request(value: &TransferFinalize) -> Value {
        json!({
            "session":value.session_id,"job":value.job_id,"fingerprint":value.request_fingerprint,
            "partitions":value.total_partitions.to_string(),"bytes":value.total_bytes.to_string(),
            "terminalDigest":value.final_partition_sha256,
        })
    }

    pub(super) fn observe(
        finalize: &TransferFinalize,
        journal: &ReceiverJournal,
        result: &Result<(), ClientError>,
    ) {
        let _ = TRACE.try_with(|trace| {
            let partitions: Vec<_> = journal.committed_partitions.iter().map(|part| json!({
                "artifact":part.artifact_id,"bytes":part.byte_count.to_string(),"sha256":part.sha256,
            })).collect();
            let manifests: Vec<_> = journal.manifests.values().map(|item| json!({
                "artifact":item.artifact_id,"bytes":item.byte_count.to_string(),
            })).collect();
            let input = json!({
                "kind":"admission","finalize":request(finalize),"journal":{
                    "job":journal.request.job_id,"session":journal.session.session_id,
                    "requestBody":String::from_utf8(canonical_json(&journal.request).unwrap()).unwrap(),
                    "partitions":partitions,"manifests":manifests,
                }
            });
            let expected = match result {
                Ok(()) => json!({"action":"admit"}),
                Err(ClientError::InvalidTransfer(reason)) => json!({"action":"refuse","reason":reason}),
                Err(error) => panic!("unexpected synthetic finalization error: {error:?}"),
            };
            trace.borrow_mut().push((input, expected));
        });
    }

    pub(super) fn observe_ack(
        finalize: &TransferFinalize,
        journal: &ReceiverJournal,
        receipt: &V2ArtifactReceipt,
        output: &TransferFinalAcknowledgement,
    ) {
        let _ = TRACE.try_with(|trace| {
            let input = json!({
                "kind":"acknowledgement","finalize":request(finalize),
                "job":journal.request.job_id,"session":journal.session.session_id,
                "responseBytes":receipt.byte_count.to_string(),"responseSha256":receipt.sha256,
                "skipped":!journal.skipped_notes.is_empty(),
            });
            let mut expected = serde_json::to_value(output).unwrap();
            expected["total_partitions"] = json!(output.total_partitions.to_string());
            expected["total_bytes"] = json!(output.total_bytes.to_string());
            expected["response_byte_count"] =
                json!(output.response_byte_count.unwrap().to_string());
            trace.borrow_mut().push((input, expected));
        });
    }
}
