// Synthetic native checksum-admission regression. No product activation or real user paths.
#include "agent-data-ingest-fresh-store.h"
#ifndef HEALTHMD_SYNTHETIC_CHECKSUM_TEST_ROOT
#error "A dedicated compile-time owner-only test directory is required."
#endif
#include <cstdio>
#include <cstdlib>
#include <fcntl.h>
#include <memory>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <utility>
#include <variant>
#include <vector>

namespace {
using namespace healthmd_conformance;
// Both facts come from the immutable same-scope Rust initialized store.
constexpr char kStoreId[] = HEALTHMD_SYNTHETIC_CHECKSUM_TEST_STORE_ID;
[[maybe_unused]] constexpr char kInitialRevision[] = HEALTHMD_SYNTHETIC_CHECKSUM_TEST_INITIAL_REVISION;
[[maybe_unused]] constexpr char kActualDigest[] =
    "a4d2321070d091aad57baadd30b105185605c0fba4fbf118aa69849f58ddfd95";
[[maybe_unused]] constexpr char kManifestDigest[] =
    "b80045610cc0ee65895580163f0e8d67fef9777e2f05cb171158fac3ba1dcba1";
void require(bool condition) {
  if (!condition)
    std::abort();
}
struct ConnectionCloser {
  void operator()(sqlite3 *connection) const noexcept {
    if (connection)
      sqlite3_close_v2(connection);
  }
};
using Connection = std::unique_ptr<sqlite3, ConnectionCloser>;
Connection openDatabase(const std::string &path, int flags) {
  sqlite3 *connection = nullptr;
  const int result = sqlite3_open_v2(path.c_str(), &connection, flags, nullptr);
  Connection owned(connection);
  require(result == SQLITE_OK && owned);
  return owned;
}
struct Statement {
  sqlite3_stmt *value = nullptr;
  Statement(sqlite3 *connection, const std::string &sql) {
    require(sqlite3_prepare_v2(connection, sql.c_str(), -1, &value, nullptr) == SQLITE_OK);
  }
  ~Statement() { sqlite3_finalize(value); }
  Statement(const Statement &) = delete;
};
sqlite3_int64 number(sqlite3 *connection, const std::string &sql) {
  Statement query(connection, sql);
  require(sqlite3_step(query.value) == SQLITE_ROW);
  require(sqlite3_column_type(query.value, 0) == SQLITE_INTEGER);
  const auto result = sqlite3_column_int64(query.value, 0);
  require(sqlite3_step(query.value) == SQLITE_DONE);
  return result;
}
std::string text(sqlite3 *connection, const std::string &sql) {
  Statement query(connection, sql);
  require(sqlite3_step(query.value) == SQLITE_ROW);
  require(sqlite3_column_type(query.value, 0) == SQLITE_TEXT);
  const int length = sqlite3_column_bytes(query.value, 0);
  const auto *bytes = sqlite3_column_text(query.value, 0);
  require(length >= 0 && bytes);
  const std::string result(reinterpret_cast<const char *>(bytes), static_cast<std::size_t>(length));
  require(sqlite3_step(query.value) == SQLITE_DONE);
  return result;
}
template <class T> void outsideScope(const std::variant<T, IngestFreshFailure> &result) {
  require(std::holds_alternative<IngestFreshFailure>(result));
  require(std::get<IngestFreshFailure>(result) == IngestFreshFailure::outside_scope);
}
void verifyFile(const std::string &path) {
  struct stat status {};
  require(lstat(path.c_str(), &status) == 0);
  require(S_ISREG(status.st_mode) && (status.st_mode & 0777) == 0600 && status.st_uid == getuid());
}
[[maybe_unused]] void verifyEmptyInitialized(sqlite3 *connection) {
  require(number(connection, "PRAGMA application_id") == 0x484d4441);
  require(number(connection, "PRAGMA user_version") == 2);
  require(number(connection, "SELECT count(*) FROM store_meta") == 2);
  require(text(connection, "SELECT value FROM store_meta WHERE key = 'store_id'") == kStoreId);
  require(text(connection, "SELECT value FROM store_meta WHERE key = 'content_revision'") ==
          kInitialRevision);
  constexpr const char *emptyTables[] = {
      "artifacts", "artifact_schemas", "artifact_detail_levels", "records", "artifact_sources",
      "supersessions", "imports", "ingested_partitions", "sqlite_sequence"};
  for (const auto *table : emptyTables)
    require(number(connection, "SELECT count(*) FROM " + std::string(table)) == 0);
  require(number(connection, "SELECT count(*) FROM sqlite_master WHERE type = 'table'") == 10);
  require(number(connection, "SELECT count(*) FROM sqlite_master WHERE type IN ('view','trigger')") ==
          0);
}
} // namespace

int main(int argc, char **) {
  require(argc == 1); // No runtime path or fixture selection.
  const std::string root = HEALTHMD_SYNTHETIC_CHECKSUM_TEST_ROOT;
  require(!root.empty() && root.front() == '/' && root.back() != '/');
  struct stat rootStatus {};
  require(lstat(root.c_str(), &rootStatus) == 0);
  require(S_ISDIR(rootStatus.st_mode) && (rootStatus.st_mode & 0777) == 0700 &&
          rootStatus.st_uid == getuid());
  const std::string path = root + "/checksum-rejection.sqlite";
  const int fd = open(path.c_str(), O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0600);
  require(fd >= 0);
  require(close(fd) == 0);
  verifyFile(path);
  auto connection = openDatabase(path, SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOMUTEX);
  unsigned uuidCalls = 0;
  NativeFreshProviders providers;
  providers.store_id = [&uuidCalls]() {
    ++uuidCalls;
    return std::string(kStoreId);
  };
  providers.first_imported_at = []() -> std::string { std::abort(); };
  providers.partition_accepted_at = []() -> std::string { std::abort(); };
  providers.abort_commit = [](FreshWritePhase phase) {
    require(phase == FreshWritePhase::initialization);
    return false;
  };
  const std::string raw = "{\"synthetic_marker\": ";
  require(raw.size() == 21);
  auto initialized = NativeIngestFreshStore::initialize(
      connection.release(), std::vector<std::uint8_t>(raw.begin(), raw.end()),
      std::move(providers), FreshPayloadScope::apple_v8_checksum_mismatch_fixture);
#if defined(HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION) && \
    HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION == 1
  require(std::holds_alternative<std::unique_ptr<NativeIngestFreshStore>>(initialized));
  auto store = std::move(std::get<std::unique_ptr<NativeIngestFreshStore>>(initialized));
  require(uuidCalls == 1);
  const auto before = store->status();
  require(std::holds_alternative<IngestFreshStatus>(before));
  require(std::get<IngestFreshStatus>(before).store_id == kStoreId);
  require(std::get<IngestFreshStatus>(before).content_revision == kInitialRevision);
  require(!std::get<IngestFreshStatus>(before).promoted);
  const auto count = store->byteCount();
  require(std::holds_alternative<std::string>(count) && std::get<std::string>(count) == "21");
  const auto digest = store->sha256();
  require(std::holds_alternative<std::string>(digest) &&
          std::get<std::string>(digest) == kActualDigest);
  outsideScope(store->prepare("2026-03-15", "21", kManifestDigest));
  outsideScope(store->prepare("2026-03-15", "21", kActualDigest));
  outsideScope(store->readUpload(FreshUpload{}));
  outsideScope(store->hashIndex(FreshUpload{}, FreshIndexTranscript::upload,
                                std::vector<std::uint8_t>(raw.begin(), raw.end())));
  outsideScope(store->commit(FreshUpload{}, FreshDerivedIndex{}));
  const auto after = store->status();
  require(std::holds_alternative<IngestFreshStatus>(after));
  require(std::get<IngestFreshStatus>(after).content_revision == kInitialRevision &&
          !std::get<IngestFreshStatus>(after).promoted);
  store->close();
  store->close();
  auto readback = openDatabase(path, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX);
  verifyEmptyInitialized(readback.get());
  std::puts("passed checksum scope: initialized-empty, native facts exact, no token/promotion");
#else
  outsideScope(initialized);
  require(uuidCalls == 0);
  auto readback = openDatabase(path, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX);
  require(number(readback.get(), "PRAGMA application_id") == 0);
  require(number(readback.get(), "PRAGMA user_version") == 0);
  require(number(readback.get(), "SELECT count(*) FROM sqlite_master") == 0);
  std::puts("passed disabled checksum scope: no initialization or provider calls");
#endif
  verifyFile(path);
}
