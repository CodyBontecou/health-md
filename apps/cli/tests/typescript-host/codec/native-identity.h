#pragma once
// Synthetic existing-identity decoding only. No discovery, creation or writes.
#include "native-identity-clock.h"
#include "retained-context.h"
#include <string>
#include <string_view>
#include <variant>
namespace healthmd_native_prototype {
struct DecodedNativeIdentity {
  healthmd_conformance::Identity identity;
  NativeIdentityClock created_at;
  // Decoded original JSON string, not a formatter roundtrip. The caller also
  // preserves the original file bytes; reading never authorizes rewriting them.
  std::string created_at_input;
};
using NativeIdentityResult = std::variant<DecodedNativeIdentity, healthmd_conformance::Failure>;
// All syntax/model/version/nil UUID/time failures map to storage_unavailable.
// Unknown fields retain actual Serde IgnoredAny semantics, including invalid
// UTF8 only in skipped values. Known strings/keys use their original byte spans.
NativeIdentityResult decodeNativeIdentity(std::string_view raw) noexcept;
}
