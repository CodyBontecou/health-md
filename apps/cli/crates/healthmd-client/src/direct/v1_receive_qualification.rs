use std::cell::RefCell;

use serde_json::Value;

pub(super) struct Observation {
    pub(super) frame: Option<Value>,
    pub(super) decision: Option<&'static str>,
    pub(super) rewind: Option<usize>,
    pub(super) append: Option<Value>,
}

impl Observation {
    pub(super) fn new(frame: Option<Value>) -> Self {
        Self {
            frame,
            decision: None,
            rewind: None,
            append: None,
        }
    }
}

#[cfg(unix)]
tokio::task_local! {
    static INSTALLED_OBSERVATION: RefCell<Option<Observation>>;
}

#[cfg(unix)]
pub(super) fn capture<T>(native: impl FnOnce() -> T) -> (T, Option<Observation>) {
    INSTALLED_OBSERVATION.sync_scope(RefCell::new(None), || {
        let result = native();
        (result, INSTALLED_OBSERVATION.with(RefCell::take))
    })
}

pub(super) fn with_installed(observe: impl FnOnce(&RefCell<Option<Observation>>)) -> bool {
    #[cfg(unix)]
    return INSTALLED_OBSERVATION.try_with(observe).is_ok();
    #[cfg(not(unix))]
    {
        let _ = observe;
        false
    }
}
