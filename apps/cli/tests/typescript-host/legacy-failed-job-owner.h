#pragma once
#if !defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_STATUS) || \
    HEALTHMD_SYNTHETIC_LEGACY_FAILED_STATUS != 1
#error \
    "Private synthetic legacy status only; no product dispatch or credentials."
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER) && \
    defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
#error "Select one private job router."
#endif
#include <memory>
#include <optional>
#include <string>
#include <variant>
namespace healthmd_conformance {
struct LegacyFailedJobView {
  std::string job_id, session_id, created_at, updated_at, expires_at;
  std::string committed_bytes, committed_partitions, processed_days;
  std::optional<std::string> total_days;
};
struct LegacyFailedJobResumeRefusal {
  std::string job_id;
};
struct LegacyExpiredJobOutcome {
  std::string job_id;
};
struct LegacyFailedJobStats {
  unsigned dispatches = 0, spawned = 0, reaped = 0;
  int child_exit = -1;
  int child_pid = -1;
};
class LegacyFailedJobOwner final {
 public:
  static std::unique_ptr<LegacyFailedJobOwner> open() noexcept;
  ~LegacyFailedJobOwner();
  LegacyFailedJobOwner(const LegacyFailedJobOwner&) = delete;
  LegacyFailedJobOwner& operator=(const LegacyFailedJobOwner&) = delete;
  // Exactly one zero-argument native bridge invocation. No paths/argv/provider
  // selectors come from JavaScript. Native proof checks one actual Rust
  // jobread.
  std::optional<LegacyFailedJobView> load() noexcept;
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
  std::optional<LegacyFailedJobResumeRefusal> refuseResume() noexcept;
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
  std::optional<LegacyExpiredJobOutcome> expiryOutcome(bool resume) noexcept;
#endif
  LegacyFailedJobStats stats() const noexcept;

 private:
  using Reply = std::variant<LegacyFailedJobView, LegacyFailedJobResumeRefusal,
                             LegacyExpiredJobOutcome>;
  std::optional<Reply> invoke(bool resume) noexcept;
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit LegacyFailedJobOwner(std::unique_ptr<Impl>);
};
}  // namespace healthmd_conformance
