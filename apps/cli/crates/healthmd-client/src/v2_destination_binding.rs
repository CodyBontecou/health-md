use super::{ClientError, GeneratedDestination, Path, invalid, v2};

#[derive(Clone, Copy)]
#[cfg_attr(
    any(test, feature = "private-android-typescript"),
    derive(serde::Serialize),
    serde(rename_all = "snake_case")
)]
pub(super) enum DestinationUse {
    FreshManifest,
    RetainedManifest,
    Finalize,
}

impl DestinationUse {
    pub(super) const fn validate_stage(self) -> bool {
        matches!(self, Self::FreshManifest)
    }
}

pub(super) fn open_bound(
    destination_root: Option<&str>,
    binding: Option<&v2::DestinationBinding>,
    private_root: &Path,
    use_at: DestinationUse,
) -> Result<GeneratedDestination, ClientError> {
    open_bound_observing(destination_root, binding, private_root, use_at, |_, _| {})
}

pub(super) fn open_bound_observing(
    destination_root: Option<&str>,
    binding: Option<&v2::DestinationBinding>,
    private_root: &Path,
    _use_at: DestinationUse,
    observe: impl FnOnce(&str, &str),
) -> Result<GeneratedDestination, ClientError> {
    let root = destination_root.ok_or_else(|| {
        #[cfg(test)]
        witness::observe_failure(_use_at, "missing_root");
        invalid("generated-file destination is missing")
    })?;
    let destination = GeneratedDestination::open(Path::new(root))
        .inspect_err(|_| {
            #[cfg(test)]
            witness::observe_failure(_use_at, "root_unavailable");
        })?
        .with_private_storage_root(private_root);
    let binding = binding.ok_or_else(|| {
        #[cfg(test)]
        witness::observe_failure(_use_at, "missing_binding");
        invalid("generated-file destination binding is missing")
    })?;
    let actual = destination.binding_sha256()?;
    observe(&binding.binding_sha256, &actual);
    let matches = actual == binding.binding_sha256;
    #[cfg(test)]
    witness::observe_open(
        _use_at,
        &destination,
        &binding.binding_sha256,
        &actual,
        matches,
    );
    if !matches {
        return Err(invalid("generated-file destination binding changed"));
    }
    Ok(destination)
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

    pub(in crate::v2_receiver) fn active() -> bool {
        TRACE.try_with(|_| ()).is_ok()
    }

    pub(in crate::v2_receiver) fn capture(work: impl FnOnce()) -> Trace {
        TRACE.sync_scope(RefCell::new(Vec::new()), || {
            work();
            TRACE.with(RefCell::take)
        })
    }

    pub(super) fn observe_failure(use_at: DestinationUse, kind: &str) {
        let _ = TRACE.try_with(|trace| {
            trace.borrow_mut().push((
                json!({"phase":use_at,"observation":{"kind":kind}}),
                json!({"action":kind}),
            ))
        });
    }

    pub(super) fn observe_open(
        use_at: DestinationUse,
        destination: &GeneratedDestination,
        expected: &str,
        actual: &str,
        matches: bool,
    ) {
        let _ = TRACE.try_with(|trace| trace.borrow_mut().push((
            json!({"phase":use_at,"observation":{
                "kind":"opened","identity":destination.binding_identity_facts(),"expectedSha256":expected,
            }}),
            json!({"action":if matches {
                match use_at {
                    DestinationUse::FreshManifest => "validate_stage",
                    DestinationUse::RetainedManifest => "reuse_stage",
                    DestinationUse::Finalize => "finalize",
                }
            } else { "changed" },"sha256":actual}),
        )));
    }
}
