#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace healthmd_conformance {
inline constexpr std::size_t kHelperFrameLimit = 1048576;
inline constexpr std::string_view kHelperGetRequest =
    "{\"version\":1,\"operation\":\"get\",\"account\":\"trust-state-v1\"}";
enum class HelperGetKind { missing, value, native_failure };
struct HelperGetReply {
  HelperGetKind kind = HelperGetKind::native_failure;
  std::vector<std::uint8_t> bytes;
};
bool admitHelperGetRequest(std::string_view frame) noexcept;
// nullopt is an invalid/overlong frame, distinct from a valid native failure.
std::optional<HelperGetReply> decodeHelperGetReply(std::string_view frame) noexcept;
std::optional<std::string> encodeHelperGetReply(const HelperGetReply& reply) noexcept;
}
