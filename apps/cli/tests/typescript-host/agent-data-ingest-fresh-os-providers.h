#pragma once
#include "agent-data-ingest-fresh-store.h"
#include <cstdint>
#include <optional>
#include <string>

namespace healthmd_conformance {

/** Pure formatter for ordinary native POSIX clock values, matching replay utcNow/Chrono AutoSi.
 * Fractional nanoseconds are preserved at 0/3/6/9 digits, UTC offset is +00:00. Scope is year
 * 0000..9999 and nanoseconds below 1e9; encoded leap instants and extended years are not OS-clock
 * profile inputs. No clock/random value is sampled and no file or environment API is exposed by
 * this seam.
 */
std::optional<std::string> formatFreshUtcTimestamp(std::int64_t epoch_seconds,
                                                   std::uint32_t nanoseconds) noexcept;

/** Native-only ordinary macOS UUIDv4/CLOCK_REALTIME providers; no runtime inputs/overrides.
 * Each timestamp callback reads the OS independently at its owning source call site. No caching,
 * monotonicity/uniqueness adjustment, fallback RNG/clock or fault hook is installed. These outputs
 * are metadata, not a signed credential principal or a credential-identity upgrade proof.
 */
NativeFreshProviders nativeFreshOsProviders();

} // namespace healthmd_conformance
