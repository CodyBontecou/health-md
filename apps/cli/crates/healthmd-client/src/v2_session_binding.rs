use super::{
    ClientError, JOURNAL_VERSION, ProductId, ReceiverJournal, TransferSession, invalid, v2,
};
#[cfg(any(test, feature = "private-android-typescript"))]
use healthmd_protocol::encoding::canonical_json;
#[cfg(any(test, feature = "private-android-typescript"))]
use serde_json::{Value, json};

pub(super) fn admit_new(
    scope: Option<i32>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &TransferSession,
) -> Result<(), ClientError> {
    let outcome = check_new(scope, request, accepted, session);
    #[cfg(test)]
    witness::observe(
        scope,
        request,
        accepted,
        session,
        None,
        outcome.as_ref().map(|()| None),
    );
    outcome
}

fn check_new(
    scope: Option<i32>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &TransferSession,
) -> Result<(), ClientError> {
    if scope.is_some() && request.product.product_id() != ProductId::GeneratedFilesV1 {
        return Err(invalid("scoped note negotiation requires generated files"));
    }
    let fingerprint =
        v2::request_fingerprint(request).map_err(|_| invalid("v2 request fingerprint failed"))?;
    if request.job_id != accepted.job_id
        || request.job_id != session.job_id
        || request.source_installation_id != accepted.peer_binding.source_installation_id
        || accepted.peer_binding != session.peer_binding
        || accepted.product_id != request.product.product_id()
        || accepted.request_fingerprint != fingerprint
        || session.request_fingerprint != fingerprint
        || session.partition_target_bytes < 32 * 1024 * 1024
        || session.partition_target_bytes > 64 * 1024 * 1024
    {
        return Err(invalid("v2 request, acceptance, and session do not agree"));
    }
    Ok(())
}

pub(super) fn admit_reopen(
    scope: Option<i32>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &TransferSession,
    saved: &ReceiverJournal,
) -> Result<u16, ClientError> {
    let outcome = if (saved.scoped_daily_note_version.is_some()
        && saved.scoped_daily_note_version != scope)
        || saved.request != *request
        || saved.accepted != *accepted
        || saved.session != *session
    {
        Err(invalid("durable v2 transfer session changed"))
    } else {
        Ok(journal_version(saved.scoped_daily_note_version))
    };
    #[cfg(test)]
    witness::observe(
        scope,
        request,
        accepted,
        session,
        Some(saved),
        outcome.as_ref().map(|v| Some(*v)),
    );
    outcome
}

pub(super) const fn journal_version(scope: Option<i32>) -> u16 {
    JOURNAL_VERSION + if scope.is_some() { 1 } else { 0 }
}

#[cfg(any(test, feature = "private-android-typescript"))]
pub(super) fn initial_facts(
    scope: Option<i32>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &TransferSession,
) -> Value {
    json!({
        "phase":"initial","scope":scope,
        "job":request.job_id,"source":request.source_installation_id,
        "product":request.product.product_id(),
        "accepted":{"job":accepted.job_id,"product":accepted.product_id,
            "peer":accepted.peer_binding,"fingerprint":accepted.request_fingerprint},
        "session":{"job":session.job_id,"peer":session.peer_binding,
            "fingerprint":session.request_fingerprint,"targetBytes":session.partition_target_bytes.to_string()},
    })
}

#[cfg(any(test, feature = "private-android-typescript"))]
fn binding_text(
    value: &impl serde::Serialize,
    project: impl FnOnce(&[u8]) -> String,
) -> Result<String, ClientError> {
    let canonical = canonical_json(value).map_err(|_| ClientError::UnexpectedMessage)?;
    Ok(project(&canonical))
}

#[cfg(any(test, feature = "private-android-typescript"))]
pub(super) fn reopen_facts(
    scope: Option<i32>,
    request: &v2::ExportRequest,
    accepted: &v2::ExportAccepted,
    session: &TransferSession,
    saved: &ReceiverJournal,
    project: impl Fn(&[u8]) -> String,
) -> Result<Value, ClientError> {
    let exact = |request: &v2::ExportRequest,
                 accepted: &v2::ExportAccepted,
                 session: &TransferSession| {
        Ok::<_, ClientError>(json!({
            "request":binding_text(request, &project)?,
            "accepted":binding_text(accepted, &project)?,
            "session":binding_text(session, &project)?,
            "nanos":[request.created_at.timestamp_subsec_nanos(),request.expires_at.timestamp_subsec_nanos(),
                accepted.accepted_at.timestamp_subsec_nanos(),session.created_at.timestamp_subsec_nanos()],
        }))
    };
    Ok(json!({
        "phase":"reopen","scope":scope,"candidate":exact(request, accepted, session)?,
        "saved":{"scope":saved.scoped_daily_note_version,"version":saved.version,
            "exact":exact(&saved.request,&saved.accepted,&saved.session)?},
    }))
}

#[cfg(test)]
pub(super) mod witness {
    use super::*;
    use std::cell::RefCell;

    type Trace = Vec<(Value, Value)>;
    tokio::task_local! {
        static TRACE: RefCell<Trace>;
    }

    pub(in crate::v2_receiver) fn capture<T>(work: impl FnOnce() -> T) -> (T, Trace) {
        TRACE.sync_scope(RefCell::new(Vec::new()), || {
            let value = work();
            (value, TRACE.with(RefCell::take))
        })
    }

    pub(super) fn observe(
        scope: Option<i32>,
        request: &v2::ExportRequest,
        accepted: &v2::ExportAccepted,
        session: &TransferSession,
        saved: Option<&ReceiverJournal>,
        outcome: Result<Option<u16>, &ClientError>,
    ) {
        let _ = TRACE.try_with(|trace| {
            let body = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).unwrap();
            let input = if let Some(saved) = saved {
                reopen_facts(scope, request, accepted, session, saved, body).unwrap()
            } else {
                let mut input = initial_facts(scope, request, accepted, session);
                input["requestBody"] = json!(binding_text(request, body).unwrap());
                input
            };
            let expected = match outcome {
                Ok(None) => json!({"action":"admit"}),
                Ok(Some(version)) => json!({"action":if saved.unwrap().version == version { "reuse" } else { "upgrade" },"version":version}),
                Err(ClientError::InvalidTransfer(reason)) => json!({"action":"refuse","reason":reason}),
                Err(error) => panic!("unexpected synthetic session error: {error:?}"),
            };
            trace.borrow_mut().push((input, expected));
        });
    }
}
