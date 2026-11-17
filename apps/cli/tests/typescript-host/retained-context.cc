#include "retained-context.h"
#include <algorithm>
#include <utility>

namespace healthmd_conformance {
namespace {
bool nil(const Uuid& id) noexcept {
  return std::all_of(id.begin(), id.end(), [](std::uint8_t byte) { return byte == 0; });
}
std::string publicUuid(const Uuid& id) {
  constexpr char digits[] = "0123456789abcdef";
  std::string result;
  result.reserve(36);
  for (std::size_t index = 0; index < id.size(); ++index) {
    if (index == 4 || index == 6 || index == 8 || index == 10) result.push_back('-');
    result.push_back(digits[id[index] >> 4]);
    result.push_back(digits[id[index] & 15]);
  }
  return result;
}
// trust.rs TrustedClient::is_valid: preserve exact predicate/short-circuit order.
bool valid(const Client& client) noexcept {
  return !nil(client.installation_id) && !client.display_name.empty() &&
         (client.platform == Platform::absent || client.platform == Platform::ios || client.platform == Platform::android) &&
         client.reconnect_secret.size() == 32;
}
}  // namespace

const char* failureCode(Failure failure) noexcept {
  switch (failure) {
    case Failure::direct_trust_invalid: return "direct_trust_invalid";
    case Failure::direct_storage_unavailable: return "direct_storage_unavailable";
    case Failure::direct_storage_outcome_unknown: return "direct_storage_outcome_unknown";
  }
  return "direct_storage_unavailable";
}
MemoryProvider::MemoryProvider(IdentityResult identity, TrustResult trust)
    : identity_(std::move(identity)), trust_(std::move(trust)) {}
void MemoryProvider::setTrust(TrustResult trust) {
  const std::lock_guard<std::mutex> lock(mutex_);
  trust_ = std::move(trust);
}
std::uint64_t MemoryProvider::identityReads() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  return identity_reads_;
}
std::uint64_t MemoryProvider::trustReads() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  return trust_reads_;
}
RetainedContext::RetainedContext(Uuid owner, std::shared_ptr<MemoryProvider> provider)
    : owner_(owner), provider_(std::move(provider)) {}
RetainedContext::OpenResult RetainedContext::open(std::shared_ptr<MemoryProvider> provider) noexcept {
  try {
    if (!provider) return Failure::direct_storage_unavailable;
    const std::lock_guard<std::mutex> lock(provider->mutex_);
    ++provider->identity_reads_;
    if (const auto* error = std::get_if<Failure>(&provider->identity_)) return *error;
    const auto& identity = std::get<Identity>(provider->identity_);
    // storage.rs ClientIdentity::validate; no version/variant restrictions on UUID.
    if (identity.version != 1 || nil(identity.installation_id)) return Failure::direct_storage_unavailable;
    return std::unique_ptr<RetainedContext>(new RetainedContext(identity.installation_id, provider));
  } catch (...) {
    return Failure::direct_storage_unavailable;
  }
}
SnapshotResult RetainedContext::snapshot() const noexcept {
  try {
    const std::lock_guard<std::mutex> lock(provider_->mutex_);
    ++provider_->trust_reads_;
    if (const auto* error = std::get_if<Failure>(&provider_->trust_)) return *error;
    const auto* trust = std::get_if<TrustState>(&provider_->trust_);
    if (trust == nullptr && !std::holds_alternative<std::monostate>(provider_->trust_)) {
      return Failure::direct_storage_unavailable;
    }
    // TrustStore::load: missing record is empty with SAME retained owner; never reset/save.
    if (trust != nullptr && (trust->owner_installation_id != owner_ ||
        !std::all_of(trust->clients.begin(), trust->clients.end(), valid))) {
      return Failure::direct_trust_invalid;
    }
    Metadata result{publicUuid(owner_), {}};
    if (trust != nullptr) {
      result.sources.reserve(trust->clients.size());
      for (const auto& client : trust->clients) {
        // Byte-length-preserving native copies; no secret, wake or legacy-Mac field.
        result.sources.push_back({publicUuid(client.installation_id), client.display_name,
            client.platform, client.paired_at, client.last_connected_at});
      }
    }
    return result;
  } catch (...) {
    return Failure::direct_storage_unavailable;
  }
}
}  // namespace healthmd_conformance
