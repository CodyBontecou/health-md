//! Build-only installed provider shadow. The crate's no-unsafe policy remains intact.

#[cfg(not(healthmd_installed_mcp_initialize_shadow))]
pub(super) fn observe(value: &serde_json::Value) {
    let Ok(mut bytes) = serde_json::to_vec_pretty(value) else {
        return;
    };
    bytes.push(b'\n');
    let Ok(expected) = bytes.as_slice().try_into() else {
        return;
    };
    healthmd_darwin_provider::observe_exact(expected);
}

#[cfg(healthmd_installed_mcp_initialize_shadow)]
pub(super) fn observe_initialize(frame: &[u8], native_reply: &str) {
    let (Ok(frame), Ok(reply)) = (
        <&[u8; 106]>::try_from(frame),
        <&[u8; 534]>::try_from(native_reply.as_bytes()),
    ) else {
        return;
    };
    let mut expected = [0; 535];
    expected[..reply.len()].copy_from_slice(reply);
    expected[reply.len()] = b'\n';
    healthmd_darwin_provider::observe_initialize(frame, &expected);
}
