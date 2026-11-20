// Additive deterministic native commit-abort proof. Generated config binds one NEW task-owned clone at compile time.
// No argv/environment selector, create flag, V8, ordinary incoming upload or credential access.
#include "agent-data-ingest-v1-upgrade.h"
#include "agent-data-ingest-v1-upgrade-fault-test-config.h"
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <utility>

namespace {
using namespace healthmd_conformance;
namespace fixture = healthmd_upgrade_test;
void require(bool value) { if (!value) throw std::runtime_error("native_upgrade_proof_failed"); }
struct Fd {
  int value;
  explicit Fd(int fd) : value(fd) { require(fd >= 0); }
  ~Fd() { close(value); }
  Fd(const Fd&) = delete;
};
struct Guard {
  std::string path = fixture::database_path;
  std::string root;
  std::unique_ptr<Fd> directory, file;
  struct stat original{}, original_root{};
  Guard() {
    const auto slash = path.rfind('/');
    require(slash != std::string::npos && path.substr(slash) == "/store.sqlite");
    root = path.substr(0, slash);
    require(root.find("/.pi/rn-migration/C2-agent-data-retained-sqlite-next/private-write-fault-stage/") != std::string::npos);
    directory = std::make_unique<Fd>(open(root.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    file = std::make_unique<Fd>(openat(directory->value, "store.sqlite", O_RDWR | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC));
    require(fstat(directory->value, &original_root) == 0 && S_ISDIR(original_root.st_mode));
    require(original_root.st_uid == geteuid() && (original_root.st_mode & 0777) == 0700);
    require(fstat(file->value, &original) == 0 && S_ISREG(original.st_mode));
    require(original.st_uid == geteuid() && (original.st_mode & 0777) == 0600 && original.st_nlink == 1);
    verify();
  }
  void verify() const {
    struct stat current{}, entry{}, current_root{};
    require(lstat(root.c_str(), &current_root) == 0 && S_ISDIR(current_root.st_mode));
    require(current_root.st_dev == original_root.st_dev && current_root.st_ino == original_root.st_ino);
    require(fstat(file->value, &current) == 0 && fstatat(directory->value, "store.sqlite", &entry, AT_SYMLINK_NOFOLLOW) == 0);
    require(S_ISREG(entry.st_mode) && current.st_dev == original.st_dev && current.st_ino == original.st_ino);
    require(entry.st_dev == original.st_dev && entry.st_ino == original.st_ino);
  }
  sqlite3* connect(bool readonly = false) const {
    verify();
    sqlite3* db = nullptr;
    const int result = sqlite3_open_v2(path.c_str(), &db,
        (readonly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE) | SQLITE_OPEN_FULLMUTEX | SQLITE_OPEN_NOFOLLOW, nullptr);
    if (result != SQLITE_OK) { sqlite3_close_v2(db); throw std::runtime_error("native_upgrade_open_failed"); }
    // This does NOT prove SQLite's descriptor is our held descriptor. Exact closed roots only;
    // no generic path/VFS, hostile race, multiple-writer or WAL profile qualification.
    try { verify(); } catch (...) { sqlite3_close_v2(db); throw; }
    return db;
  }
};
template<class T> T take(std::variant<T, V1UpgradeFailure> value) {
  require(std::holds_alternative<T>(value));
  return std::get<T>(std::move(value));
}
template<class T> void refused(const std::variant<T, V1UpgradeFailure>& value) {
  require(std::holds_alternative<V1UpgradeFailure>(value));
  require(std::get<V1UpgradeFailure>(value) == V1UpgradeFailure::outside_scope);
}

struct Counts { unsigned times = 0, migrations = 0, promotions = 0, aborts = 0; };
std::unique_ptr<NativeIngestV1Upgrade> owner(Guard& guard, Counts& calls, bool inject) {
  NativeV1UpgradeProviders providers;
  providers.partition_accepted_at = [&] {
    ++calls.times;
    return std::string(fixture::accepted_at);
  };
  providers.abort_commit = [&, inject](V1UpgradePhase phase) {
    if (phase == V1UpgradePhase::migration) ++calls.migrations;
    else ++calls.promotions;
    const bool abort = inject &&
        ((fixture::abort_phase == 1 && phase == V1UpgradePhase::migration) ||
         (fixture::abort_phase == 2 && phase == V1UpgradePhase::promotion));
    if (abort) ++calls.aborts;
    return abort;
  };
  return take(NativeIngestV1Upgrade::adopt(guard.connect(),
      std::vector<std::uint8_t>(std::begin(fixture::stored_artifact), std::end(fixture::stored_artifact)),
      fixture::seed == 1 ? V1UpgradeSeed::first : V1UpgradeSeed::second, std::move(providers)));
}
template<class T> void aborted(const std::variant<T, V1UpgradeFailure>& value) {
  require(std::holds_alternative<V1UpgradeFailure>(value));
  require(std::get<V1UpgradeFailure>(value) == V1UpgradeFailure::unavailable);
}
void coldCheck(sqlite3* db) {
  sqlite3_stmt* statement = nullptr;
  require(sqlite3_prepare_v2(db,
      "SELECT revision_id,owner_date,completeness,covered_owner_dates,byte_count,accepted_at FROM ingested_partitions", -1,
      &statement, nullptr) == SQLITE_OK);
  struct Finalize { sqlite3_stmt* statement; ~Finalize() { sqlite3_finalize(statement); } } cleanup{statement};
  require(sqlite3_step(statement) == SQLITE_ROW);
  auto equal = [&](int column, const char* expected) {
    require(sqlite3_column_type(statement, column) == SQLITE_TEXT);
    const auto* data = sqlite3_column_text(statement, column);
    const int length = sqlite3_column_bytes(statement, column);
    require(std::string(reinterpret_cast<const char*>(data), static_cast<std::size_t>(length)) == expected);
  };
  equal(0, "5769a86804f5c3b6ade1f3f66025333a0f15bd03f8e4b3095625c3c3b2018bd5");
  equal(1, "2026-03-15");
  equal(2, "complete");
  require(sqlite3_column_type(statement, 3) == SQLITE_NULL && sqlite3_column_int64(statement, 4) == 186);
  equal(5, fixture::accepted_at);
  require(sqlite3_step(statement) == SQLITE_DONE);
}

} // namespace
int main(int argc, char**) {
  try {
    require(argc == 1 && (fixture::seed == 1 || fixture::seed == 2));
    require(fixture::abort_phase == 1 || fixture::abort_phase == 2);
    Guard guard;
    Counts calls;
    auto first = owner(guard, calls, true);
    const auto original = take(first->status());
    require(original.schema_version == 1 && !original.promoted);
    V1UpgradeSnapshot failed_cap;
    if (fixture::abort_phase == 1) {
      aborted(first->migrateExisting());
      require(calls.times == 0 && calls.migrations == 1 && calls.promotions == 0 && calls.aborts == 1);
      refused(first->snapshot());
    } else {
      require(take(first->migrateExisting()).schema_version == 2);
      require(calls.times == 0 && calls.migrations == 1 && calls.promotions == 0);
      failed_cap = take(first->snapshot());
      require(take(first->readUpload(failed_cap)).size() == 186);
      aborted(first->promote(failed_cap, "2026-03-15", "186", fixture::artifact_sha256));
      require(calls.times == 1 && calls.migrations == 1 && calls.promotions == 1 && calls.aborts == 1);
      // A failed promotion attempt consumed the token; retry requires a cold native owner.
      refused(first->readUpload(failed_cap));
      refused(first->promote(failed_cap, "2026-03-15", "186", fixture::artifact_sha256));
    }
    const auto failed = take(first->status());
    require(failed.schema_version == fixture::abort_phase && !failed.promoted);
    require(failed.store_id == original.store_id && failed.content_revision == original.content_revision);
    std::cout << "{\"attempt\":1,\"failure\":\"unavailable\",\"schema_version\":" << failed.schema_version
              << ",\"promotion_committed\":false,\"timestamp_calls\":" << calls.times
              << ",\"owned_commit_aborts\":1}\n" << std::flush;
    first->close();
    if (failed_cap) refused(first->readUpload(failed_cap));
    first.reset();
    guard.verify();

    // adopt verifies the ENTIRE exact known v1 or schema2-zero-partition typed preimage.
    // Thus this cold boundary cannot silently accept a partial row or missing old import.
    auto retry = owner(guard, calls, false);
    const auto reopened = take(retry->status());
    require(reopened.schema_version == fixture::abort_phase && !reopened.promoted);
    require(reopened.store_id == original.store_id && reopened.content_revision == original.content_revision);
    std::cout << "{\"cold_after_abort\":true,\"schema_version\":" << reopened.schema_version
              << ",\"exact_frozen_empty_partition_state\":true}\n" << std::flush;
    refused(retry->readUpload(nullptr));
    if (failed_cap) refused(retry->readUpload(failed_cap));
    require(take(retry->migrateExisting()).schema_version == 2);
    // T1 abort requires another T1. T2 abort already committed T1 and must NOT repeat it.
    require(calls.migrations == (fixture::abort_phase == 1 ? 2U : 1U));
    const auto cap = take(retry->snapshot());
    require(take(retry->readUpload(cap)).size() == 186);
    const auto accepted = take(retry->promote(cap, "2026-03-15", "186", fixture::artifact_sha256));
    require(accepted.owner_date == "2026-03-15" && accepted.byte_count_decimal == "186");
    require(accepted.revision_id == fixture::artifact_sha256 && accepted.complete_revision_present && !accepted.partial_revision_present);
    require(calls.times == (fixture::abort_phase == 1 ? 1U : 2U));
    require(calls.promotions == (fixture::abort_phase == 1 ? 1U : 2U) && calls.aborts == 1);
    refused(retry->readUpload(cap));
    refused(retry->promote(cap, "2026-03-15", "186", fixture::artifact_sha256));
    const auto completed = take(retry->status());
    require(completed.promoted && completed.store_id == original.store_id && completed.content_revision == original.content_revision);
    retry->close();
    retry.reset();
    sqlite3* readback = guard.connect(true);
    try { coldCheck(readback); } catch (...) { sqlite3_close_v2(readback); throw; }
    require(sqlite3_close_v2(readback) == SQLITE_OK);
    guard.verify();
    std::cout << "{\"attempt\":2,\"status\":\"accepted_native_partition\",\"schema_version\":2,\"migration_callbacks\":"
              << calls.migrations << ",\"promotion_callbacks\":" << calls.promotions
              << ",\"timestamp_calls\":" << calls.times << ",\"same_held_inode\":true}\n";
    return 0;
  } catch (...) {
    std::cerr << "native_upgrade_fault_proof_failed\n";
    return 1;
  }
}
