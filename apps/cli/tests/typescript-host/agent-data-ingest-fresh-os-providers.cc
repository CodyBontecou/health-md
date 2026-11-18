// Ordinary native provider companion for the private fresh-store conformance slice.
// Timestamp formatting source: replay utcNow and Chrono 0.4.45 AutoSi/+00:00 call semantics.
#include "agent-data-ingest-fresh-os-providers.h"
#include <cstdio>
#include <ctime>
#include <stdexcept>
#include <utility>
#include <uuid/uuid.h>

namespace healthmd_conformance {

std::optional<std::string> formatFreshUtcTimestamp(std::int64_t epoch_seconds,
                                                   std::uint32_t nanoseconds) noexcept {
  try {
    if (nanoseconds >= 1000000000 || !std::in_range<time_t>(epoch_seconds))
      return std::nullopt;
    const auto seconds = static_cast<time_t>(epoch_seconds);
    tm utc{};
    if (!gmtime_r(&seconds, &utc) || utc.tm_year < -1900 || utc.tm_year > 8099)
      return std::nullopt;
    // Check tm_year before addition: a far-out gmtime result must not overflow signed int.
    const int year = utc.tm_year + 1900;
    char base[32];
    const int count =
        std::snprintf(base, sizeof base, "%04d-%02d-%02dT%02d:%02d:%02d", year, utc.tm_mon + 1,
                      utc.tm_mday, utc.tm_hour, utc.tm_min, utc.tm_sec);
    if (count != 19)
      return std::nullopt;
    std::string result(base, 19);
    if (nanoseconds != 0) {
      const int digits = nanoseconds % 1000000 == 0 ? 3 : nanoseconds % 1000 == 0 ? 6 : 9;
      const auto fraction = digits == 3   ? nanoseconds / 1000000
                            : digits == 6 ? nanoseconds / 1000
                                          : nanoseconds;
      char suffix[16];
      const int written = std::snprintf(suffix, sizeof suffix, ".%0*u", digits, fraction);
      if (written != digits + 1)
        return std::nullopt;
      result.append(suffix, static_cast<std::size_t>(written));
    }
    return result + "+00:00";
  } catch (...) {
    return std::nullopt;
  }
}

namespace {
std::string ordinaryStoreId() {
  uuid_t value{};
  uuid_generate_random(value);
  if ((value[6] & 0xf0) != 0x40 || (value[8] & 0xc0) != 0x80)
    throw std::runtime_error("native fresh UUID unavailable");
  uuid_string_t text{};
  uuid_unparse_lower(value, text);
  std::string result;
  result.reserve(32);
  for (std::size_t i = 0; i < 36; ++i) {
    const char character = text[i];
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (character != '-')
        throw std::runtime_error("native fresh UUID unavailable");
    } else {
      if (!((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')))
        throw std::runtime_error("native fresh UUID unavailable");
      result += character;
    }
  }
  if (text[36] != '\0' || result.size() != 32)
    throw std::runtime_error("native fresh UUID unavailable");
  return result;
}

std::string ordinaryTimestamp() {
  timespec value{};
  if (clock_gettime(CLOCK_REALTIME, &value) != 0 || value.tv_nsec < 0 ||
      value.tv_nsec >= 1000000000 || !std::in_range<std::int64_t>(value.tv_sec))
    throw std::runtime_error("native fresh clock unavailable");
  auto formatted = formatFreshUtcTimestamp(static_cast<std::int64_t>(value.tv_sec),
                                           static_cast<std::uint32_t>(value.tv_nsec));
  if (!formatted)
    throw std::runtime_error("native fresh clock unavailable");
  return std::move(*formatted);
}
} // namespace

NativeFreshProviders nativeFreshOsProviders() {
  NativeFreshProviders result;
  result.store_id = [] { return ordinaryStoreId(); };
  result.first_imported_at = [] { return ordinaryTimestamp(); };
  result.partition_accepted_at = [] { return ordinaryTimestamp(); };
  return result;
}

} // namespace healthmd_conformance
