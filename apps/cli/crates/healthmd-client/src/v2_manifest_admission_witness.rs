use super::*;
use std::cell::RefCell;

type Trace = Vec<(Value, Value)>;

tokio::task_local! {
    static TRACE: RefCell<Trace>;
}

pub(super) fn capture<T>(work: impl FnOnce() -> T) -> (T, Trace) {
    TRACE.sync_scope(RefCell::new(Vec::new()), || {
        let value = work();
        (value, TRACE.with(RefCell::take))
    })
}

pub(super) fn active() -> bool {
    TRACE.try_with(|_| ()).is_ok()
}

pub(super) fn observe(
    manifest: &ArtifactManifest,
    journal: Option<&ReceiverJournal>,
    decision: &Result<(), ClientError>,
) {
    let _ = TRACE.try_with(|trace| {
        let accepted = journal.map(|journal| {
            let others: Vec<_> = journal.manifests.iter().filter(|(id, _)| **id != manifest.artifact_id)
                .map(|(_, item)| json!({"path":item.relative_path,"bytes":item.byte_count.to_string()}))
                .collect();
            let mut facts = manifest_journal_facts(journal, manifest).unwrap();
            facts["others"] = json!(others);
            facts
        });
        let outcome = match decision {
            Ok(()) => json!({"action":"admit"}),
            Err(ClientError::InvalidTransfer(reason)) => json!({"action":"refuse","reason":reason}),
            Err(error) => panic!("unexpected synthetic manifest admission error: {error:?}"),
        };
        trace.borrow_mut().push((json!({
            "candidate":manifest_fields(manifest).unwrap(),"journal":accepted,
            "zoneKnown":manifest_zone_known(manifest),
        }),outcome));
    });
}
