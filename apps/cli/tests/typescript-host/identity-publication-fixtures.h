#pragma once
// Actual Rust public IdentityStore outputs. Native inputs derived by independent
// retained codec; implementation receives typed UUID/UTC seconds, never this text.
#include <array>
#include <string_view>
inline constexpr std::array<std::string_view,3> publication_oracle_fixtures={
 "{\"version\":1,\"installationID\":\"5EA4E5F0-2274-4213-84D5-283072B250F2\",\"createdAt\":\"2026-11-18T00:14:52Z\"}",
 "{\"version\":1,\"installationID\":\"4289422D-2053-46AA-96C9-B351A27EFF0F\",\"createdAt\":\"2026-11-18T00:14:52Z\"}",
 "{\"version\":1,\"installationID\":\"2DE691C9-FFDD-4B50-A235-BA688D73FE18\",\"createdAt\":\"2026-11-18T00:14:52Z\"}",
};
