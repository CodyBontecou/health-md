#include "identity-publication.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <uuid/uuid.h>

#include <cerrno>
#include <charconv>
#include <type_traits>
#include <utility>
namespace healthmd_conformance {
namespace {
struct Fd {
  int fd;
  explicit Fd(int v) : fd(v) {}
  ~Fd() {
    if (fd >= 0) ::close(fd);
  }
  int release() { return std::exchange(fd, -1); }
};
IdentityPublicationFailure failure(bool linked = false) noexcept {
  return {Failure::direct_storage_unavailable, linked};
}
bool v4(const Uuid& u) noexcept {
  return (u[6] & 0xf0) == 0x40 && (u[8] & 0xc0) == 0x80;
}
std::string uuidText(const Uuid& value) {
  constexpr char hex[] = "0123456789ABCDEF";
  std::string out;
  out.reserve(36);
  for (std::size_t i = 0; i < value.size(); ++i) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out += '-';
    out += hex[value[i] >> 4];
    out += hex[value[i] & 15];
  }
  return out;
}
bool leap(std::int64_t y) noexcept {
  return y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
}
void padded(std::string& out, std::int64_t n, unsigned width) {
  char b[32];
  auto r = std::to_chars(b, b + sizeof b, n);
  auto size = static_cast<unsigned>(r.ptr - b);
  if (size < width) out.append(width - size, '0');
  out.append(b, r.ptr);
}
// Same bounded Gregorian cycle/Chrono-year conversion as already qualified
// codec/apple-date.cc; no floating arithmetic, locale, Foundation or time_t
// casts. Source authority Chrono0.4.45 write_rfc3339(SecondsFormat::Secs),
// NaiveDate range.
std::optional<std::string> utcText(std::int64_t sec) {
  if (sec < -10000000000000LL || sec > 10000000000000LL) return std::nullopt;
  auto days = sec / 86400, rem = sec % 86400;
  if (rem < 0) {
    --days;
    rem += 86400;
  }
  auto z = days + 719528, era = z / 146097, doy = z % 146097;
  if (doy < 0) {
    --era;
    doy += 146097;
  }
  auto year = era * 400;
  while (doy >= (leap(year) ? 366 : 365)) {
    doy -= leap(year) ? 366 : 365;
    ++year;
  }
  if (year < -262143 || year > 262142) return std::nullopt;
  constexpr int lengths[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  unsigned month = 0;
  for (; month < 11; ++month) {
    int length = lengths[month] + (month == 1 && leap(year) ? 1 : 0);
    if (doy < length) break;
    doy -= length;
  }
  std::string out;
  if (year < 0) {
    out += '-';
    padded(out, -year, 4);
  } else {
    if (year > 9999) out += '+';
    padded(out, year, 4);
  }
  out += '-';
  padded(out, month + 1, 2);
  out += '-';
  padded(out, doy + 1, 2);
  out += 'T';
  padded(out, rem / 3600, 2);
  out += ':';
  padded(out, (rem / 60) % 60, 2);
  out += ':';
  padded(out, rem % 60, 2);
  out += 'Z';
  return out;
}
bool syncFd(int fd) {
  int result;
  do {
    result = ::fsync(fd);
  } while (result < 0 && errno == EINTR);
  return result == 0;
}
struct OwnedTemp {
  int root;
  std::string name;
  bool owns = false;
  dev_t device = 0;
  ino_t inode = 0;
  bool identified = false;
  ~OwnedTemp() {
    if (owns) (void)remove();
  }
  bool remove() {
    if (!owns) return true;
    struct stat info{};
    if (!identified ||
        ::fstatat(root, name.c_str(), &info, AT_SYMLINK_NOFOLLOW) != 0 ||
        info.st_dev != device || info.st_ino != inode || !S_ISREG(info.st_mode))
      return false;
    if (::unlinkat(root, name.c_str(), 0) != 0) return false;
    owns = false;
    return true;
  }
};
}  // namespace
IdentityPublication::SyntheticLease::SyntheticLease(
    std::shared_ptr<std::mutex> owner, std::unique_lock<std::mutex> lock,
    std::size_t bytes) noexcept
    : owner_(std::move(owner)), lock_(std::move(lock)), bytes_(bytes) {}
std::optional<IdentityCandidate>
IdentityPublication::normalCandidate() noexcept {
  struct timespec now{};
  if (::clock_gettime(CLOCK_REALTIME, &now) != 0) return std::nullopt;
  IdentityCandidate result{};
  ::uuid_generate_random(result.installation_id.data());
  result.utc_seconds = now.tv_sec;
  if (!v4(result.installation_id)) return std::nullopt;
  return result;
}
std::optional<std::vector<std::uint8_t>> IdentityPublication::serialize(
    const IdentityCandidate& input) noexcept {
  try {
    if (!v4(input.installation_id)) return std::nullopt;
    auto time = utcText(input.utc_seconds);
    if (!time) return std::nullopt;
    const std::string raw = "{\"version\":1,\"installationID\":\"" +
                            uuidText(input.installation_id) +
                            "\",\"createdAt\":\"" + *time + "\"}";
    return std::vector<std::uint8_t>(raw.begin(), raw.end());
  } catch (...) {
    return std::nullopt;
  }
}
IdentityPublication::LeaseResult IdentityPublication::leaseForSyntheticTest(
    const ExistingIdentityRoot& root, std::size_t bytes) noexcept {
  try {
    if (root.publicationDescriptor() < 0) return failure();
    auto gate = root.publicationGate();
    if (!gate) return failure();
    std::unique_lock<std::mutex> lock(*gate, std::try_to_lock);
    if (!lock.owns_lock()) return failure();
    return SyntheticLease(std::move(gate), std::move(lock), bytes);
  } catch (...) {
    return failure();
  }
}
IdentityPublicationResult IdentityPublication::winner(int root,
                                                      bool& missing) noexcept {
  try {
    missing = false;
    int opened;
    do {
      opened = ::openat(root, "identity.json",
                        O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    } while (opened < 0 && errno == EINTR);
    Fd fd(opened);
    if (fd.fd < 0) {
      missing = errno == ENOENT;
      return failure();
    }
    struct stat info{};
    if (::fstat(fd.fd, &info) != 0 || !S_ISREG(info.st_mode)) return failure();
    ExistingIdentityFile file(fd.release());
    auto bytes = file.readAll();
    if (!std::holds_alternative<std::vector<std::uint8_t>>(bytes))
      return failure();
    auto owned = std::move(std::get<std::vector<std::uint8_t>>(bytes));
    std::string_view raw(reinterpret_cast<const char*>(owned.data()),
                         owned.size());
    auto parsed = healthmd_native_prototype::decodeNativeIdentity(raw);
    if (!std::holds_alternative<
            healthmd_native_prototype::DecodedNativeIdentity>(parsed))
      return failure();
    return PublishedIdentity{
        PublishedIdentity::Origin::existing_winner,
        std::move(
            std::get<healthmd_native_prototype::DecodedNativeIdentity>(parsed)),
        std::move(owned)};
  } catch (...) {
    return failure();
  }
}
IdentityPublicationResult IdentityPublication::publish(
    const ExistingIdentityRoot& root, SyntheticLease& lease,
    const IdentityCandidate& input,
    const IdentityPublicationHooks& hooks) noexcept {
  bool linked = false;
  try {
    if (lease.consumed_ || !lease.lock_.owns_lock() ||
        lease.owner_ != root.publicationGate())
      return failure();
    lease.consumed_ = true;
    auto bytes = serialize(input);
    if (!bytes || bytes->size() != lease.bytes_) return failure();
    int directory = root.publicationDescriptor(hooks.after_root_verified);
    if (directory < 0) return failure();
    bool missing = false;
    auto existing = winner(directory, missing);
    if (!missing) return existing;
    // Allocate complete successful return BEFORE any mutation; later move
    // cannot throw.
    auto text = utcText(input.utc_seconds);
    if (!text) return failure();
    PublishedIdentity created{
        PublishedIdentity::Origin::created,
        {{1, input.installation_id}, {input.utc_seconds, 0}, std::move(*text)},
        std::move(*bytes)};
    static_assert(std::is_nothrow_move_constructible_v<PublishedIdentity>);
    static_assert(
        std::is_nothrow_move_constructible_v<IdentityPublicationResult>);
    Uuid tempUuid{};
    ::uuid_generate_random(tempUuid.data());
    if (!v4(tempUuid)) return failure();
    OwnedTemp temp{directory, ".identity." + uuidText(tempUuid) + ".tmp"};
    int opened;
    do {
      opened =
          ::openat(directory, temp.name.c_str(),
                   O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    } while (opened < 0 && errno == EINTR);
    Fd file(opened);
    if (file.fd < 0) return failure();
    temp.owns = true;
    // Existing private root +0600 creation can be narrowed by umask; never
    // chmod another inode, and require exact private mode before writing.
    struct stat info{};
    if (::fstat(file.fd, &info) != 0) return failure();
    temp.device = info.st_dev;
    temp.inode = info.st_ino;
    temp.identified = true;
    if (!S_ISREG(info.st_mode) || (info.st_mode & 0777) != 0600)
      return failure();
    if (hooks.fault == IdentityPublicationFault::write) return failure();
    std::size_t offset = 0;
    while (offset < created.exact_bytes.size()) {
      auto n = ::write(file.fd, created.exact_bytes.data() + offset,
                       created.exact_bytes.size() - offset);
      if (n < 0) {
        if (errno == EINTR) continue;
        return failure();
      }
      if (n == 0) return failure();
      offset += static_cast<std::size_t>(n);
    }
    if (hooks.fault == IdentityPublicationFault::file_sync || !syncFd(file.fd))
      return failure();
    if (hooks.before_link) hooks.before_link();
    const int result =
        ::linkat(directory, temp.name.c_str(), directory, "identity.json", 0);
    if (result == 0) {
      linked = true;
      if (!temp.remove()) return failure(true);
      if (hooks.fault == IdentityPublicationFault::directory_sync ||
          !syncFd(directory))
        return failure(true);
      return IdentityPublicationResult(std::move(created));
    }
    const int linkError = errno;
    if (linkError != EEXIST) return failure();
    if (!temp.remove()) return failure();
    if (hooks.after_no_replace) hooks.after_no_replace();
    return winner(directory,
                  missing);  // Missing/corrupt winner fails, never resets.
  } catch (...) {
    return failure(linked);
  }
}
}  // namespace healthmd_conformance
