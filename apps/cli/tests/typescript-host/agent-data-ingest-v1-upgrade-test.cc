// Standalone native proof. Generated config binds one NEW task-owned clone at compile time.
// No argv/environment selector, create flag, V8, ordinary incoming upload or credential access.
#include "agent-data-ingest-v1-upgrade.h"
#include "agent-data-ingest-v1-upgrade-test-config.h"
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
    require(root.find("/.pi/rn-migration/C2-agent-data-retained-sqlite-next/private-write-stage/") != std::string::npos);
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
struct Counts { unsigned times = 0, migrations = 0, promotions = 0; };
std::unique_ptr<NativeIngestV1Upgrade> owner(Guard& guard, Counts& calls) {
  NativeV1UpgradeProviders providers;
  providers.partition_accepted_at = [&] {
    ++calls.times;
    return std::string(fixture::accepted_at);
  };
  providers.abort_commit = [&](V1UpgradePhase phase) {
    if (phase == V1UpgradePhase::migration) ++calls.migrations;
    else ++calls.promotions;
    return false;
  };
  return take(NativeIngestV1Upgrade::adopt(guard.connect(),
      std::vector<std::uint8_t>(std::begin(fixture::stored_artifact), std::end(fixture::stored_artifact)),
      fixture::seed == 1 ? V1UpgradeSeed::first : V1UpgradeSeed::second, std::move(providers)));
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
    Guard guard;
    Counts calls;
    auto first = owner(guard, calls);
    require(take(first->status()).schema_version == 1);
    refused(first->snapshot());
    const auto migrated = take(first->migrateExisting());
    require(migrated.schema_version == 2 && !migrated.promoted);
    require(calls.migrations == 1 && calls.promotions == 0 && calls.times == 0);
    const auto old_cap = take(first->snapshot());
    require(take(first->readUpload(old_cap)).size() == 186);
    first->close();
    refused(first->readUpload(old_cap));
    first.reset();
    guard.verify();

    // Independent close/reopen confirms migration-only is durable before incoming approval.
    auto second = owner(guard, calls);
    const auto cold = take(second->migrateExisting());
    require(cold.schema_version == 2 && cold.store_id == migrated.store_id && cold.content_revision == migrated.content_revision);
    require(calls.migrations == 1 && calls.times == 0);
    refused(second->readUpload(old_cap));
    refused(second->readUpload(nullptr));
    const auto cap = take(second->snapshot());
    refused(second->promote(cap, "2026-03-16", "186", fixture::artifact_sha256));
    refused(second->promote(cap, "2026-03-15", "187", fixture::artifact_sha256));
    refused(second->promote(cap, "2026-03-15", "186", std::string(64, '0')));
    require(calls.times == 0 && calls.promotions == 0);
    const auto partition = take(second->promote(cap, "2026-03-15", "186", fixture::artifact_sha256));
    require(partition.owner_date == "2026-03-15" && partition.revision_id == fixture::artifact_sha256);
    require(partition.byte_count_decimal == "186" && partition.complete_revision_present && !partition.partial_revision_present);
    require(calls.migrations == 1 && calls.promotions == 1 && calls.times == 1);
    refused(second->promote(cap, "2026-03-15", "186", fixture::artifact_sha256));
    refused(second->readUpload(cap));
    const auto completed = take(second->status());
    require(completed.promoted && completed.content_revision == migrated.content_revision && completed.store_id == migrated.store_id);
    second->close();
    second.reset();
    sqlite3* readback = guard.connect(true);
    try { coldCheck(readback); } catch (...) { sqlite3_close_v2(readback); throw; }
    require(sqlite3_close_v2(readback) == SQLITE_OK);
    guard.verify();
    std::cout << "{\"native_only\":true,\"migration_commits\":1,\"promotion_commits\":1,\"timestamp_calls\":1,\"cold_reopens\":2,\"same_held_inode\":true}\n";
    return 0;
  } catch (...) {
    std::cerr << "native_upgrade_proof_failed\n";
    return 1;
  }
}
