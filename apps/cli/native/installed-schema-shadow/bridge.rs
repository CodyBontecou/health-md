// Compiled separately for the isolated one-operation Darwin provider.
// The CLI links only this safe, fixed-length function.
#![deny(unsafe_op_in_unsafe_fn)]

#[link(name = "healthmd_c1_provider", kind = "static")]
unsafe extern "C" {
    fn healthmd_c1_observe_installed_schema(expected: *const u8, length: usize);
}

pub fn observe_exact(expected: &[u8; 1762]) {
    // SAFETY: This slice remains valid for the call. The reviewed native
    // function checks the fixed length and borrows it only for a synchronous
    // comparison. The native ABI catches C++ exceptions and retains no pointer.
    unsafe { healthmd_c1_observe_installed_schema(expected.as_ptr(), expected.len()) }
}
