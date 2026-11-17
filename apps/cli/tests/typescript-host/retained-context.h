#pragma once
// Synthetic typed-memory conformance only. Not a persisted trust parser or OS store.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#include <array>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <variant>
#include <vector>

namespace healthmd_conformance {
using Uuid = std::array<std::uint8_t, 16>;
enum class Failure { direct_trust_invalid, direct_storage_unavailable, direct_storage_outcome_unknown };
const char* failureCode(Failure failure) noexcept;
enum class Platform { absent, ios, android, cli };
struct Identity {
  std::uint16_t version = 1;
  Uuid installation_id{};
};
// Native typed inputs only: names/date strings are already valid native strings;
// dates and order are opaque here. No UUID parsing, date formatting or sorting occurs.
struct Client {
  Uuid installation_id{};
  std::string display_name;
  Platform platform = Platform::absent;
  std::vector<std::uint8_t> reconnect_secret;
  std::string paired_at;
  std::string last_connected_at;
};
struct TrustState {
  Uuid owner_installation_id{};
  std::vector<Client> clients;
};
using IdentityResult = std::variant<Identity, Failure>;
using TrustResult = std::variant<std::monostate, TrustState, Failure>;
struct SourceMetadata {
  std::string installation_id;
  std::string display_name;
  Platform platform = Platform::absent;
  std::string paired_at;
  std::string last_connected_at;
};
struct Metadata {
  std::string installation_id;
  std::vector<SourceMetadata> sources;
};
using SnapshotResult = std::variant<Metadata, Failure>;

class RetainedContext;
// Test-injected memory only; no public reader returns native secret-bearing payloads.
class MemoryProvider final {
 public:
  MemoryProvider(IdentityResult identity, TrustResult trust);
  void setTrust(TrustResult trust);
  std::uint64_t identityReads() const;
  std::uint64_t trustReads() const;
 private:
  friend class RetainedContext;
  mutable std::mutex mutex_;
  IdentityResult identity_;
  TrustResult trust_;
  std::uint64_t identity_reads_ = 0;
  std::uint64_t trust_reads_ = 0;
};

class RetainedContext final {
 public:
  using OpenResult = std::variant<std::unique_ptr<RetainedContext>, Failure>;
  static OpenResult open(std::shared_ptr<MemoryProvider> provider) noexcept;
  SnapshotResult snapshot() const noexcept;
  RetainedContext(const RetainedContext&) = delete;
  RetainedContext& operator=(const RetainedContext&) = delete;
 private:
  RetainedContext(Uuid owner, std::shared_ptr<MemoryProvider> provider);
  const Uuid owner_;
  const std::shared_ptr<MemoryProvider> provider_;
};
}  // namespace healthmd_conformance
