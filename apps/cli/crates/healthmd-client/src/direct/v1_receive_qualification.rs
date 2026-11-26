use std::cell::RefCell;

use serde_json::Value;

pub(super) struct Observation {
    pub(super) frame: Option<Value>,
    pub(super) decision: Option<&'static str>,
    pub(super) rewind: Option<usize>,
    pub(super) expected: Option<Value>,
}

impl Observation {
    pub(super) fn new(frame: Option<Value>) -> Self {
        Self {
            frame,
            decision: None,
            rewind: None,
            expected: None,
        }
    }
}

#[derive(Default)]
pub(super) struct ArtifactObservation {
    pub(super) raw: RefCell<Option<super::v1_raw_response_shadow::Observation>>,
    pub(super) file: RefCell<Option<Value>>,
}

#[cfg(unix)]
struct Capture {
    receiver: Option<RefCell<Option<Observation>>>,
    artifact: Option<ArtifactObservation>,
}

#[cfg(unix)]
tokio::task_local! {
    static INSTALLED_OBSERVATION: Capture;
}

#[cfg(unix)]
pub(super) fn capture<T>(native: impl FnOnce() -> T) -> (T, Option<Observation>) {
    let (result, receiver, _) = capture_result(true, false, native);
    (result, receiver)
}

#[cfg(unix)]
pub(super) fn capture_result<T>(
    receiver: bool,
    artifact: bool,
    native: impl FnOnce() -> T,
) -> (T, Option<Observation>, ArtifactObservation) {
    let state = Capture {
        receiver: receiver.then(RefCell::default),
        artifact: artifact.then(ArtifactObservation::default),
    };
    INSTALLED_OBSERVATION.sync_scope(state, || {
        let result = native();
        let (receiver, artifact) = INSTALLED_OBSERVATION.with(|state| {
            let receiver = state.receiver.as_ref().and_then(RefCell::take);
            let artifact =
                state
                    .artifact
                    .as_ref()
                    .map_or_else(ArtifactObservation::default, |artifact| {
                        ArtifactObservation {
                            raw: RefCell::new(artifact.raw.take()),
                            file: RefCell::new(artifact.file.take()),
                        }
                    });
            (receiver, artifact)
        });
        (result, receiver, artifact)
    })
}

pub(super) fn with_installed(observe: impl FnOnce(&RefCell<Option<Observation>>)) -> bool {
    with_capture(
        #[cfg(unix)]
        |state| state.receiver.as_ref(),
        observe,
    )
}

pub(super) fn with_artifact(observe: impl FnOnce(&ArtifactObservation)) -> bool {
    with_capture(
        #[cfg(unix)]
        |state| state.artifact.as_ref(),
        observe,
    )
}

fn with_capture<T>(
    #[cfg(unix)] select: impl FnOnce(&Capture) -> Option<&T>,
    observe: impl FnOnce(&T),
) -> bool {
    #[cfg(unix)]
    return INSTALLED_OBSERVATION
        .try_with(|state| select(state).map(observe).is_some())
        .unwrap_or(false);
    #[cfg(not(unix))]
    {
        let _ = observe;
        false
    }
}
