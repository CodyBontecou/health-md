#include "synthetic-ordinary-quota-interop.h"
#include <dirent.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <uuid/uuid.h>
#include <cerrno>
#include <cstring>
#include <string>
#include <string_view>
#include <utility>
namespace healthmd_conformance {
namespace {
struct Fd {
  int value = -1;
  explicit Fd(int fd = -1) : value(fd) {}
  ~Fd() { if (value >= 0) ::close(value); }
  int take() { return std::exchange(value, -1); }
};
bool lock(int fd, int mode) {
  int result;
  do { result = ::flock(fd, mode); } while (result < 0 && errno == EINTR);
  return result == 0;
}
struct DirectoryConversion {
  SyntheticDirectoryFault fault;
  unsigned calls = 0;
  DIR* open(int fd) noexcept {
    ++calls;
    if ((fault == SyntheticDirectoryFault::first_conversion && calls == 1) ||
        (fault == SyntheticDirectoryFault::second_conversion && calls == 2)) {
      errno = ENOMEM;  // Explicit fixed diagnostic injection, not an actual OOM claim.
      return nullptr;
    }
    return ::fdopendir(fd);
  }
};
struct Dir {
  DIR* value = nullptr;
  Dir(Fd& opened, DirectoryConversion& conversion) noexcept {
    value = conversion.open(opened.value);
    if (value) (void)opened.take();  // fdopendir owns it ONLY after success.
  }
  Dir(const Dir&) = delete;
  Dir& operator=(const Dir&) = delete;
  ~Dir() { if (value) ::closedir(value); }
  bool close() noexcept {
    DIR* owned = std::exchange(value, nullptr);
    return owned && ::closedir(owned) == 0;
  }
};
bool emptyDir(int fd, DirectoryConversion& conversion) {
  Fd opened(::openat(fd, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (opened.value < 0) return false;
  Dir directory(opened, conversion);
  if (!directory.value) return false;
  bool empty = true;
  errno = 0;
  while (auto* entry = ::readdir(directory.value)) {
    if (std::strcmp(entry->d_name, ".") && std::strcmp(entry->d_name, "..")) { empty = false; break; }
  }
  const bool read_ok = errno == 0;
  const bool closed = directory.close();
  return empty && read_ok && closed;
}
bool fixtureLayout(int root, DirectoryConversion& conversion) {
  Fd opened(::openat(root, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (opened.value < 0) return false;
  Dir directory(opened, conversion);
  if (!directory.value) return false;
  bool accepted = true;
  errno = 0;
  while (auto* entry = ::readdir(directory.value)) {
    const std::string_view name(entry->d_name);  // Borrowed bounded native name, no allocation.
    if (name == "." || name == ".." || name == ".storage-quota.lock") continue;
    struct stat info{};
    if (::fstatat(root, entry->d_name, &info, AT_SYMLINK_NOFOLLOW) != 0) { accepted = false; break; }
    if (name == "identity.json") {
      if (!S_ISREG(info.st_mode) || info.st_uid != ::geteuid() || info.st_nlink != 1 ||
          info.st_size < 0 || info.st_size > 65536) { accepted = false; break; }
      continue;
    }
    const bool known = name == ".storage-reservations" || name == "jobs" || name == "corpus-sessions" ||
        name == "response-spools" || name == "jobs-v2" || name == "artifact-spools-v2" || name == "response-spools-v2";
    if (!known || !S_ISDIR(info.st_mode)) { accepted = false; break; }
    Fd child(::openat(root, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (child.value < 0 || !emptyDir(child.value, conversion)) { accepted = false; break; }
    errno = 0;
  }
  const bool read_ok = errno == 0;
  const bool closed = directory.close();
  return accepted && read_ok && closed;
}
}
struct SyntheticOrdinaryQuotaLease::State {
  Fd root;
  Fd quota;
  Fd reservations;
  Fd lease;
  std::string name;
  dev_t device = 0;
  ino_t inode = 0;
  bool locked = false;
  bool linked = false;
  bool release() noexcept {
    bool ok = true;
    if (lease.value >= 0) {
      ok = lock(lease.value, LOCK_UN) && ok;
      ::close(lease.take());
    }
    if (linked) {
      struct stat info{};
      if (::fstatat(reservations.value, name.c_str(), &info, AT_SYMLINK_NOFOLLOW) == 0 &&
          S_ISREG(info.st_mode) && info.st_dev == device && info.st_ino == inode) {
        ok = (::unlinkat(reservations.value, name.c_str(), 0) == 0) && ok;
      } else { ok = false; }
      linked = false;
    }
    if (locked) { ok = lock(quota.value, LOCK_UN) && ok; locked = false; }
    return ok;
  }
  ~State() { (void)release(); }
};
SyntheticOrdinaryQuotaLease::SyntheticOrdinaryQuotaLease(std::unique_ptr<State> state) noexcept
    : state_(std::move(state)) {}
SyntheticOrdinaryQuotaLease::~SyntheticOrdinaryQuotaLease() = default;
bool SyntheticOrdinaryQuotaLease::release() noexcept { return state_ ? state_->release() : true; }
SyntheticOrdinaryQuotaLease::Result SyntheticOrdinaryQuotaLease::tryForClosedSyntheticLayout(
    const ExistingIdentityRoot& root, std::size_t bytes, SyntheticDirectoryFault fault) noexcept {
  try {
    if (bytes == 0 || bytes > 65536) return SyntheticQuotaResult::unsupported_fixture_layout;
    const int borrowed = root.publicationDescriptor();
    if (borrowed < 0) return SyntheticQuotaResult::unavailable;
    auto state = std::make_unique<State>();
    state->root.value = ::fcntl(borrowed, F_DUPFD_CLOEXEC, 0);
    if (state->root.value < 0) return SyntheticQuotaResult::unavailable;
    state->quota.value = ::openat(state->root.value, ".storage-quota.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (state->quota.value < 0) return SyntheticQuotaResult::unavailable;
    struct stat quota{};
    if (::fstat(state->quota.value, &quota) != 0 || !S_ISREG(quota.st_mode) ||
        quota.st_uid != ::geteuid() || quota.st_nlink != 1) return SyntheticQuotaResult::unavailable;
    if (!lock(state->quota.value, LOCK_EX | LOCK_NB)) {
      return errno == EWOULDBLOCK || errno == EAGAIN ? SyntheticQuotaResult::busy : SyntheticQuotaResult::unavailable;
    }
    state->locked = true;
    if ((quota.st_mode & 0777) != 0600 && ::fchmod(state->quota.value, 0600) != 0) return SyntheticQuotaResult::unavailable;
    DirectoryConversion conversion{fault};
    if (!fixtureLayout(state->root.value, conversion)) return SyntheticQuotaResult::unsupported_fixture_layout;
    if (::mkdirat(state->root.value, ".storage-reservations", 0700) != 0 && errno != EEXIST) return SyntheticQuotaResult::unavailable;
    state->reservations.value = ::openat(state->root.value, ".storage-reservations", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (state->reservations.value < 0 || !emptyDir(state->reservations.value, conversion)) return SyntheticQuotaResult::unsupported_fixture_layout;
    uuid_t uuid{};
    ::uuid_generate_random(uuid);
    if ((uuid[6] & 0xf0) != 0x40 || (uuid[8] & 0xc0) != 0x80) return SyntheticQuotaResult::unavailable;
    char text[37]{};
    ::uuid_unparse_lower(uuid, text);
    state->name = std::string(text) + "--global--ordinary";
    state->lease.value = ::openat(state->reservations.value, state->name.c_str(), O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (state->lease.value < 0) return SyntheticQuotaResult::unavailable;
    struct stat lease{};
    if (::fstat(state->lease.value, &lease) != 0 || !S_ISREG(lease.st_mode)) return SyntheticQuotaResult::unavailable;
    state->device = lease.st_dev; state->inode = lease.st_ino; state->linked = true;
    if (::fchmod(state->lease.value, 0600) != 0 || ::ftruncate(state->lease.value, static_cast<off_t>(bytes)) != 0 ||
        !lock(state->lease.value, LOCK_EX)) return SyntheticQuotaResult::unavailable;
    return std::unique_ptr<SyntheticOrdinaryQuotaLease>(new SyntheticOrdinaryQuotaLease(std::move(state)));
  } catch (...) { return SyntheticQuotaResult::unavailable; }
}
}

#if defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) && HEALTHMD_SYNTHETIC_QUOTA_RECOVERY == 1
#include <sys/statvfs.h>
#include <limits>
#include <vector>
namespace healthmd_conformance {
namespace {
bool sameFile(const struct stat& a, const struct stat& b) {
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
bool ordinaryName(const std::string& name) {
  constexpr std::string_view suffix = "--global--ordinary";
  if (name.size() != 36 + suffix.size() || name.substr(36) != suffix) return false;
  uuid_t parsed{};
  return ::uuid_parse(name.substr(0, 36).c_str(), parsed) == 0;
}
// New recovery profile only. All other known storage directories remain EMPTY. Do not
// use this as general lifecycle traversal, materialization accounting or admission.
bool recoveryLayout(int root, std::uint64_t& retained) {
  DirectoryConversion conversion{SyntheticDirectoryFault::none};
  Fd opened(::openat(root, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (opened.value < 0) return false;
  Dir directory(opened, conversion);
  if (!directory.value) return false;
  bool accepted = true;
  errno = 0;
  while (auto* entry = ::readdir(directory.value)) {
    const std::string_view name(entry->d_name);
    if (name == "." || name == "..") continue;
    struct stat info{};
    if (::fstatat(root, entry->d_name, &info, AT_SYMLINK_NOFOLLOW) != 0) { accepted = false; break; }
    if (name == ".storage-quota.lock" || name == "identity.json") {
      if (!S_ISREG(info.st_mode) || info.st_uid != ::geteuid() || info.st_nlink != 1 ||
          info.st_size < 0 || info.st_size > 65536 ||
          (name == ".storage-quota.lock" && info.st_size != 0)) { accepted = false; break; }
      retained += static_cast<std::uint64_t>(info.st_size); // At most two admitted64KiB files.
      continue;
    }
    const bool known = name == ".storage-reservations" || name == "jobs" || name == "corpus-sessions" ||
        name == "response-spools" || name == "jobs-v2" || name == "artifact-spools-v2" || name == "response-spools-v2";
    if (!known || !S_ISDIR(info.st_mode)) { accepted = false; break; }
    if (name != ".storage-reservations") {
      Fd child(::openat(root, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
      if (child.value < 0 || !emptyDir(child.value, conversion)) { accepted = false; break; }
    }
    errno = 0;
  }
  const bool read_ok = errno == 0;
  const bool closed = directory.close();
  return accepted && read_ok && closed;
}
struct Residual {
  std::string name;
  struct stat identity{};
};
bool residuals(int directory, std::vector<Residual>& result) {
  DirectoryConversion conversion{SyntheticDirectoryFault::none};
  Fd opened(::openat(directory, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (opened.value < 0) return false;
  Dir entries(opened, conversion);
  if (!entries.value) return false;
  bool accepted = true;
  errno = 0;
  while (auto* entry = ::readdir(entries.value)) {
    const std::string name(entry->d_name);
    if (name == "." || name == "..") continue;
    Residual candidate{name, {}};
    if (!result.empty() || !ordinaryName(name) ||
        ::fstatat(directory, name.c_str(), &candidate.identity, AT_SYMLINK_NOFOLLOW) != 0 ||
        !S_ISREG(candidate.identity.st_mode) || candidate.identity.st_uid != ::geteuid() ||
        candidate.identity.st_nlink != 1 || (candidate.identity.st_mode & 0777) != 0600 ||
        candidate.identity.st_size < 0 || candidate.identity.st_size > 65536) { accepted = false; break; }
    result.push_back(std::move(candidate));
    errno = 0;
  }
  const bool read_ok = errno == 0;
  const bool closed = entries.close();
  return accepted && read_ok && closed;
}
bool availableForTinyLayout(int root, std::uint64_t retained, std::uint64_t active, std::size_t additional) {
  // Exact Ordinary policy in this admitted tiny layout: no input/materialization classes.
  constexpr std::uint64_t limit = 128ULL * 1024 * 1024 * 1024;
  constexpr std::uint64_t floor = 512ULL * 1024 * 1024;
  if (retained > limit || active > limit - retained || additional > limit - retained - active) return false;
  if (active > std::numeric_limits<std::uint64_t>::max() - additional - floor) return false;
  struct statvfs state{};
  if (::fstatvfs(root, &state) != 0 || state.f_frsize == 0) return false;
  const auto blocks = static_cast<std::uint64_t>(state.f_bavail);
  const auto size = static_cast<std::uint64_t>(state.f_frsize);
  if (blocks > std::numeric_limits<std::uint64_t>::max() / size) return false;
  // fs2::available_space uses f_frsize*f_bavail, not total free blocks.
  return blocks * size >= active + additional + floor;
}
} // namespace
SyntheticOrdinaryQuotaLease::Result SyntheticOrdinaryQuotaLease::tryForClosedRecoveryLayout(
    const ExistingIdentityRoot& root, std::size_t bytes, const SyntheticRecoveryHooks& hooks) noexcept {
  try {
    if (bytes == 0 || bytes > 65536) return SyntheticQuotaResult::unsupported_fixture_layout;
    const int borrowed = root.publicationDescriptor();
    if (borrowed < 0) return SyntheticQuotaResult::unavailable;
    auto state = std::make_unique<State>();
    state->root.value = ::fcntl(borrowed, F_DUPFD_CLOEXEC, 0);
    if (state->root.value < 0) return SyntheticQuotaResult::unavailable;
    struct stat root_identity{};
    if (::fstat(state->root.value, &root_identity) != 0 || !S_ISDIR(root_identity.st_mode)) return SyntheticQuotaResult::unavailable;
    auto currentRoot = [&] {
      const int current = root.publicationDescriptor();
      struct stat info{};
      return current >= 0 && ::fstat(current, &info) == 0 && sameFile(info, root_identity);
    };
    state->quota.value = ::openat(state->root.value, ".storage-quota.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    struct stat quota{};
    if (state->quota.value < 0 || ::fstat(state->quota.value, &quota) != 0 || !S_ISREG(quota.st_mode) ||
        quota.st_uid != ::geteuid() || quota.st_nlink != 1) return SyntheticQuotaResult::unavailable;
    if (!lock(state->quota.value, LOCK_EX | LOCK_NB)) {
      return errno == EWOULDBLOCK || errno == EAGAIN ? SyntheticQuotaResult::busy : SyntheticQuotaResult::unavailable;
    }
    state->locked = true;
    if ((quota.st_mode & 0777) != 0600 && ::fchmod(state->quota.value, 0600) != 0) return SyntheticQuotaResult::unavailable;
    std::uint64_t retained = 0;
    if (!currentRoot() || !recoveryLayout(state->root.value, retained)) return SyntheticQuotaResult::unsupported_fixture_layout;
    if (::mkdirat(state->root.value, ".storage-reservations", 0700) != 0 && errno != EEXIST) return SyntheticQuotaResult::unavailable;
    state->reservations.value = ::openat(state->root.value, ".storage-reservations", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat reservations_identity{};
    if (state->reservations.value < 0 || ::fstat(state->reservations.value, &reservations_identity) != 0 ||
        !S_ISDIR(reservations_identity.st_mode) || reservations_identity.st_uid != ::geteuid() ||
        (reservations_identity.st_mode & 0777) != 0700) return SyntheticQuotaResult::unavailable;
    auto currentDirectory = [&] {
      struct stat info{};
      return currentRoot() && ::fstatat(state->root.value, ".storage-reservations", &info, AT_SYMLINK_NOFOLLOW) == 0 &&
          S_ISDIR(info.st_mode) && sameFile(info, reservations_identity);
    };
    std::vector<Residual> existing;
    if (!residuals(state->reservations.value, existing)) return SyntheticQuotaResult::unsupported_fixture_layout;
    std::uint64_t active = 0;
    for (const auto& residual : existing) {
      Fd file(::openat(state->reservations.value, residual.name.c_str(), O_RDWR | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC));
      struct stat held{};
      if (file.value < 0 || ::fstat(file.value, &held) != 0 || !sameFile(held, residual.identity) ||
          !S_ISREG(held.st_mode) || held.st_nlink != 1 || held.st_uid != ::geteuid() ||
          (held.st_mode & 0777) != 0600 || held.st_size != residual.identity.st_size) return SyntheticQuotaResult::unavailable;
      if (!lock(file.value, LOCK_EX | LOCK_NB)) {
        if (errno != EWOULDBLOCK && errno != EAGAIN) return SyntheticQuotaResult::unavailable;
        struct stat live_entry{};
        if (!currentDirectory() || ::fstatat(state->reservations.value, residual.name.c_str(), &live_entry,
                                            AT_SYMLINK_NOFOLLOW) != 0 ||
            !S_ISREG(live_entry.st_mode) || !sameFile(held, live_entry) ||
            live_entry.st_size != held.st_size || live_entry.st_nlink != 1) return SyntheticQuotaResult::unavailable;
        active += static_cast<std::uint64_t>(held.st_size);
        continue;
      }
      // Deliberate tightening: keep successfully acquired stale-file flock until unlink.
      // No atomic inode-targeted unlink or hostile same-UID replacement-race claim.
      if (hooks.after_reservation_opened) hooks.after_reservation_opened();
      struct stat entry{};
      if (!currentDirectory() || ::fstatat(state->reservations.value, residual.name.c_str(), &entry, AT_SYMLINK_NOFOLLOW) != 0 ||
          !S_ISREG(entry.st_mode) || !sameFile(held, entry) || entry.st_nlink != 1 ||
          ::unlinkat(state->reservations.value, residual.name.c_str(), 0) != 0) return SyntheticQuotaResult::unavailable;
      // file destructor closes/unlocks only after held-dir unlink.
    }
    if (hooks.after_recovery_before_own_lease) hooks.after_recovery_before_own_lease();
    if (!currentDirectory() || !availableForTinyLayout(state->root.value, retained, active, bytes)) return SyntheticQuotaResult::unavailable;
    uuid_t uuid{};
    ::uuid_generate_random(uuid);
    if ((uuid[6] & 0xf0) != 0x40 || (uuid[8] & 0xc0) != 0x80) return SyntheticQuotaResult::unavailable;
    char text[37]{};
    ::uuid_unparse_lower(uuid, text);
    state->name = std::string(text) + "--global--ordinary";
    state->lease.value = ::openat(state->reservations.value, state->name.c_str(), O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    struct stat lease{};
    if (state->lease.value < 0 || ::fstat(state->lease.value, &lease) != 0 || !S_ISREG(lease.st_mode)) return SyntheticQuotaResult::unavailable;
    state->device = lease.st_dev;
    state->inode = lease.st_ino;
    state->linked = true;
    if (::fchmod(state->lease.value, 0600) != 0 || ::ftruncate(state->lease.value, static_cast<off_t>(bytes)) != 0 ||
        !lock(state->lease.value, LOCK_EX)) return SyntheticQuotaResult::unavailable;
    return std::unique_ptr<SyntheticOrdinaryQuotaLease>(new SyntheticOrdinaryQuotaLease(std::move(state)));
  } catch (...) { return SyntheticQuotaResult::unavailable; }
}
} // namespace healthmd_conformance
#endif

#if defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) && HEALTHMD_SYNTHETIC_QUOTA_RECOVERY == 1
namespace healthmd_conformance {
SyntheticRecoveryLayoutResult SyntheticOrdinaryQuotaLease::prepareClosedRecoveryLayout(
    const ExistingIdentityRoot& root) noexcept {
  constexpr auto unavailable = SyntheticRecoveryLayoutResult::unavailable;
  try {
    const int borrowed = root.publicationDescriptor();
    if (borrowed < 0) return unavailable;
    Fd held(::fcntl(borrowed, F_DUPFD_CLOEXEC, 0));
    struct stat original{};
    if (held.value < 0 || ::fstat(held.value, &original) != 0 || !S_ISDIR(original.st_mode) ||
        original.st_uid != ::geteuid() || (original.st_mode & 0777) != 0700) return unavailable;
    auto currentRoot = [&] {
      const int current = root.publicationDescriptor();
      struct stat observed{};
      return current >= 0 && ::fstat(current, &observed) == 0 && sameFile(original, observed);
    };
    // Exact owning order: root restriction, then six fixed children. No reservation dir,
    // lock/lease, existing-identity read or candidate generation belongs in this phase.
    if (!currentRoot() || ::fchmod(held.value, 0700) != 0) return unavailable;
    const char* names[] = {"jobs", "corpus-sessions", "response-spools", "jobs-v2",
                           "artifact-spools-v2", "response-spools-v2"};
    for (const auto* name : names) {
      if (!currentRoot()) return unavailable;
      if (::mkdirat(held.value, name, 0700) != 0 && errno != EEXIST) return unavailable;
      Fd child(::openat(held.value, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
      struct stat admitted{}, entry{}, restricted{};
      if (child.value < 0 || ::fstat(child.value, &admitted) != 0 || !S_ISDIR(admitted.st_mode) ||
          admitted.st_uid != ::geteuid() || !currentRoot() ||
          ::fstatat(held.value, name, &entry, AT_SYMLINK_NOFOLLOW) != 0 ||
          !S_ISDIR(entry.st_mode) || !sameFile(admitted, entry)) return unavailable;
      // Restrict only the admitted held directory, never a path-followed replacement.
      if (::fchmod(child.value, 0700) != 0 || ::fstat(child.value, &restricted) != 0 ||
          (restricted.st_mode & 0777) != 0700 || !sameFile(admitted, restricted) || !currentRoot() ||
          ::fstatat(held.value, name, &entry, AT_SYMLINK_NOFOLLOW) != 0 ||
          !S_ISDIR(entry.st_mode) || (entry.st_mode & 0777) != 0700 ||
          !sameFile(admitted, entry)) return unavailable;
    }
    // Failure intentionally never removes already initialized directories. No transactional
    // rollback/fsync or hostile same-UID mutation exclusion is inferred from these checks.
    return SyntheticRecoveryLayoutResult::prepared;
  } catch (...) { return unavailable; }
}
} // namespace healthmd_conformance
#endif
