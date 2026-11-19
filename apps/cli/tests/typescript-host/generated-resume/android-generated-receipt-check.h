#pragma once
#include "android-generated-control.h"
#include <CommonCrypto/CommonDigest.h>
#include <array>
#include <string_view>

namespace healthmd_generated_bridge {
inline bool ReceiptObservationValid(const ReceiptMetadata &expected,
                                    const char *bytes, std::size_t size,
                                    int child_exit, std::size_t stderr_bytes,
                                    bool descriptor_stable) {
  if (bytes == nullptr || child_exit != 0 || stderr_bytes != 0 ||
      !descriptor_stable || expected.bytes == 0 ||
      expected.bytes > kMaximumReceiptBytes || size != expected.bytes ||
      expected.sha256.size() != 64)
    return false;
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> hash{};
  if (CC_SHA256(bytes, static_cast<CC_LONG>(size), hash.data()) == nullptr)
    return false;
  constexpr char digits[] = "0123456789abcdef";
  for (std::size_t index = 0; index < hash.size(); ++index)
    if (expected.sha256[index * 2] != digits[hash[index] >> 4] ||
        expected.sha256[index * 2 + 1] != digits[hash[index] & 15])
      return false;
  return true;
}
} // namespace healthmd_generated_bridge
