#pragma once
#if !defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION) || \
    HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION != 1
#error \
    "Native publication kernel is synthetic only; no production quota adapter exists."
#endif
#include <optional>

#include "codec/native-identity.h"
#include "existing-identity-file.h"
namespace healthmd_conformance {
struct IdentityCandidate {
  Uuid installation_id;
  std::int64_t utc_seconds;
};
struct PublishedIdentity {
  enum class Origin { created, existing_winner };
  Origin origin;
  healthmd_native_prototype::DecodedNativeIdentity decoded;
  std::vector<std::uint8_t> exact_bytes;
};
struct IdentityPublicationFailure {
  Failure code = Failure::direct_storage_unavailable;
  // True iff OUR link succeeded before failure. Not an assurance that an
  // unrelated publisher did not install a file. Never authorizes
  // deletion/reset.
  bool our_publication_may_exist = false;
};
using IdentityPublicationResult =
    std::variant<PublishedIdentity, IdentityPublicationFailure>;
// Native test fault frontiers only. Hooks never cross V8 or choose names/paths.
enum class IdentityPublicationFault { none, write, file_sync, directory_sync };
struct IdentityPublicationHooks {
  std::function<void()> after_root_verified;
  std::function<void()> before_link;
  std::function<void()> after_no_replace;
  IdentityPublicationFault fault = IdentityPublicationFault::none;
};
class IdentityPublication final {
 public:
  class SyntheticLease final {
   public:
    ~SyntheticLease() = default;
    SyntheticLease(SyntheticLease&&) noexcept = default;
    SyntheticLease& operator=(SyntheticLease&&) = delete;
    SyntheticLease(const SyntheticLease&) = delete;
    SyntheticLease& operator=(const SyntheticLease&) = delete;

   private:
    friend class IdentityPublication;
    SyntheticLease(std::shared_ptr<std::mutex> owner,
                   std::unique_lock<std::mutex> lock,
                   std::size_t bytes) noexcept;
    std::shared_ptr<std::mutex> owner_;
    std::unique_lock<std::mutex> lock_;
    std::size_t bytes_;
    bool consumed_ = false;
  };
  using LeaseResult = std::variant<SyntheticLease, IdentityPublicationFailure>;
  // Native OS providers only. No environment/discovery or JS-generated
  // identity.
  static std::optional<IdentityCandidate> normalCandidate() noexcept;
  static std::optional<std::vector<std::uint8_t>> serialize(
      const IdentityCandidate&) noexcept;
  // One-capability in-process test lease, deliberately NOT the incumbent shared
  // process quota protocol. Rejects second active lease on the same capability.
  static LeaseResult leaseForSyntheticTest(const ExistingIdentityRoot&,
                                           std::size_t exact_bytes) noexcept;
  static IdentityPublicationResult publish(
      const ExistingIdentityRoot&, SyntheticLease&, const IdentityCandidate&,
      const IdentityPublicationHooks& = {}) noexcept;

 private:
  static IdentityPublicationResult winner(int root, bool& missing) noexcept;
};
}  // namespace healthmd_conformance
