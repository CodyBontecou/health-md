#![forbid(unsafe_code)]

#[cfg(test)]
mod direct_denial_test_support;

pub mod mcp;
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub mod mcp_export_shadow;
pub mod onboarding;
pub mod pairing;
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-direct-query-shadow"))]
#[doc(hidden)]
pub mod query_shadow;
#[cfg(all(any(unix, all(windows, target_arch = "x86_64")), feature = "private-mcp-encrypted-fixture"))]
#[doc(hidden)]
pub mod synthetic_query_trust;
