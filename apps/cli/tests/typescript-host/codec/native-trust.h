#pragma once
// Synthetic read-only trust decoder prototype; not a persistence/mutation model.
#include "native-codec.h"
#include "retained-context.h"
#include <variant>
#include <vector>
namespace healthmd_native_prototype {
struct DecodedWakeClock {
  AppleDate enrolled;
  std::size_t key_byte_count;
};
struct DecodedClientClocks {
  AppleDate paired;
  AppleDate last_connected;
  std::optional<DecodedWakeClock> wake;
};
struct DecodedTrust {
  healthmd_conformance::TrustState trust;
  std::vector<DecodedClientClocks> clocks;
  bool legacy_mac_present = false;
};
using NativeTrustResult = std::variant<DecodedTrust, healthmd_conformance::Failure>;
// Caller supplies a retained, validated native identity. Raw credential UTF8
// failures map to storage_unavailable before JSON decoding. JSON/model/owner
// failures map to trust_invalid. No raw bytes or decoded secrets cross into V8.
NativeTrustResult decodeNativeTrust(std::string_view raw,
    const healthmd_conformance::Uuid& retained_owner) noexcept;
}
