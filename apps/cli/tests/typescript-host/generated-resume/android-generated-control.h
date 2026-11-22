#pragma once
// Closed canonical native diagnostic frame; this is not a general JSON decoder.
#include <array>
#include <cstddef>
#include <string>
#include <string_view>

namespace healthmd_generated_bridge {
inline constexpr std::size_t kMaximumControlBytes = 1024;
inline constexpr std::size_t kMaximumReceiptBytes = 65536;
struct ReceiptMetadata {
  std::size_t bytes = 0;
  std::string decimal_bytes;
  std::string sha256;
};
#if defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_MERGE_MARKDOWN) && \
    defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_OVERWRITE)
#error "Select one private generated-file mode"
#endif
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND) && \
    (defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_MERGE_MARKDOWN) || \
     defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_OVERWRITE))
#error "Select one private generated-file mode"
#endif

inline bool ParsePostInstallFrontier(std::string_view frame) noexcept {
  constexpr std::string_view expected = "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"5\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receiptPresent\":false,\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"transferring\",\"version\":1,\"writeMode\":\"append\"}\n";
  return frame == expected;
}

inline bool ParseControl(std::string_view frame, ReceiptMetadata &output) {
#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)
  constexpr std::string_view prefix = "{\"byteCount\":\"";
  constexpr std::string_view middle = "\",\"sha256\":\"";
  constexpr std::string_view suffix = "\",\"version\":1}\n";
#else
  constexpr std::string_view prefix =
      "{\"artifactSchema\":\"healthmd.generated-files\","
      "\"artifactSchemaMajor\":1,"
#if defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_MERGE_MARKDOWN)
      "\"committedBytes\":\"97\",\"committedPartitions\":1,"
#else
      "\"committedBytes\":\"5\",\"committedPartitions\":1,"
#endif
      "\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":"
      "2,"
      "\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"";
  constexpr std::string_view middle =
      "\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"";
  constexpr std::string_view suffix =
      "\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_"
      "device_settings\","
      "\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":"
#if defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_MERGE_MARKDOWN)
      "\"merge_markdown\"}\n";
#elif defined(HEALTHMD_SYNTHETIC_GENERATED_RESUME_OVERWRITE)
      "\"overwrite\"}\n";
#else
      "\"append\"}\n";
#endif
#endif
  if (frame.size() > kMaximumControlBytes || !frame.starts_with(prefix))
    return false;
  frame.remove_prefix(prefix.size());
  const auto quote = frame.find('"');
  if (quote == std::string_view::npos || quote < 1 || quote > 5)
    return false;
  const auto decimal = frame.substr(0, quote);
  if (decimal.front() == '0')
    return false;
  std::size_t count = 0;
  for (char digit : decimal) {
    if (digit < '0' || digit > '9')
      return false;
    count = count * 10 + static_cast<std::size_t>(digit - '0');
  }
  if (count == 0 || count > kMaximumReceiptBytes)
    return false;
  frame.remove_prefix(quote);
  if (!frame.starts_with(middle))
    return false;
  frame.remove_prefix(middle.size());
  if (frame.size() != 64 + suffix.size())
    return false;
  const auto hash = frame.substr(0, 64);
  for (char value : hash)
    if (!((value >= '0' && value <= '9') || (value >= 'a' && value <= 'f')))
      return false;
  if (frame.substr(64) != suffix)
    return false;
  output = ReceiptMetadata{count, std::string(decimal), std::string(hash)};
  return true;
}
} // namespace healthmd_generated_bridge
