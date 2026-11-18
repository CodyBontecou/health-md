#pragma once
// Synthetic native authority prototype only. Never discovers a user's directory.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#if !defined(__APPLE__)
#error "First existing identity capability conformance is macOS-only."
#endif
#include "retained-context.h"
#include <functional>
#include <memory>
#if defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION)
#include <mutex>
#endif
#include <string>
#include <variant>
#include <vector>
namespace healthmd_conformance {
using IdentityFileBytes = std::variant<std::vector<std::uint8_t>, Failure>;
class ExistingIdentityRoot;
class ExistingIdentityFile final {
 public:
  ~ExistingIdentityFile();
  ExistingIdentityFile(ExistingIdentityFile&&) noexcept;
  ExistingIdentityFile& operator=(ExistingIdentityFile&&) noexcept;
  ExistingIdentityFile(const ExistingIdentityFile&) = delete;
  ExistingIdentityFile& operator=(const ExistingIdentityFile&) = delete;
  // Unbounded like incumbent fs::read; allocation/I/O failures fail closed. Uses
  // the admitted descriptor, not a reopened path. No coherent in-place snapshot claim.
  IdentityFileBytes readAll() const noexcept;
 private:
  explicit ExistingIdentityFile(int descriptor) noexcept;
  int descriptor_ = -1;
  friend class ExistingIdentityRoot;
#if defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION)
  friend class IdentityPublication;
#endif
};
// Native deterministic race barriers only; never exposed to JavaScript. Callbacks
// run after root revalidation or after file admission, without changing the algorithm.
struct ExistingIdentityHooks {
  std::function<void()> after_root_verified;
  std::function<void()> after_file_opened;
};
class ExistingIdentityRoot final {
 public:
  using OpenResult = std::variant<ExistingIdentityRoot, Failure>;
  using FileResult = std::variant<std::monostate, ExistingIdentityFile, Failure>;
  // Native host owns this path. Relative and non-UTF8 POSIX paths are permitted;
  // empty/NUL paths fail. Trim trailing '/' for final-leaf nofollow checks (except '/').
  // Ancestor symlink policy is unchanged: this admits the actual opened directory.
  static OpenResult open(std::string native_path) noexcept;
  ~ExistingIdentityRoot();
  ExistingIdentityRoot(ExistingIdentityRoot&&) noexcept;
  ExistingIdentityRoot& operator=(ExistingIdentityRoot&&) noexcept;
  ExistingIdentityRoot(const ExistingIdentityRoot&) = delete;
  ExistingIdentityRoot& operator=(const ExistingIdentityRoot&) = delete;
  // Revalidate native lexical root against held dev/ino, then use THAT held dirfd
  // and fixed identity.json only. ENOENT => Missing. Final symlink/nonregular files
  // fail before reading; no UUID/clock/store/chmod/create. Post-check root swaps
  // cannot redirect the operation. Other in-place writers remain unqualified.
  FileResult admitExisting(const ExistingIdentityHooks& hooks = {}) const noexcept;
 private:
#if defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION)
  friend class IdentityPublication;
#if defined(HEALTHMD_SYNTHETIC_QUOTA_INTEROP) && HEALTHMD_SYNTHETIC_QUOTA_INTEROP == 1
  friend class SyntheticOrdinaryQuotaLease;
#endif
  // Borrowed native-only descriptor; friend must not close or export it.
  int publicationDescriptor(const std::function<void()>& verified = {}) const noexcept;
  std::shared_ptr<std::mutex> publicationGate() const noexcept;
#endif
  struct Impl;
  explicit ExistingIdentityRoot(std::unique_ptr<Impl>) noexcept;
  std::unique_ptr<Impl> impl_;
};
} // namespace healthmd_conformance
