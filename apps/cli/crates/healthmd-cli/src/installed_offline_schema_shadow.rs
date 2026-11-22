//! Build-only installed provider shadow. The crate's no-unsafe policy remains intact.

use serde_json::Value;

pub(super) fn observe(value: &Value) {
    let Ok(mut bytes) = serde_json::to_vec_pretty(value) else {
        return;
    };
    bytes.push(b'\n');
    let Ok(expected) = bytes.as_slice().try_into() else {
        return;
    };
    healthmd_darwin_provider::observe_exact(expected);
}
