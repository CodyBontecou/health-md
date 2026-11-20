#pragma once
#if !defined(HEALTHMD_SYNTHETIC_QUOTA_INTEROP) || HEALTHMD_SYNTHETIC_QUOTA_INTEROP != 1
#error "Closed synthetic quota interoperability only; NOT lifecycle accounting or a production quota adapter."
#endif
#if !defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION) || HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION != 1
#error "Requires the retained synthetic identity publication capability, never production wiring."
#endif
#include "existing-identity-file.h"
#include <cstddef>
#include <memory>
#include <variant>
namespace healthmd_conformance {
// Diagnostic outcomes only. Never exposed to V8 or mapped into a replacement public quota API.
enum class SyntheticDirectoryFault { none, first_conversion, second_conversion };
enum class SyntheticQuotaResult { busy, unsupported_fixture_layout, unavailable };
#if defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) && HEALTHMD_SYNTHETIC_QUOTA_RECOVERY == 1
enum class SyntheticRecoveryLayoutResult { prepared, unavailable };
// Native synthetic barriers only. No caller path/name or public authority.
struct SyntheticRecoveryHooks {
  std::function<void()> after_reservation_opened;
  std::function<void()> after_recovery_before_own_lease;
};
#endif
class SyntheticOrdinaryQuotaLease final {
 public:
  using Result = std::variant<std::unique_ptr<SyntheticOrdinaryQuotaLease>, SyntheticQuotaResult>;
  // Nonblocking real root flock + one exact ordinary reservation. Only the empty/known
  // fixture layout is admitted. No general usage scan, free-space floor or class accounting.
  static Result tryForClosedSyntheticLayout(const ExistingIdentityRoot&, std::size_t exact_bytes,
      SyntheticDirectoryFault = SyntheticDirectoryFault::none) noexcept;
#if defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) && HEALTHMD_SYNTHETIC_QUOTA_RECOVERY == 1
  // Fixed six native storage leaves, before identity read/candidate/quota. Partial prefix
  // remains on failure, as incumbent preparation. Admitted root already owned0700.
  static SyntheticRecoveryLayoutResult prepareClosedRecoveryLayout(const ExistingIdentityRoot&) noexcept;
  // Separate closed tiny-layout recovery. Existing strict nonempty refusal stays unchanged.
  // Held-dir inode recheck/unlink is NOT atomic inode unlink or hostile same-UID protection.
  static Result tryForClosedRecoveryLayout(const ExistingIdentityRoot&, std::size_t exact_bytes,
      const SyntheticRecoveryHooks& = {}) noexcept;
#endif
  ~SyntheticOrdinaryQuotaLease();
  SyntheticOrdinaryQuotaLease(const SyntheticOrdinaryQuotaLease&) = delete;
  SyntheticOrdinaryQuotaLease& operator=(const SyntheticOrdinaryQuotaLease&) = delete;
  // Explicit fixture verification can observe cleanup failure; destructor is best effort.
  bool release() noexcept;
 private:
  struct State;
  explicit SyntheticOrdinaryQuotaLease(std::unique_ptr<State>) noexcept;
  std::unique_ptr<State> state_;
};
}
