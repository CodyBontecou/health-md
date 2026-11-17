#pragma once
// Synthetic native compatibility prototype only; never reads stores or crosses V8.
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
namespace healthmd_native_prototype {
// Input is an already UTF-8-valid JSON value slice. Unknown escapes retain
// serde_json ignore-value semantics (including ignored lone surrogates).
bool validIgnoredJsonValue(std::string_view input) noexcept;
// Exact default serde_json 1.0.151 numeric conversion. Reject malformed/nonfinite.
std::optional<double> rustF64(std::string_view number) noexcept;
struct AppleDate {
  std::int64_t unix_seconds;
  std::uint32_t nanos;
  std::uint64_t parsed_f64_bits;
  std::string utc_seconds;
};
std::optional<AppleDate> parseAppleDate(std::string_view number) noexcept;
}
