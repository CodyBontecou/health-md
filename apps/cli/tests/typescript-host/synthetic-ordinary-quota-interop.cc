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
