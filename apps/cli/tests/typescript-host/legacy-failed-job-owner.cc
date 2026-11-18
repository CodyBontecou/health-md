#include "legacy-failed-job-owner.h"
// Coordinator-generated native-only constants: installed package root absolute
// path and pinned actual Rust bridge SHA256; no expected output/rawjobdata.
#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <simdjson.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <array>
#include <bitset>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <utility>

#include "legacy-failed-job-config.h"
namespace healthmd_conformance {
namespace {
constexpr char bridgeName[] = "legacy-failed-job-status-bridge";
constexpr std::size_t maximumView = 16384, maximumError = 4096;
static_assert(sizeof(healthmd_legacy_failed_status_bridge_sha256) == 65);
static_assert(healthmd_legacy_failed_status_bridge_sha256[64] == '\0');
static_assert(sizeof(healthmd_legacy_failed_status_package_root) > 1);
using Clock = std::chrono::steady_clock;
struct Fd {
  int value = -1;
  explicit Fd(int fd = -1) : value(fd) {}
  ~Fd() {
    if (value >= 0) ::close(value);
  }
  Fd(const Fd&) = delete;
  int take() { return std::exchange(value, -1); }
};
bool same(const struct stat& a, const struct stat& b) {
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
bool privateDirectory(int fd) {
  struct stat s{};
  return fd >= 0 && ::fstat(fd, &s) == 0 && S_ISDIR(s.st_mode) &&
         s.st_uid == ::geteuid() && (s.st_mode & 0777) == 0700;
}
bool nonblock(int fd) {
  int flags = ::fcntl(fd, F_GETFL);
  return flags >= 0 && ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}
bool pipeInto(Fd& read, Fd& write) {
  int p[2];
  if (::pipe(p) != 0) return false;
  read.value = p[0];
  write.value = p[1];
  return ::fcntl(p[0], F_SETFD, FD_CLOEXEC) == 0 &&
         ::fcntl(p[1], F_SETFD, FD_CLOEXEC) == 0 && nonblock(p[0]);
}
std::optional<std::string> hash(int fd, Clock::time_point deadline) {
  CC_SHA256_CTX ctx;
  if (CC_SHA256_Init(&ctx) != 1) return std::nullopt;
  std::array<unsigned char, 65536> buffer{};
  off_t offset = 0;
  for (;;) {
    if (Clock::now() >= deadline) return std::nullopt;
    auto n = ::pread(fd, buffer.data(), buffer.size(), offset);
    if (n < 0) {
      if (errno == EINTR) continue;
      return std::nullopt;
    }
    if (n == 0) break;
    if (offset > 268435456 - n) return std::nullopt;
    if (CC_SHA256_Update(&ctx, buffer.data(), static_cast<CC_LONG>(n)) != 1)
      return std::nullopt;
    offset += n;
  }
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> digest{};
  if (CC_SHA256_Final(digest.data(), &ctx) != 1) return std::nullopt;
  std::string out;
  out.reserve(64);
  constexpr char hex[] = "0123456789abcdef";
  for (auto b : digest) {
    out += hex[b >> 4];
    out += hex[b & 15];
  }
  return out;
}
bool executable(int directory, const struct stat* expected = nullptr,
                Clock::time_point deadline = Clock::time_point::max()) {
  Fd fd(::openat(directory, bridgeName, O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
  struct stat s{};
  if (fd.value < 0 || ::fstat(fd.value, &s) != 0 || !S_ISREG(s.st_mode) ||
      s.st_uid != ::geteuid() || (s.st_mode & 0777) != 0700 ||
      s.st_nlink != 1 || s.st_size <= 0 || s.st_size > 268435456 ||
      (expected && !same(s, *expected)))
    return false;
  auto digest = hash(fd.value, deadline);
  return digest && *digest == healthmd_legacy_failed_status_bridge_sha256;
}
struct Child {
  pid_t pid = -1;
  LegacyFailedJobStats& stats;
  explicit Child(LegacyFailedJobStats& s) : stats(s) {}
  bool poll() {
    if (pid < 0) return true;
    int status = 0;
    const auto r = ::waitpid(pid, &status, WNOHANG);
    if (r == 0) return false;
    if (r == pid) {
      pid = -1;
      ++stats.reaped;
      stats.child_exit =
          WIFEXITED(status)
              ? WEXITSTATUS(status)
              : 128 + (WIFSIGNALED(status) ? WTERMSIG(status) : 0);
      return true;
    }
    if (r < 0 && errno == EINTR) return false;
    if (r < 0 && errno == ECHILD) {
      pid = -1;
      return true;
    }
    return false;
  }
  ~Child() {
    if (pid < 0 || poll()) return;
    ::kill(pid, SIGKILL);
    int status;
    pid_t result;
    do {
      result = ::waitpid(pid, &status, 0);
    } while (result < 0 && errno == EINTR);
    if (result == pid) {
      ++stats.reaped;
      stats.child_exit = WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1;
    }
    pid = -1;
  }
};
struct Spawn {
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attrs;
  bool actionReady = false, attrsReady = false;
  bool init() {
    actionReady = ::posix_spawn_file_actions_init(&actions) == 0;
    if (!actionReady) return false;
    attrsReady = ::posix_spawnattr_init(&attrs) == 0;
    return attrsReady;
  }
  ~Spawn() {
    if (actionReady) ::posix_spawn_file_actions_destroy(&actions);
    if (attrsReady) ::posix_spawnattr_destroy(&attrs);
  }
};
bool readPipe(int fd, std::string& out, std::size_t limit, bool& eof,
              Clock::time_point deadline) {
  std::array<char, 4096> buffer{};
  for (;;) {
    if (Clock::now() >= deadline) return false;
    auto n = ::read(fd, buffer.data(), buffer.size());
    if (n == 0) {
      eof = true;
      return true;
    }
    if (n < 0) {
      if (errno == EINTR) continue;
      return errno == EAGAIN || errno == EWOULDBLOCK;
    }
    if (static_cast<std::size_t>(n) > limit - out.size()) return false;
    out.append(buffer.data(), static_cast<std::size_t>(n));
  }
}
bool count(const std::string& x) {
  return !x.empty() && x.size() <= 19 &&
         (x == "0" || (x[0] >= '1' && x[0] <= '9')) &&
         x.find_first_not_of("0123456789") == std::string::npos &&
         (x.size() < 19 || x <= "9223372036854775807");
}
bool uuid(const std::string& x) {
  if (x.size() != 36 || x == "00000000-0000-0000-0000-000000000000")
    return false;
  for (std::size_t i = 0; i < x.size(); ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (x[i] != '-') return false;
    } else if (!((x[i] >= '0' && x[i] <= '9') || (x[i] >= 'a' && x[i] <= 'f')))
      return false;
  }
  return true;
}
[[maybe_unused]] std::optional<LegacyFailedJobView> decode(const std::string& raw) {
  simdjson::dom::parser parser;
  simdjson::dom::element doc;
  if (parser.parse(raw).get(doc)) return std::nullopt;
  if (!doc.is_object()) return std::nullopt;
  std::bitset<11> seen;
  LegacyFailedJobView result;
  constexpr const char* keys[] = {
      "version",       "state",          "jobId",
      "sessionId",     "createdAt",      "updatedAt",
      "expiresAt",     "committedBytes", "committedPartitions",
      "processedDays", "totalDays"};
  for (auto field : doc.get_object()) {
    std::size_t at = 0;
    for (; at < 11; ++at)
      if (field.key == keys[at]) break;
    if (at == 11 || seen.test(at)) return std::nullopt;
    seen.set(at);
    if (at == 0) {
      std::uint64_t v = 0;
      if (field.value.get_uint64().get(v) || v != 1) return std::nullopt;
      continue;
    }
    if (at == 10 && field.value.is_null()) {
      result.total_days.reset();
      continue;
    }
    std::string_view text;
    if (field.value.get_string().get(text)) return std::nullopt;
    if (text.size() > 40) return std::nullopt;
    std::string value(text);
    if (at == 1) {
      if (value != "failed") return std::nullopt;
    } else if (at == 2) {
      if (!uuid(value)) return std::nullopt;
      result.job_id = std::move(value);
    } else if (at == 3) {
      if (!uuid(value)) return std::nullopt;
      result.session_id = std::move(value);
    } else if (at >= 4 && at <= 6) {
      if (value.empty()) return std::nullopt;
      if (at == 4) result.created_at = std::move(value);
      if (at == 5) result.updated_at = std::move(value);
      if (at == 6) result.expires_at = std::move(value);
    } else {
      if (!count(value)) return std::nullopt;
      if (at == 7) result.committed_bytes = std::move(value);
      if (at == 8) result.committed_partitions = std::move(value);
      if (at == 9) result.processed_days = std::move(value);
      if (at == 10) result.total_days = std::move(value);
    }
  }
  if (!seen.all() || result.job_id == result.session_id) return std::nullopt;
  return result;
}
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
std::optional<LegacyFailedJobResumeRefusal> decodeRefusal(
    const std::string& raw) {
  simdjson::dom::parser parser;
  simdjson::dom::element doc;
  if (parser.parse(raw).get(doc) || !doc.is_object()) return std::nullopt;
  constexpr const char* keys[] = {"version", "outcome", "jobId", "state"};
  std::bitset<4> seen;
  LegacyFailedJobResumeRefusal result;
  for (auto field : doc.get_object()) {
    std::size_t at = 0;
    for (; at < 4; ++at)
      if (field.key == keys[at]) break;
    if (at == 4 || seen.test(at)) return std::nullopt;
    seen.set(at);
    if (at == 0) {
      std::uint64_t version = 0;
      if (field.value.get_uint64().get(version) || version != 1)
        return std::nullopt;
      continue;
    }
    std::string_view text;
    if (field.value.get_string().get(text) || text.size() > 40)
      return std::nullopt;
    if (at == 1 && text != "job_not_resumable") return std::nullopt;
    if (at == 3 && text != "failed") return std::nullopt;
    if (at == 2) {
      result.job_id = std::string(text);
      if (!uuid(result.job_id)) return std::nullopt;
    }
  }
  if (!seen.all()) return std::nullopt;
  return result;
}
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
std::optional<LegacyExpiredJobOutcome> decodeExpiry(
    const std::string& raw, bool resume) {
  simdjson::dom::parser parser;
  simdjson::dom::element doc;
  if (parser.parse(raw).get(doc) || !doc.is_object()) return std::nullopt;
  bool version = false, outcome = false, job = false;
  for (auto field : doc.get_object()) {
    if (field.key == "version" && !version) {
      std::uint64_t value = 0;
      if (field.value.get_uint64().get(value) || value != 1)
        return std::nullopt;
      version = true;
    } else if (field.key == "outcome" && !outcome) {
      std::string_view value;
      if (field.value.get_string().get(value) ||
          value != (resume ? "job_expired" : "job_not_found"))
        return std::nullopt;
      outcome = true;
    } else if (field.key == "jobId" && !job) {
      std::string_view value;
      if (field.value.get_string().get(value) ||
          value != "22222222-2222-4222-8222-222222222222")
        return std::nullopt;
      job = true;
    } else {
      return std::nullopt;
    }
  }
  if (!version || !outcome || !job) return std::nullopt;
  return LegacyExpiredJobOutcome{"22222222-2222-4222-8222-222222222222"};
}
#endif
}  // namespace
struct LegacyFailedJobOwner::Impl {
  Fd root, native;
  struct stat executableIdentity{};
  LegacyFailedJobStats stats;
  bool consumed = false;
  Impl(int r, int n, const struct stat& s)
      : root(r), native(n), executableIdentity(s) {}
};
LegacyFailedJobOwner::LegacyFailedJobOwner(std::unique_ptr<Impl> p)
    : impl_(std::move(p)) {}
LegacyFailedJobOwner::~LegacyFailedJobOwner() = default;
std::unique_ptr<LegacyFailedJobOwner> LegacyFailedJobOwner::open() noexcept {
  try {
    if (::fcntl(STDIN_FILENO, F_GETFD) < 0 ||
        ::fcntl(STDOUT_FILENO, F_GETFD) < 0 ||
        ::fcntl(STDERR_FILENO, F_GETFD) < 0)
      return {};
    const char* path = healthmd_legacy_failed_status_package_root;
    if (sizeof(healthmd_legacy_failed_status_package_root) > 4097 ||
        std::strlen(path) !=
            sizeof(healthmd_legacy_failed_status_package_root) - 1 ||
        path[0] != '/')
      return {};
    Fd root(::open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!privateDirectory(root.value)) return {};
    Fd native(::openat(root.value, "native",
                       O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!privateDirectory(native.value)) return {};
    Fd file(
        ::openat(native.value, bridgeName, O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
    struct stat s{};
    if (file.value < 0 || ::fstat(file.value, &s) != 0 ||
        !executable(native.value, &s))
      return {};
    auto impl = std::make_unique<Impl>(-1, -1, s);
    impl->root.value = root.take();
    impl->native.value = native.take();
    return std::unique_ptr<LegacyFailedJobOwner>(
        new LegacyFailedJobOwner(std::move(impl)));
  } catch (...) {
    return {};
  }
}
LegacyFailedJobStats LegacyFailedJobOwner::stats() const noexcept {
  return impl_ ? impl_->stats : LegacyFailedJobStats{};
}
std::optional<LegacyFailedJobView> LegacyFailedJobOwner::load() noexcept {
  auto reply = invoke(false);
  if (!reply) return std::nullopt;
  auto* view = std::get_if<LegacyFailedJobView>(&*reply);
  if (!view) return std::nullopt;
  return std::move(*view);
}
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
std::optional<LegacyFailedJobResumeRefusal>
LegacyFailedJobOwner::refuseResume() noexcept {
  auto reply = invoke(true);
  if (!reply) return std::nullopt;
  auto* view = std::get_if<LegacyFailedJobResumeRefusal>(&*reply);
  if (!view) return std::nullopt;
  return std::move(*view);
}
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
std::optional<LegacyExpiredJobOutcome>
LegacyFailedJobOwner::expiryOutcome(bool resume) noexcept {
  auto reply = invoke(resume);
  if (!reply) return std::nullopt;
  auto* view = std::get_if<LegacyExpiredJobOutcome>(&*reply);
  if (!view) return std::nullopt;
  return std::move(*view);
}
#endif
std::optional<LegacyFailedJobOwner::Reply> LegacyFailedJobOwner::invoke(
    bool resume) noexcept {
  try {
#if !defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER) && \
    !defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
    if (resume) return std::nullopt;
#endif
    if (!impl_ || impl_->consumed) return std::nullopt;
    impl_->consumed = true;
    ++impl_->stats.dispatches;
    const auto deadline = Clock::now() + std::chrono::seconds(10);
    struct sigaction policy{};
    if (::sigaction(SIGCHLD, nullptr, &policy) != 0 ||
        policy.sa_handler != SIG_DFL || (policy.sa_flags & SA_NOCLDWAIT))
      return std::nullopt;
    if (!privateDirectory(impl_->root.value) ||
        !privateDirectory(impl_->native.value) ||
        !executable(impl_->native.value, &impl_->executableIdentity, deadline))
      return std::nullopt;
    if (Clock::now() >= deadline) return std::nullopt;
    Fd output, childOut, error, childError;
    if (!pipeInto(output, childOut) || !pipeInto(error, childError))
      return std::nullopt;
    Fd input(::open("/dev/null", O_RDONLY | O_CLOEXEC));
    Spawn spawn;
    if (input.value < 0 || !spawn.init()) return std::nullopt;
    // Darwin SDK26 API: executable basename is resolved AFTER child fchdir into
    // THIS held native directory, never ambient cwd/PATH or a JS-supplied root.
    if (::posix_spawn_file_actions_addinherit_np(&spawn.actions,
                                                 impl_->native.value) != 0 ||
        ::posix_spawn_file_actions_addfchdir(&spawn.actions,
                                             impl_->native.value) != 0 ||
        ::posix_spawn_file_actions_addclose(&spawn.actions,
                                            impl_->native.value) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, input.value,
                                           STDIN_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, childOut.value,
                                           STDOUT_FILENO) != 0 ||
        ::posix_spawn_file_actions_adddup2(&spawn.actions, childError.value,
                                           STDERR_FILENO) != 0 ||
        ::posix_spawnattr_setflags(&spawn.attrs, POSIX_SPAWN_CLOEXEC_DEFAULT) !=
            0)
      return std::nullopt;
    char arg0[] = "legacy-failed-job-status-bridge";
    // Only this internal enum chooses the extra literal; no JS argv/root/job
    // selector.
    char resumeArgument[] = "resume";
    char* argv[] = {arg0, resume ? resumeArgument : nullptr, nullptr};
    char lang[] = "LANG=C", path[] = "PATH=/usr/bin:/bin";
    char* env[] = {lang, path, nullptr};
    Child child(impl_->stats);
    const int launched = ::posix_spawn(&child.pid, bridgeName, &spawn.actions,
                                       &spawn.attrs, argv, env);
    if (launched != 0) {
      child.pid = -1;
      return std::nullopt;
    }
    ++impl_->stats.spawned;
    impl_->stats.child_pid = child.pid;
    ::close(childOut.take());
    ::close(childError.take());
    std::string stdoutBytes, stderrBytes;
    bool stdoutEof = false, stderrEof = false;
    while (!(stdoutEof && stderrEof && child.poll())) {
      if (Clock::now() >= deadline) return std::nullopt;
      if (!stdoutEof && !readPipe(output.value, stdoutBytes, maximumView,
                                  stdoutEof, deadline))
        return std::nullopt;
      if (!stderrEof && !readPipe(error.value, stderrBytes, maximumError,
                                  stderrEof, deadline))
        return std::nullopt;
      pollfd fds[] = {
          {output.value, static_cast<short>(stdoutEof ? 0 : POLLIN), 0},
          {error.value, static_cast<short>(stderrEof ? 0 : POLLIN), 0}};
      if (::poll(fds, 2, 10) < 0 && errno != EINTR) return std::nullopt;
    }
    if (impl_->stats.reaped != 1 || impl_->stats.child_exit != 0 ||
        !stderrBytes.empty() ||
        !executable(impl_->native.value, &impl_->executableIdentity, deadline))
      return std::nullopt;
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER)
    if (resume) {
      auto view = decodeRefusal(stdoutBytes);
      if (!view) return std::nullopt;
      return Reply(std::move(*view));
    }
#endif
#if defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
    auto view = decodeExpiry(stdoutBytes, resume);
#else
    auto view = decode(stdoutBytes);
#endif
    if (!view) return std::nullopt;
    return Reply(std::move(*view));
  } catch (...) {
    return std::nullopt;
  }
}
}  // namespace healthmd_conformance
