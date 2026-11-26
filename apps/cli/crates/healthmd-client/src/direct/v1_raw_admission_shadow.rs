use std::cell::RefCell;

use serde_json::{Value, json};

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::ClientError;

pub(super) struct RawAdmissionShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Value>>,
}

tokio::task_local! {
    pub(super) static RAW_ADMISSION_SHADOW: RawAdmissionShadow;
}

pub(crate) fn begin(manifest: impl FnOnce() -> Value, journal: impl FnOnce() -> Option<Value>) {
    let _ = RAW_ADMISSION_SHADOW.try_with(|shadow| {
        let frame = if shadow.control.runner.is_some() {
            json!({"version":1,"role":"direct_v1_raw_admission_compare","manifest":manifest(),"journal":journal()})
        } else {
            Value::Null
        };
        assert!(shadow.frame.replace(Some(frame)).is_none());
    });
}

pub(crate) fn observe_store() {
    let _ = RAW_ADMISSION_SHADOW.try_with(|shadow| {
        // The comparison ends at the admission decision. Native persistence can fail independently.
        if let Some(frame) = shadow
            .frame
            .borrow_mut()
            .as_mut()
            .filter(|frame| !frame.is_null())
        {
            frame["store"] = json!(true);
        }
    });
}

pub(super) async fn compare(result: &Result<(), ClientError>) {
    let Ok((runner, Some(mut frame))) = RAW_ADMISSION_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.frame.take()))
    else {
        return;
    };
    let store = frame
        .as_object_mut()
        .and_then(|frame| frame.remove("store"))
        .is_some();
    let verdict =
        if !frame.is_null() && (store || matches!(result, Err(ClientError::InvalidTransfer(_)))) {
            let action = if store { "store" } else { "invalid_transfer" };
            replay_with(runner, vec![frame], json!({"action":action})).await
        } else {
            Verdict::Unavailable
        };
    RAW_ADMISSION_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
