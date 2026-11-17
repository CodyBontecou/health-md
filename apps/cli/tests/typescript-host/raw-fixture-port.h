#pragma once
// Synthetic GET/codec composition only. Never selects a real credential API table.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#if !defined(HEALTHMD_RAW_FIXTURE) || HEALTHMD_RAW_FIXTURE != 1
#error "This port is only for the compile-time raw credential fixture mode."
#endif
#include "retained-context.h"
#include "macos-trust-reader.h"
#include <cstdint>
namespace healthmd_conformance {
MacosTrustReadResult readRawFixtureCredential(std::uint64_t& read_counter) noexcept;
TrustResult decodeRawFixtureTrust(const MacosTrustReadResult& raw, const Uuid& owner) noexcept;
TrustResult loadRawFixtureTrust(const Uuid& owner, std::uint64_t& read_counter) noexcept;
}
