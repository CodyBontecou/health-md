#pragma once
#include <v8.h>

#include "legacy-failed-job-owner.h"
namespace healthmd_conformance {
// Must outlive V8 callbacks/environment. No retained V8 handles; owner closes
// at teardown. Fixed one-shot native owner, never JS-selected
// executable/argv/path.
class LegacyFailedJobBinding final {
 public:
  static std::unique_ptr<LegacyFailedJobBinding> install(
      v8::Local<v8::Context>);
  ~LegacyFailedJobBinding();
  LegacyFailedJobStats stats() const noexcept;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit LegacyFailedJobBinding(std::unique_ptr<Impl>);
};
}  // namespace healthmd_conformance
