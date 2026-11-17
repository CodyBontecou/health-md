#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#include <cstdint>
#include <optional>
#include <string_view>
namespace healthmd_native_prototype {
struct NativeIdentityClock {
  std::int64_t unix_seconds;
  // Chrono leap seconds can retain a subsecond value >= 1,000,000,000.
  std::uint32_t nanos;
};
// Source-compatible with the pinned Chrono RFC3339 parser used by protocol::time.
// No Foundation parsing/roundtrip, no clock/OS calls, no normalization of the input.
std::optional<NativeIdentityClock> parseNativeIdentityClock(std::string_view input) noexcept;
}
