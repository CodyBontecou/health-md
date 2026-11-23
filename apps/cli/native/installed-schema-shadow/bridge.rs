// Compiled separately for the isolated one-operation Darwin provider.
// The CLI links only the safe, fixed-length observer selected for this build.
#![deny(unsafe_op_in_unsafe_fn)]

#[cfg(healthmd_c1_mcp_catalog_shadow_bridge)]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_mcp_catalog(
        frame: *const u8,
        frame_length: usize,
        page: *const u8,
        page_length: usize,
        expected: *const u8,
        expected_length: usize,
    );
}

#[cfg(healthmd_c1_mcp_catalog_shadow_bridge)]
pub fn observe_catalog(frame: &[u8; 103], page: &[u8; 2523], expected: &[u8; 2909]) {
    // SAFETY: All slices are valid during the synchronous call. The native
    // function checks the fixed lengths, retains no pointers and catches exceptions.
    unsafe {
        healthmd_c1_observe_installed_mcp_catalog(
            frame.as_ptr(),
            frame.len(),
            page.as_ptr(),
            page.len(),
            expected.as_ptr(),
            expected.len(),
        )
    }
}

#[cfg(healthmd_c1_mcp_records_shadow_bridge)]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_mcp_records(
        frame: *const u8,
        frame_length: usize,
        page: *const u8,
        page_length: usize,
        expected: *const u8,
        expected_length: usize,
    );
}

#[cfg(healthmd_c1_mcp_records_shadow_bridge)]
pub fn observe_records(frame: &[u8; 161], page: &[u8; 1917], expected: &[u8; 2209]) {
    // SAFETY: All slices are valid during the synchronous call. The native
    // function checks the fixed lengths, retains no pointers and catches exceptions.
    unsafe {
        healthmd_c1_observe_installed_mcp_records(
            frame.as_ptr(),
            frame.len(),
            page.as_ptr(),
            page.len(),
            expected.as_ptr(),
            expected.len(),
        )
    }
}

#[cfg(healthmd_c1_mcp_artifacts_shadow_bridge)]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_mcp_artifacts(
        frame: *const u8,
        frame_length: usize,
        page: *const u8,
        page_length: usize,
        expected: *const u8,
        expected_length: usize,
    );
}

#[cfg(healthmd_c1_mcp_artifacts_shadow_bridge)]
pub fn observe_artifacts(frame: &[u8; 105], page: &[u8; 1971], expected: &[u8; 2283]) {
    // SAFETY: All slices are valid during the synchronous call. The native
    // function checks the fixed lengths, retains no pointers and catches exceptions.
    unsafe {
        healthmd_c1_observe_installed_mcp_artifacts(
            frame.as_ptr(),
            frame.len(),
            page.as_ptr(),
            page.len(),
            expected.as_ptr(),
            expected.len(),
        )
    }
}

#[cfg(healthmd_c1_mcp_read_chunks_shadow_bridge)]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_mcp_read_chunks(
        frame: *const u8,
        frame_length: usize,
        page: *const u8,
        page_length: usize,
        expected: *const u8,
        expected_length: usize,
    );
}

#[cfg(healthmd_c1_mcp_read_chunks_shadow_bridge)]
pub fn observe_read_chunks(frame: &[u8], page: &[u8], expected: &[u8]) {
    // SAFETY: All slices are valid during the synchronous call. The native
    // function checks the fixed lengths, retains no pointers and catches exceptions.
    unsafe {
        healthmd_c1_observe_installed_mcp_read_chunks(
            frame.as_ptr(),
            frame.len(),
            page.as_ptr(),
            page.len(),
            expected.as_ptr(),
            expected.len(),
        )
    }
}

#[cfg(healthmd_c1_mcp_initialize_shadow_bridge)]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_mcp_initialize(
        frame: *const u8,
        frame_length: usize,
        expected: *const u8,
        expected_length: usize,
    );
}

#[cfg(healthmd_c1_mcp_initialize_shadow_bridge)]
pub fn observe_initialize(frame: &[u8; 106], expected: &[u8; 535]) {
    // SAFETY: Both references are valid for this synchronous call. The native
    // function checks their lengths, retains no pointers and catches exceptions.
    unsafe {
        healthmd_c1_observe_installed_mcp_initialize(
            frame.as_ptr(),
            frame.len(),
            expected.as_ptr(),
            expected.len(),
        )
    }
}

#[cfg(not(any(
    healthmd_c1_mcp_initialize_shadow_bridge,
    healthmd_c1_mcp_catalog_shadow_bridge,
    healthmd_c1_mcp_records_shadow_bridge,
    healthmd_c1_mcp_artifacts_shadow_bridge,
    healthmd_c1_mcp_read_chunks_shadow_bridge
)))]
#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    #[cfg_attr(
        healthmd_c1_query_catalog_shadow_bridge,
        link_name = "healthmd_c1_observe_installed_query_catalog"
    )]
    #[cfg_attr(
        not(healthmd_c1_query_catalog_shadow_bridge),
        link_name = "healthmd_c1_observe_installed_schema"
    )]
    fn observe_installed_exact(expected: *const u8, length: usize);
}

#[cfg(all(
    not(any(
        healthmd_c1_mcp_initialize_shadow_bridge,
        healthmd_c1_mcp_catalog_shadow_bridge,
        healthmd_c1_mcp_records_shadow_bridge,
        healthmd_c1_mcp_artifacts_shadow_bridge,
        healthmd_c1_mcp_read_chunks_shadow_bridge
    )),
    healthmd_c1_query_catalog_shadow_bridge
))]
const EXPECTED_BYTES: usize = 5576;
#[cfg(not(any(
    healthmd_c1_mcp_initialize_shadow_bridge,
    healthmd_c1_mcp_catalog_shadow_bridge,
    healthmd_c1_mcp_records_shadow_bridge,
    healthmd_c1_mcp_artifacts_shadow_bridge,
    healthmd_c1_mcp_read_chunks_shadow_bridge,
    healthmd_c1_query_catalog_shadow_bridge
)))]
const EXPECTED_BYTES: usize = 1762;

#[cfg(not(any(
    healthmd_c1_mcp_initialize_shadow_bridge,
    healthmd_c1_mcp_catalog_shadow_bridge,
    healthmd_c1_mcp_records_shadow_bridge,
    healthmd_c1_mcp_artifacts_shadow_bridge,
    healthmd_c1_mcp_read_chunks_shadow_bridge
)))]
pub fn observe_exact(expected: &[u8; EXPECTED_BYTES]) {
    // SAFETY: This slice remains valid for the call. The reviewed native
    // function checks the fixed length and borrows it only for a synchronous
    // comparison. The native ABI catches C++ exceptions and retains no pointer.
    unsafe { observe_installed_exact(expected.as_ptr(), expected.len()) }
}
