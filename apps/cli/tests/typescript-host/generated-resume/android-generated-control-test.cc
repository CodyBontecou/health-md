// Standalone native parser/output-refusal tests; no Node or child process invocation.
#include "android-generated-control.h"
#include "android-generated-receipt-check.h"
#include "android-generated-capture-vectors.h"
#include <cstdio>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>
namespace {
void Check(bool value) {
  if (!value)
    throw std::runtime_error("private control check failed");
}
std::string Change(std::string_view input, std::string_view before,
                   std::string_view after) {
  std::string changed(input);
  const auto found = changed.find(before);
  Check(found != std::string::npos);
  changed.replace(found, before.size(), after);
  return changed;
}
} // namespace
int main() {
  try {
    using namespace healthmd_generated_bridge;
    for (const auto &pair :
         {std::pair{kFrame1, kReceipt1}, std::pair{kFrame2, kReceipt2}}) {
      ReceiptMetadata metadata;
      Check(ParseControl(pair.first, metadata));
      Check(ReceiptObservationValid(metadata, pair.second.data(),
                                    pair.second.size(), 0, 0, true));
      Check(!ReceiptObservationValid(metadata, nullptr, pair.second.size(), 0,
                                     0, true));
      Check(!ReceiptObservationValid(metadata, pair.second.data(),
                                     pair.second.size(), 1, 0, true));
      Check(!ReceiptObservationValid(metadata, pair.second.data(),
                                     pair.second.size(), 0, 1, true));
      Check(!ReceiptObservationValid(metadata, pair.second.data(),
                                     pair.second.size(), 0, 0, false));
      Check(!ReceiptObservationValid(metadata, pair.second.data(),
                                     pair.second.size() - 1, 0, 0, true));
      auto extra = std::string(pair.second) + "x";
      Check(!ReceiptObservationValid(metadata, extra.data(), extra.size(), 0, 0,
                                     true));
      auto wrong = std::string(pair.second);
      wrong[0] ^= 1;
      Check(!ReceiptObservationValid(metadata, wrong.data(), wrong.size(), 0, 0,
                                     true));
      for (const auto &input : std::vector<std::string>{
               std::string(pair.first) + "\n", std::string(pair.first) + "{}",
               std::string(pair.first.substr(0, pair.first.size() - 1)),
               Change(pair.first, "\"committedBytes\":\"5\"",
                      "\"committedBytes\":\"6\""),
               Change(pair.first, "\"stage\":\"awaiting_peer_acknowledgement\"",
                      "\"stage\":\"paused\""),
               Change(pair.first, "\"productId\":\"generated_files_v1\"",
                      "\"productId\":\"android_provider_native_snapshot_v1\""),
               Change(pair.first, "\"writeMode\":\"append\"",
                      "\"writeMode\":\"overwrite\""),
               Change(pair.first, "\"receipt\":{",
                      "\"receipt\":{\"extra\":null,"),
               Change(pair.first, "\"version\":1,\"writeMode\"",
                      "\"version\":1,\"version\":1,\"writeMode\""),
               Change(pair.first, "\"byteCount\":\"475\"",
                      "\"byteCount\":\"0475\""),
               Change(pair.first, "\"byteCount\":\"475\"",
                      "\"byteCount\":\"65537\""),
               Change(pair.first, "\"byteCount\":\"475\"",
                      "\"byteCount\":\"0\""),
               Change(pair.first, "\"byteCount\":\"475\"", "\"byteCount\":475"),
               " " + std::string(pair.first), std::string(1025, 'x')}) {
        ReceiptMetadata refused;
        Check(!ParseControl(input, refused));
      }
      auto upper = std::string(pair.first);
      const auto hash = upper.find("\"sha256\":\"") + 10;
      Check(hash < upper.size());
      upper[hash] = 'G';
      ReceiptMetadata refused;
      Check(!ParseControl(upper, refused));
    }
    std::fputs("private generated control checks passed\n", stdout);
    return 0;
  } catch (...) {
    std::fputs("private generated control check failed\n", stderr);
    return 1;
  }
}
