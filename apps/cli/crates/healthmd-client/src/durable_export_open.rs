use healthmd_protocol::encoding::canonical_json;
use serde::Serialize;

use crate::{
    ClientError,
    job::{JobExecutionGuard, JobState},
};

pub(crate) enum Admission<R> {
    Completed,
    Execute(JobExecutionGuard, Box<R>),
}

pub(crate) struct PinnedRequest<'a, T> {
    pub request: &'a T,
    pub destination: Option<&'a str>,
}

pub(crate) struct Retained<'a, T> {
    pub binding: PinnedRequest<'a, T>,
    pub state: JobState,
}

#[derive(Clone, Copy)]
#[cfg_attr(test, derive(Serialize), serde(rename_all = "snake_case"))]
enum Phase {
    Probe,
    Locked,
}

#[derive(Clone, Copy)]
enum Observation {
    Missing,
    ReadFailed,
    Retained { exact: bool, completed: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(Serialize), serde(rename_all = "snake_case"))]
enum Decision {
    Create,
    Missing,
    ReadFailed,
    Changed,
    Cached,
    Lease,
    Execute,
}

const fn plan(phase: Phase, can_create: bool, observation: Observation) -> Decision {
    match observation {
        Observation::Missing if matches!(phase, Phase::Probe) && can_create => Decision::Create,
        Observation::Missing => Decision::Missing,
        Observation::ReadFailed => Decision::ReadFailed,
        Observation::Retained { exact: false, .. } => Decision::Changed,
        Observation::Retained {
            completed: true, ..
        } => Decision::Cached,
        Observation::Retained { .. } if matches!(phase, Phase::Probe) => Decision::Lease,
        Observation::Retained { .. } => Decision::Execute,
    }
}

fn inspect<R, T: Eq + Serialize>(
    phase: Phase,
    can_create: bool,
    loaded: &Result<R, ClientError>,
    requested: &PinnedRequest<'_, T>,
    retained: &impl for<'a> Fn(&'a R) -> Retained<'a, T>,
) -> Result<Decision, ClientError> {
    let previous = loaded.as_ref().ok().map(retained);
    let observation = match (&previous, loaded) {
        (Some(record), _) => {
            // The disk codec truncates request timestamps to whole seconds.
            let saved = &record.binding;
            let same_request = saved.request == requested.request
                || durable_body(saved.request)? == durable_body(requested.request)?;
            Observation::Retained {
                exact: same_request && saved.destination == requested.destination,
                completed: record.state == JobState::Completed,
            }
        }
        (_, Err(ClientError::JobNotFound)) => Observation::Missing,
        _ => Observation::ReadFailed,
    };
    let action = plan(phase, can_create, observation);
    #[cfg(test)]
    witness::observe(
        phase,
        can_create,
        observation,
        requested,
        previous.as_ref(),
        action,
    );
    Ok(action)
}

fn durable_body(request: &impl Serialize) -> Result<Vec<u8>, ClientError> {
    canonical_json(request).map_err(|_| ClientError::InvalidJob)
}

/// Read the durable record again under the single native execution lease.
/// Completed jobs can return without acquiring that lease.
pub(crate) fn open<R, T: Eq + Serialize>(
    requested: PinnedRequest<'_, T>,
    retained: impl for<'a> Fn(&'a R) -> Retained<'a, T>,
    load: impl Fn() -> Result<R, ClientError>,
    create: Option<impl FnOnce() -> Result<(), ClientError>>,
    lock: impl FnOnce() -> Result<JobExecutionGuard, ClientError>,
    changed: &'static str,
) -> Result<Admission<R>, ClientError> {
    let can_create = create.is_some();
    let probe = load();
    match inspect(Phase::Probe, can_create, &probe, &requested, &retained)? {
        Decision::Cached => return Ok(Admission::Completed),
        Decision::Changed => return Err(ClientError::InvalidTransfer(changed.into())),
        Decision::Create => create.ok_or(ClientError::InvalidJob)?()?,
        Decision::Lease => {}
        _ => return Err(probe.err().unwrap_or(ClientError::InvalidJob)),
    }

    #[cfg(test)]
    witness::before_lock();
    let execution = lock()?;
    let loaded = load();
    match inspect(Phase::Locked, can_create, &loaded, &requested, &retained)? {
        Decision::Cached => Ok(Admission::Completed),
        Decision::Execute => Ok(Admission::Execute(execution, Box::new(loaded?))),
        Decision::Changed => Err(ClientError::InvalidTransfer(changed.into())),
        _ => Err(loaded.err().unwrap_or(ClientError::InvalidJob)),
    }
}

#[cfg(test)]
pub(crate) mod witness {
    use super::*;
    use serde_json::{Value, json};
    use std::cell::RefCell;

    type Trace = (Vec<(Value, Value)>, Option<Box<dyn FnOnce()>>);
    tokio::task_local! {
        static TRACE: RefCell<Trace>;
    }

    pub(crate) fn capture<T>(
        before_lock: Option<Box<dyn FnOnce()>>,
        open: impl FnOnce() -> T,
    ) -> (T, Vec<(Value, Value)>) {
        TRACE.sync_scope(RefCell::new((Vec::new(), before_lock)), || {
            let result = open();
            (
                result,
                TRACE.with(|trace| std::mem::take(&mut trace.borrow_mut().0)),
            )
        })
    }

    pub(super) fn before_lock() {
        if let Ok(Some(action)) = TRACE.try_with(|trace| trace.borrow_mut().1.take()) {
            action();
        }
    }

    pub(super) fn observe<T: Serialize>(
        phase: Phase,
        can_create: bool,
        observation: Observation,
        requested: &PinnedRequest<'_, T>,
        retained: Option<&Retained<'_, T>>,
        action: Decision,
    ) {
        let _ = TRACE.try_with(|trace| {
            let body = |request: &T| String::from_utf8(durable_body(request).unwrap()).unwrap();
            let read = match observation {
                Observation::Missing => json!({"kind":"missing"}),
                Observation::ReadFailed => json!({"kind":"read_failed"}),
                Observation::Retained { completed, .. } => {
                    let saved = &retained.unwrap().binding;
                    json!({
                        "kind":"retained", "completed":completed,
                        "savedRequest":body(saved.request), "requestedRequest":body(requested.request),
                        "savedDestination":saved.destination, "requestedDestination":requested.destination,
                    })
                }
            };
            let input = json!({"phase":phase,"canCreate":can_create,"read":read});
            trace.borrow_mut().0.push((input, json!(action)));
        });
    }
}
