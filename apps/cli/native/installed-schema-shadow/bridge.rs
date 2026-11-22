// Compiled separately for the isolated one-operation Darwin provider.
// The CLI links only this safe, fixed-length function.
#![deny(unsafe_op_in_unsafe_fn)]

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

#[cfg(healthmd_c1_query_catalog_shadow_bridge)]
const EXPECTED_BYTES: usize = 5576;
#[cfg(not(healthmd_c1_query_catalog_shadow_bridge))]
const EXPECTED_BYTES: usize = 1762;

pub fn observe_exact(expected: &[u8; EXPECTED_BYTES]) {
    // SAFETY: This slice remains valid for the call. The reviewed native
    // function checks the fixed length and borrows it only for a synchronous
    // comparison. The native ABI catches C++ exceptions and retains no pointer.
    unsafe { observe_installed_exact(expected.as_ptr(), expected.len()) }
}
