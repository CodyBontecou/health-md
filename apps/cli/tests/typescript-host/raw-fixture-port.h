#pragma once
// Synthetic GET/codec composition only. Never selects a real credential API table.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#if !defined(HEALTHMD_RAW_FIXTURE) || HEALTHMD_RAW_FIXTURE != 1
#error "This port is only for the compile-time raw credential fixture mode."
#endif
#include "retained-context.h"
#include <cstdint>
namespace healthmd_conformance {
TrustResult loadRawFixtureTrust(const Uuid& owner, std::uint64_t& read_counter) noexcept;
}
