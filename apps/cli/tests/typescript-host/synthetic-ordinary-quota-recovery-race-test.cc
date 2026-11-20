// Additive native deterministic hook probe. Never changes the frozen recovery kernel.
#include "synthetic-ordinary-quota-interop.h"
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <cerrno>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
#ifndef HEALTHMD_QUOTA_RECOVERY_RACE_ROOT
#error "Compile fixed task-owned race-probe-stage/state; no discovery or runtime path."
#endif
#if !defined(HEALTHMD_SYNTHETIC_QUOTA_RECOVERY) || HEALTHMD_SYNTHETIC_QUOTA_RECOVERY != 1
#error "Explicit synthetic recovery hook probe only."
#endif
namespace {
using namespace healthmd_conformance;
namespace fs = std::filesystem;
constexpr char kResidual[] = "00000000-0000-4000-8000-000000000001--global--ordinary";
void check(bool value) { if (!value) throw std::runtime_error("native recovery hook proof failed"); }
struct Fd {
  int value;
  explicit Fd(int descriptor) : value(descriptor) { check(value >= 0); }
  ~Fd() { ::close(value); }
  Fd(const Fd&) = delete;
};
struct Identity { dev_t device; ino_t inode; };
Identity identity(const fs::path& path, bool directory = false) {
  struct stat value{};
  check(::lstat(path.c_str(), &value) == 0);
  check(directory ? S_ISDIR(value.st_mode) : S_ISREG(value.st_mode));
  check(value.st_uid == ::geteuid() && (value.st_mode & 0777) == (directory ? 0700 : 0600));
  if (!directory) check(value.st_nlink == 1);
  return {value.st_dev, value.st_ino};
}
void same(const Identity& first, const Identity& second) {
  check(first.device == second.device && first.inode == second.inode);
}
void makeDirectory(const fs::path& path) {
  check(::mkdir(path.c_str(), 0700) == 0);
  (void)identity(path, true);
}
void create(const fs::path& path, const std::vector<std::uint8_t>& bytes) {
  Fd file(::open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600));
  check(::fchmod(file.value, 0600) == 0);
  std::size_t offset = 0;
  while (offset < bytes.size()) {
    const auto written = ::write(file.value, bytes.data() + offset, bytes.size() - offset);
    if (written < 0 && errno == EINTR) continue;
    check(written > 0);
    offset += static_cast<std::size_t>(written);
  }
  (void)identity(path);
}
std::vector<std::uint8_t> read(const fs::path& path) {
  (void)identity(path);
  Fd file(::open(path.c_str(), O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC));
  struct stat value{};
  check(::fstat(file.value, &value) == 0 && value.st_size >= 0 && value.st_size <= 65536);
  std::vector<std::uint8_t> out(static_cast<std::size_t>(value.st_size));
  std::size_t offset = 0;
  while (offset < out.size()) {
    const auto got = ::pread(file.value, out.data() + offset, out.size() - offset, static_cast<off_t>(offset));
    if (got < 0 && errno == EINTR) continue;
    check(got > 0);
    offset += static_cast<std::size_t>(got);
  }
  return out;
}
std::vector<int> descriptors() {
  // Full process descriptor-table limit, not only a low descriptor sample. No descriptors
  // are opened by this inventory; coordinator may record a bounded child RLIMIT_NOFILE.
  const int limit = ::getdtablesize();
  check(limit > 0);
  std::vector<int> out;
  for (int fd = 0; fd < limit; ++fd) {
    errno = 0;
    const int flags = ::fcntl(fd, F_GETFD);
    if (flags >= 0) out.push_back(fd);
    else check(errno == EBADF);
  }
  return out;
}
std::size_t entries(const fs::path& path) {
  std::size_t count = 0;
  for (const auto& value : fs::directory_iterator(path)) { (void)value; ++count; }
  return count;
}
void refused(const SyntheticOrdinaryQuotaLease::Result& result) {
  check(std::holds_alternative<SyntheticQuotaResult>(result));
  check(std::get<SyntheticQuotaResult>(result) == SyntheticQuotaResult::unavailable);
}
enum class Scenario { entry, reservations, root };
void run(const fs::path& parent, Scenario scenario, unsigned repeat) {
  const char* label = scenario == Scenario::entry ? "entry" : scenario == Scenario::reservations ? "reservations" : "root";
  const auto unit = parent / (std::string(label) + '-' + std::to_string(repeat));
  makeDirectory(unit);
  const auto root_path = unit / "root";
  makeDirectory(root_path);
  const auto reservations = root_path / ".storage-reservations";
  makeDirectory(reservations);
  const auto residual = reservations / kResidual;
  const std::vector<std::uint8_t> original(4096, 0);
  const std::vector<std::uint8_t> replacement{'o','w','n','e','d','-','r','e','p','l','a','c','e','m','e','n','t',0};
  create(residual, original);
  const auto original_file = identity(residual);
  const auto original_root = identity(root_path, true);
  const auto original_directory = identity(reservations, true);
  auto opened = ExistingIdentityRoot::open(root_path.string());
  check(std::holds_alternative<ExistingIdentityRoot>(opened));
  auto root = std::move(std::get<ExistingIdentityRoot>(opened));
  const auto baseline = descriptors();
  unsigned first_hook = 0, second_hook = 0;
  Identity replacement_file{};
  SyntheticRecoveryHooks hooks;
  hooks.after_reservation_opened = [&] {
    ++first_hook;
    if (scenario != Scenario::entry) return;
    // Original admitted inode is retained outside root, never destroyed/modified.
    check(::rename(residual.c_str(), (unit / "retained-original.bin").c_str()) == 0);
    create(residual, replacement);
    replacement_file = identity(residual);
    check(replacement_file.device != original_file.device || replacement_file.inode != original_file.inode);
  };
  hooks.after_recovery_before_own_lease = [&] {
    ++second_hook;
    if (scenario == Scenario::reservations) {
      check(::rename(reservations.c_str(), (unit / "retained-reservations").c_str()) == 0);
      makeDirectory(reservations);
      create(reservations / "sentinel.bin", replacement);
      replacement_file = identity(reservations / "sentinel.bin");
    } else if (scenario == Scenario::root) {
      check(::rename(root_path.c_str(), (unit / "retained-root").c_str()) == 0);
      makeDirectory(root_path);
      create(root_path / "sentinel.bin", replacement);
      replacement_file = identity(root_path / "sentinel.bin");
    }
  };
  refused(SyntheticOrdinaryQuotaLease::tryForClosedRecoveryLayout(root, 128, hooks));
  check(first_hook == 1 && second_hook == (scenario == Scenario::entry ? 0U : 1U));
  check(descriptors() == baseline);
  if (scenario == Scenario::entry) {
    same(identity(unit / "retained-original.bin"), original_file);
    check(read(unit / "retained-original.bin") == original);
    same(identity(residual), replacement_file);
    check(read(residual) == replacement && entries(reservations) == 1);
    same(identity(root_path, true), original_root);
    same(identity(reservations, true), original_directory);
  } else if (scenario == Scenario::reservations) {
    same(identity(unit / "retained-reservations", true), original_directory);
    check(entries(unit / "retained-reservations") == 0); // Legitimate stale pruning preceded the hook.
    same(identity(reservations / "sentinel.bin"), replacement_file);
    check(read(reservations / "sentinel.bin") == replacement && entries(reservations) == 1);
    same(identity(root_path, true), original_root);
  } else {
    same(identity(unit / "retained-root", true), original_root);
    same(identity(unit / "retained-root/.storage-reservations", true), original_directory);
    check(entries(unit / "retained-root/.storage-reservations") == 0);
    same(identity(root_path / "sentinel.bin"), replacement_file);
    check(read(root_path / "sentinel.bin") == replacement && entries(root_path) == 1);
    check(!fs::exists(unit / "retained-root/identity.json"));
  }
  check(!fs::exists(root_path / "identity.json"));
  // No publisher call in this probe. Refusal before own lease is checked by exact remaining
  // entries above; descriptor-table equality covers all closed error-path ownership.
  std::cout << "{\"case\":\"" << label << "\",\"repeat\":" << repeat
            << ",\"refused\":true,\"first_hook\":" << first_hook
            << ",\"second_hook\":" << second_hook << ",\"fd_balanced\":true}\n" << std::flush;
}
} // namespace
int main(int argc, char**) {
  try {
    check(argc == 1);
    const fs::path base(HEALTHMD_QUOTA_RECOVERY_RACE_ROOT);
    check(base.is_absolute() && base.filename() == "state" && base.parent_path().filename() == "race-probe-stage");
    check(base.string().find("/.pi/rn-migration/C2-trust-or-filesystem-readiness-next/") != std::string::npos);
    (void)identity(base, true); // Owner precreates only this fresh private task directory.
    const auto process_baseline = descriptors();
    for (unsigned repeat = 0; repeat < 8; ++repeat) {
      for (auto scenario : {Scenario::entry, Scenario::reservations, Scenario::root}) {
        run(base, scenario, repeat);
        check(descriptors() == process_baseline); // Includes ExistingIdentityRoot destruction.
      }
    }
    std::cout << "{\"status\":\"passed_deterministic_hook_refusals\",\"cases\":24,\"arbitrary_race_claim\":false}\n";
    return 0;
  } catch (...) {
    std::cerr << "native recovery hook proof failed\n";
    return 1;
  }
}
