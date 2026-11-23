//! Build-only installed provider shadow. The crate's no-unsafe policy remains intact.

#[cfg(not(any(
    healthmd_installed_mcp_initialize_shadow,
    healthmd_installed_mcp_catalog_shadow,
    healthmd_installed_mcp_records_shadow,
    healthmd_installed_mcp_artifacts_shadow,
    healthmd_installed_mcp_read_chunks_shadow
)))]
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

#[cfg(healthmd_installed_mcp_catalog_shadow)]
pub(super) fn observe_catalog(frame: &[u8], page: &[u8], native_reply: &str) {
    let (Ok(frame), Ok(page), Ok(reply)) = (
        <&[u8; 103]>::try_from(frame),
        <&[u8; 2523]>::try_from(page),
        <&[u8; 2908]>::try_from(native_reply.as_bytes()),
    ) else {
        return;
    };
    let mut expected = [0; 2909];
    expected[..reply.len()].copy_from_slice(reply);
    expected[reply.len()] = b'\n';
    healthmd_darwin_provider::observe_catalog(frame, page, &expected);
}

#[cfg(healthmd_installed_mcp_records_shadow)]
pub(super) fn observe_records(frame: &[u8], page: &[u8], native_reply: &str) {
    let (Ok(frame), Ok(page), Ok(reply)) = (
        <&[u8; 161]>::try_from(frame),
        <&[u8; 1917]>::try_from(page),
        <&[u8; 2208]>::try_from(native_reply.as_bytes()),
    ) else {
        return;
    };
    let mut expected = [0; 2209];
    expected[..reply.len()].copy_from_slice(reply);
    expected[reply.len()] = b'\n';
    healthmd_darwin_provider::observe_records(frame, page, &expected);
}

#[cfg(healthmd_installed_mcp_artifacts_shadow)]
pub(super) fn observe_artifacts(frame: &[u8], page: &[u8], native_reply: &str) {
    let (Ok(frame), Ok(page), Ok(reply)) = (
        <&[u8; 105]>::try_from(frame),
        <&[u8; 1971]>::try_from(page),
        <&[u8; 2282]>::try_from(native_reply.as_bytes()),
    ) else {
        return;
    };
    let mut expected = [0; 2283];
    expected[..reply.len()].copy_from_slice(reply);
    expected[reply.len()] = b'\n';
    healthmd_darwin_provider::observe_artifacts(frame, page, &expected);
}

#[cfg(healthmd_installed_mcp_read_chunks_shadow)]
pub(super) fn observe_read_chunks(frame: &[u8], page: &[u8], native_reply: &str) {
    let length = native_reply.len();
    if !matches!((frame.len(), page.len(), length), (241, 590, 739) | (245, 811, 960)) {
        return;
    }
    let mut expected = [0; 961];
    expected[..length].copy_from_slice(native_reply.as_bytes());
    expected[length] = b'\n';
    healthmd_darwin_provider::observe_read_chunks(frame, page, &expected[..length + 1]);
}
