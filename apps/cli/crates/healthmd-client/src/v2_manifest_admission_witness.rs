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

fn manifest_facts(manifest: &ArtifactManifest) -> Value {
    let mut fields = serde_json::to_value(manifest).unwrap();
    fields["byte_count"] = json!(manifest.byte_count.to_string());
    fields
}

pub(super) fn observe(
    manifest: &ArtifactManifest,
    journal: Option<&ReceiverJournal>,
    decision: &Result<(), ClientError>,
) {
    let _ = TRACE.try_with(|trace| {
        let accepted = journal.map(|journal| {
            let saved = journal.manifests.get(&manifest.artifact_id);
            let others: Vec<_> = journal.manifests.iter().filter(|(id, _)| **id != manifest.artifact_id)
                .map(|(_, item)| json!({"path":item.relative_path,"bytes":item.byte_count.to_string()}))
                .collect();
            let (provider, format) = match &journal.request.product {
                v2::ExportProduct::AndroidProviderNativeSnapshotV1 { provider_id, format, .. } =>
                    (Some(provider_id.as_str()), Some(format)),
                _ => (None, None),
            };
            let exact = match &journal.request.date_selection {
                v2::DateSelection::Exact { start_date, end_date } =>
                    Some(json!({"start":start_date,"end":end_date})),
                v2::DateSelection::AllAvailable => None,
            };
            json!({
                "job":journal.request.job_id,"product":journal.request.product.product_id(),
                "scopeVersion":journal.scoped_daily_note_version,"range":journal.accepted.resolved_range,
                "exact":exact,"provider":provider,"acceptedProvider":journal.accepted.provider_id,
                "format":format,"saved":saved.map(manifest_facts),"others":others,
            })
        });
        let outcome = match decision {
            Ok(()) => json!({"action":"admit"}),
            Err(ClientError::InvalidTransfer(reason)) => json!({"action":"refuse","reason":reason}),
            Err(error) => panic!("unexpected synthetic manifest admission error: {error:?}"),
        };
        trace.borrow_mut().push((json!({
            "candidate":manifest_facts(manifest),"journal":accepted,
            "zoneKnown":manifest.scoped_note_policy.as_ref().is_some_and(|note| {
                note.calendar_timezone.parse::<chrono_tz::Tz>().is_ok()
            }),
        }),outcome));
    });
}
