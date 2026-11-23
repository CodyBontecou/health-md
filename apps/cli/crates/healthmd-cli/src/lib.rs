#![forbid(unsafe_code)]

#[cfg(test)]
mod direct_denial_test_support;

pub mod mcp;
pub mod onboarding;
pub mod pairing;
#[cfg(all(unix, feature = "private-direct-query-shadow"))]
#[doc(hidden)]
pub mod query_shadow;
