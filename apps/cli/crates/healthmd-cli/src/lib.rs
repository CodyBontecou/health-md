#![forbid(unsafe_code)]

#[cfg(test)]
mod direct_denial_test_support;

pub mod mcp;
#[cfg(all(unix, feature = "private-mcp-export-result-shadow"))]
#[doc(hidden)]
pub mod mcp_export_shadow;
pub mod onboarding;
pub mod pairing;
#[cfg(all(unix, feature = "private-direct-query-shadow"))]
#[doc(hidden)]
pub mod query_shadow;
