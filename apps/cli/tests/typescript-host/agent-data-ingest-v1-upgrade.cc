// Source-adapted from data_sqlite.rs::migrate and ingest.rs::promote. Exact literal DDL/SQL and
// typed-state framing provenance are retained by this private proof's source manifest.
// No general writer, new-artifact insertion, V8, filesystem path or incoming-upload reader.
#include "agent-data-ingest-v1-upgrade.h"
#include <CommonCrypto/CommonDigest.h>
#include <algorithm>
#include <array>
#include <bit>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <string_view>
#include <type_traits>
#include <utility>

namespace healthmd_conformance {
namespace {
using Failure = V1UpgradeFailure;
struct Outside {};
struct Unavailable {};
struct UnknownCommit {};
void scope(bool value) { if (!value) throw Outside{}; }
void check(bool value) { if (!value) throw Unavailable{}; }
struct Statement {
  sqlite3_stmt* p = nullptr;
  Statement(sqlite3* db, const char* sql) {
    if (sqlite3_prepare_v2(db, sql, -1, &p, nullptr) != SQLITE_OK) {
      sqlite3_finalize(p);
      throw Unavailable{};
    }
  }
  ~Statement() { sqlite3_finalize(p); }
  Statement(const Statement&) = delete;
  bool row() {
    const int result = sqlite3_step(p);
    check(result == SQLITE_ROW || result == SQLITE_DONE);
    return result == SQLITE_ROW;
  }
  std::string textAt(int column) const {
    scope(sqlite3_column_type(p, column) == SQLITE_TEXT);
    const int size = sqlite3_column_bytes(p, column);
    const auto* bytes = sqlite3_column_text(p, column);
    scope(size >= 0 && (size == 0 || bytes));
    return {bytes ? reinterpret_cast<const char*>(bytes) : "", static_cast<std::size_t>(size)};
  }
  sqlite3_int64 integerAt(int column) const {
    scope(sqlite3_column_type(p, column) == SQLITE_INTEGER);
    return sqlite3_column_int64(p, column);
  }
  void bindText(int index, std::string_view value) {
    scope(value.size() <= static_cast<std::size_t>(std::numeric_limits<int>::max()));
    check(sqlite3_bind_text(p, index, value.data(), static_cast<int>(value.size()), SQLITE_TRANSIENT) == SQLITE_OK);
  }
};
void exec(sqlite3* db, const char* sql) {
  check(sqlite3_exec(db, sql, nullptr, nullptr, nullptr) == SQLITE_OK);
}
sqlite3_int64 number(sqlite3* db, const char* sql) {
  Statement query(db, sql);
  scope(query.row());
  const auto value = query.integerAt(0);
  scope(!query.row());
  return value;
}
std::string text(sqlite3* db, const char* sql) {
  Statement query(db, sql);
  scope(query.row());
  auto value = query.textAt(0);
  scope(!query.row());
  return value;
}
std::string hash(const std::vector<std::uint8_t>& bytes) {
  scope(bytes.size() <= std::numeric_limits<CC_LONG>::max());
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> result{};
  check(CC_SHA256(bytes.data(), static_cast<CC_LONG>(bytes.size()), result.data()) != nullptr);
  constexpr char hex[] = "0123456789abcdef";
  std::string out;
  out.reserve(64);
  for (const auto value : result) { out += hex[value >> 4]; out += hex[value & 15]; }
  return out;
}
// Existing replay diagnostic's framed typed-cell transcript; standard native SHA256 only.
// 1MiB is a closed synthetic guard allocation, not a public store quota.
struct Transcript {
  std::vector<std::uint8_t> bytes;
  void append(const void* source, std::size_t size) {
    scope(size <= 1048576 - bytes.size());
    if (!size) return;
    const auto* begin = static_cast<const std::uint8_t*>(source);
    bytes.insert(bytes.end(), begin, begin + size);
  }
  void number(std::uint64_t value) {
    std::array<std::uint8_t, 8> encoded{};
    for (unsigned i = 0; i < 8; ++i) encoded[7 - i] = static_cast<std::uint8_t>(value >> (i * 8));
    append(encoded.data(), encoded.size());
  }
  void frame(std::string_view value) { number(value.size()); append(value.data(), value.size()); }
};
std::string fingerprint(sqlite3* db, bool version2, bool skip_partition_rows = false) {
  Transcript out;
  Statement schema(db, "SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_master ORDER BY type,name");
  std::vector<std::string> tables;
  while (schema.row()) {
    const auto type = schema.textAt(0), name = schema.textAt(1);
    scope(type != "trigger" && type != "view");
    for (int i = 0; i < 4; ++i) out.frame(schema.textAt(i));
    if (type == "table" && name != "sqlite_sequence") tables.push_back(name);
  }
  std::vector<std::string> expected = {"artifact_detail_levels", "artifact_schemas", "artifact_sources", "artifacts", "imports"};
  if (version2) expected.push_back("ingested_partitions");
  expected.insert(expected.end(), {"records", "store_meta", "supersessions"});
  scope(tables == expected);
  for (const auto& name : tables) {
    out.frame(name);
    if (name == "ingested_partitions" && skip_partition_rows) continue;
    // Names are the exact whitelist above, never caller or JS identifiers.
    const auto quoted = '"' + name + '"';
    Statement columns(db, ("PRAGMA table_info(" + quoted + ")").c_str());
    unsigned count = 0;
    while (columns.row()) ++count;
    scope(count > 0 && count <= 32);
    std::string sql = "SELECT * FROM " + quoted + " ORDER BY ";
    for (unsigned i = 1; i <= count; ++i) { if (i != 1) sql += ','; sql += std::to_string(i); }
    Statement rows(db, sql.c_str());
    while (rows.row()) {
      out.number(count);
      for (unsigned i = 0; i < count; ++i) {
        const int type = sqlite3_column_type(rows.p, static_cast<int>(i));
        out.number(static_cast<std::uint64_t>(type));
        if (type == SQLITE_NULL) continue;
        if (type == SQLITE_INTEGER) {
          out.number(static_cast<std::uint64_t>(sqlite3_column_int64(rows.p, static_cast<int>(i))));
          continue;
        }
        if (type == SQLITE_FLOAT) {
          out.number(std::bit_cast<std::uint64_t>(sqlite3_column_double(rows.p, static_cast<int>(i))));
          continue;
        }
        scope(type == SQLITE_TEXT || type == SQLITE_BLOB);
        const int size = sqlite3_column_bytes(rows.p, static_cast<int>(i));
        const void* value = type == SQLITE_TEXT ? static_cast<const void*>(sqlite3_column_text(rows.p, static_cast<int>(i)))
                                               : sqlite3_column_blob(rows.p, static_cast<int>(i));
        scope(size >= 0 && size <= 1048576 && (!size || value));
        out.number(static_cast<std::uint64_t>(size));
        out.append(value, static_cast<std::size_t>(size));
      }
    }
  }
  return hash(out.bytes);
}
struct SeedProof { const char* v1; const char* v2_empty; const char* store_id; const char* revision; };
SeedProof seedProof(V1UpgradeSeed seed) {
  switch (seed) {
  case V1UpgradeSeed::first:
    return {"eb27c690c4e564e0198e1036400b693a0e9204abcda6591638a0d5a464c3a0e6",
            "858d8aee79493c2c7936ee98d93cdfa86f9ca583f6d99d83e2d0f980de9a9470",
            "3af563eab7f44920a9606f653085f3de", "fa2b397e86a31724df6a7e0ad9aee9a5fdf67bf953d4f2709a08defc2cc64e33"};
  case V1UpgradeSeed::second:
    return {"256f6d7e125b67129ec760f832645547a87ae42c639808bc1020ae2ce0d42147",
            "646f6ba79f0e01578677b97373dc1edfb2af3d24e8251a4ccf5b14f5b35c2dc7",
            "e1b524b02e9b4a568cf03d4a2d69eb1e", "517613508be08d65d3bfee1c6eb8224e1fa60a61ad221b2b4b078d5ec7a592cc"};
  }
  throw Outside{};
}
constexpr char kArtifact[] = "5769a86804f5c3b6ade1f3f66025333a0f15bd03f8e4b3095625c3c3b2018bd5";
constexpr char kDate[] = "2026-03-15";

// Literal DDL identical to the qualified fresh module and owning Rust migrate.
constexpr char kSCHEMA_V1[] = R"SQL(CREATE TABLE IF NOT EXISTS store_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY,
    byte_count INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    physical_format TEXT NOT NULL CHECK (physical_format IN ('json', 'ndjson')),
    capture_status TEXT NOT NULL,
    record_count INTEGER NOT NULL,
    payload BLOB NOT NULL,
    first_imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifact_schemas (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    position INTEGER NOT NULL,
    schema TEXT NOT NULL,
    schema_version INTEGER,
    PRIMARY KEY (artifact_id, position)
);
CREATE TABLE IF NOT EXISTS artifact_detail_levels (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    detail_level TEXT NOT NULL CHECK (detail_level IN ('common', 'lossless')),
    PRIMARY KEY (artifact_id, detail_level)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS records (
    record_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    locator_type TEXT NOT NULL CHECK (locator_type IN ('json_pointer', 'ndjson_line')),
    locator_value TEXT NOT NULL,
    metric_ids TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_schema TEXT NOT NULL,
    source_schema_version INTEGER,
    detail_level TEXT NOT NULL CHECK (detail_level IN ('common', 'lossless')),
    owner_date TEXT,
    start_time TEXT,
    end_time TEXT,
    capture_status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_artifact ON records(artifact_id);
CREATE INDEX IF NOT EXISTS records_detail ON records(detail_level);
CREATE TABLE IF NOT EXISTS artifact_sources (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    relative_path TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, relative_path)
);
CREATE TABLE IF NOT EXISTS supersessions (
    relative_path TEXT NOT NULL,
    superseded_artifact_id TEXT NOT NULL,
    superseding_artifact_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    PRIMARY KEY (relative_path, superseded_artifact_id, superseding_artifact_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS imports (
    import_id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    source_directory TEXT NOT NULL,
    scanned_file_count INTEGER NOT NULL,
    imported_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    ignored_count INTEGER NOT NULL DEFAULT 0,
    invalid_count INTEGER NOT NULL DEFAULT 0
);)SQL";
constexpr char kSCHEMA_V2[] = R"SQL(CREATE TABLE IF NOT EXISTS ingested_partitions (
    ingest_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    revision_id TEXT NOT NULL UNIQUE REFERENCES artifacts(artifact_id),
    owner_date TEXT NOT NULL,
    completeness TEXT NOT NULL CHECK (completeness IN ('complete', 'partial')),
    covered_owner_dates TEXT,
    byte_count INTEGER NOT NULL,
    accepted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ingested_partitions_partition ON ingested_partitions(owner_date);)SQL";
constexpr char kPartitionStatement[] =
    "INSERT INTO ingested_partitions "
    "(revision_id, owner_date, completeness, covered_owner_dates, byte_count, accepted_at) "
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6) "
    "ON CONFLICT(revision_id) DO UPDATE SET "
    "completeness = CASE WHEN excluded.completeness = 'complete' "
    "THEN 'complete' ELSE ingested_partitions.completeness END, "
    "covered_owner_dates = CASE WHEN excluded.completeness = 'partial' "
    "AND ingested_partitions.completeness = 'partial' "
    "THEN excluded.covered_owner_dates "
    "ELSE ingested_partitions.covered_owner_dates END";
Failure failure() noexcept {
  try { throw; }
  catch (const Outside&) { return Failure::outside_scope; }
  catch (const UnknownCommit&) { return Failure::commit_unknown; }
  catch (...) { return Failure::unavailable; }
}
} // namespace

struct NativeIngestV1Upgrade::Impl {
  std::mutex mutex;
  sqlite3* db;
  std::vector<std::uint8_t> bytes;
  SeedProof proof;
  NativeV1UpgradeProviders providers;
  std::shared_ptr<const void> owner = std::make_shared<const unsigned char>(0);
  bool used = false;
  bool retired = false;
  bool promoted = false;
  bool hook_aborted = false;
  V1UpgradePhase phase = V1UpgradePhase::migration;

  Impl(sqlite3* connection, std::vector<std::uint8_t> preimage, SeedProof seed,
       NativeV1UpgradeProviders callbacks)
      : db(connection), bytes(std::move(preimage)), proof(seed), providers(std::move(callbacks)) {}
  ~Impl() { if (db) sqlite3_close_v2(db); }

  void live() const { scope(db && !retired); }
  void verifyEmpty(bool inside = false) {
    live();
    scope(sqlite3_get_autocommit(db) == (inside ? 0 : 1));
    scope(number(db, "PRAGMA application_id") == 0x484D4441);
    const auto version = number(db, "PRAGMA user_version");
    scope(version == 1 || version == 2);
    scope(fingerprint(db, version == 2) == (version == 1 ? proof.v1 : proof.v2_empty));
    Statement sequence(db, "SELECT name,seq FROM sqlite_sequence ORDER BY name");
    scope(sequence.row() && sequence.textAt(0) == "imports" && sequence.integerAt(1) == 1);
    scope(!sequence.row());
  }
  V1UpgradeStatus state() {
    live();
    return {static_cast<int>(number(db, "PRAGMA user_version")), promoted,
            text(db, "SELECT value FROM store_meta WHERE key='store_id'"),
            text(db, "SELECT value FROM store_meta WHERE key='content_revision'")};
  }
  bool valid(const V1UpgradeSnapshot& token) const {
    return db && !retired && !used && token && token->owner_ == owner && token->state_ == proof.v2_empty;
  }
  static int commitHook(void* opaque) noexcept {
    auto& self = *static_cast<Impl*>(opaque);
    try {
      self.hook_aborted = self.providers.abort_commit && self.providers.abort_commit(self.phase);
    } catch (...) { self.hook_aborted = true; }
    return self.hook_aborted ? 1 : 0;
  }
  void rollback() {
    if (!sqlite3_get_autocommit(db) && sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr) != SQLITE_OK) {
      retired = true;
      throw UnknownCommit{};
    }
  }
  void commit(V1UpgradePhase next) {
    phase = next;
    hook_aborted = false;
    sqlite3_commit_hook(db, commitHook, this);
    const int result = sqlite3_exec(db, "COMMIT", nullptr, nullptr, nullptr);
    sqlite3_commit_hook(db, nullptr, nullptr);
    if (result == SQLITE_OK) return;
    // Only our own abort proves automatic rollback after autocommit resumes. Other outcomes
    // are conservatively unknown; no accepted receipt or blind retry capability is returned.
    if (sqlite3_get_autocommit(db)) {
      if (hook_aborted) throw Unavailable{};
      retired = true;
      throw UnknownCommit{};
    }
    rollback();
    throw Unavailable{};
  }
  void verifyPromoted(const std::string& accepted) {
    scope(fingerprint(db, true, true) == proof.v2_empty);
    Statement row(db, "SELECT ingest_sequence,revision_id,owner_date,completeness,covered_owner_dates,byte_count,accepted_at FROM ingested_partitions");
    scope(row.row() && row.integerAt(0) == 1 && row.textAt(1) == kArtifact && row.textAt(2) == kDate);
    scope(row.textAt(3) == "complete" && sqlite3_column_type(row.p, 4) == SQLITE_NULL);
    scope(row.integerAt(5) == 186 && row.textAt(6) == accepted && !row.row());
    Statement sequence(db, "SELECT name,seq FROM sqlite_sequence ORDER BY name");
    scope(sequence.row() && sequence.textAt(0) == "imports" && sequence.integerAt(1) == 1);
    scope(sequence.row() && sequence.textAt(0) == "ingested_partitions" && sequence.integerAt(1) == 1);
    scope(!sequence.row());
  }
};

NativeV1UpgradeSnapshot::NativeV1UpgradeSnapshot(std::shared_ptr<const void> owner, std::string state)
    : owner_(std::move(owner)), state_(std::move(state)) {}
NativeIngestV1Upgrade::NativeIngestV1Upgrade(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}
NativeIngestV1Upgrade::~NativeIngestV1Upgrade() = default;

std::variant<std::unique_ptr<NativeIngestV1Upgrade>, Failure>
NativeIngestV1Upgrade::adopt(sqlite3* connection, std::vector<std::uint8_t> bytes,
                           V1UpgradeSeed seed, NativeV1UpgradeProviders callbacks) noexcept {
  // Guard the transferred connection even when allocating Impl or selecting the seed fails.
  std::unique_ptr<sqlite3, decltype(&sqlite3_close_v2)> transferred(connection, sqlite3_close_v2);
  try {
    scope(connection && sqlite3_get_autocommit(connection) && !sqlite3_next_stmt(connection, nullptr));
    scope(sqlite3_db_readonly(connection, "main") == 0);
    scope(number(connection, "SELECT count(*) FROM pragma_database_list WHERE name NOT IN ('main','temp')") == 0);
    scope(number(connection, "SELECT count(*) FROM sqlite_temp_master") == 0);
    scope(text(connection, "PRAGMA journal_mode") == "delete");
    scope(number(connection, "PRAGMA synchronous") == 2);
    check(sqlite3_busy_timeout(connection, 5000) == SQLITE_OK);
    check(sqlite3_extended_result_codes(connection, 1) == SQLITE_OK);
    exec(connection, "PRAGMA foreign_keys=ON");
    scope(number(connection, "PRAGMA foreign_keys") == 1);
    scope(bytes.size() == 186 && hash(bytes) == kArtifact);
    const auto proof = seedProof(seed);
    auto impl = std::make_unique<Impl>(connection, std::move(bytes), proof, std::move(callbacks));
    transferred.release();
    impl->verifyEmpty();
    return std::unique_ptr<NativeIngestV1Upgrade>(new NativeIngestV1Upgrade(std::move(impl)));
  } catch (...) { return failure(); }
}

std::variant<V1UpgradeStatus, Failure> NativeIngestV1Upgrade::status() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    return impl_->state();
  } catch (...) { return failure(); }
}
std::variant<V1UpgradeStatus, Failure> NativeIngestV1Upgrade::migrateExisting() noexcept {
  std::unique_lock<std::mutex> lock;
  try {
    lock = std::unique_lock<std::mutex>(impl_->mutex);
    impl_->verifyEmpty();
    if (number(impl_->db, "PRAGMA user_version") == 2) return impl_->state();
    exec(impl_->db, "BEGIN");
    impl_->verifyEmpty(true);
    exec(impl_->db, kSCHEMA_V1);
    exec(impl_->db, kSCHEMA_V2);
    // Both exact old store_meta values already exist: no new UUID or content revision.
    exec(impl_->db, "PRAGMA application_id=0x484D4441; PRAGMA user_version=2;");
    impl_->verifyEmpty(true);
    auto result = impl_->state();
    impl_->commit(V1UpgradePhase::migration);
    return result;
  } catch (...) {
    const auto reason = failure();
    try { if (lock.owns_lock() && impl_->db) impl_->rollback(); } catch (...) { return Failure::commit_unknown; }
    return reason;
  }
}
std::variant<V1UpgradeSnapshot, Failure> NativeIngestV1Upgrade::snapshot() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    impl_->verifyEmpty();
    scope(!impl_->used && number(impl_->db, "PRAGMA user_version") == 2);
    return V1UpgradeSnapshot(new NativeV1UpgradeSnapshot(impl_->owner, impl_->proof.v2_empty));
  } catch (...) { return failure(); }
}
std::variant<std::vector<std::uint8_t>, Failure>
NativeIngestV1Upgrade::readUpload(const V1UpgradeSnapshot& token) noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    scope(impl_->valid(token));
    impl_->verifyEmpty();
    return impl_->bytes;
  } catch (...) { return failure(); }
}
std::variant<V1UpgradePartition, Failure>
NativeIngestV1Upgrade::promote(const V1UpgradeSnapshot& token, const std::string& date,
                             const std::string& count, const std::string& digest) noexcept {
  std::unique_lock<std::mutex> lock;
  try {
    lock = std::unique_lock<std::mutex>(impl_->mutex);
    scope(impl_->valid(token) && date == kDate && count == "186" && digest == kArtifact);
    impl_->verifyEmpty();
    scope(number(impl_->db, "PRAGMA user_version") == 2);
    V1UpgradePartition result{date, digest, count};
    impl_->used = true;
    exec(impl_->db, "BEGIN");
    impl_->verifyEmpty(true);
    check(static_cast<bool>(impl_->providers.partition_accepted_at));
    const auto accepted = impl_->providers.partition_accepted_at();
    scope(!accepted.empty() && accepted.size() <= 128 && accepted.find('\0') == std::string::npos);
    {
      Statement insert(impl_->db, kPartitionStatement);
      insert.bindText(1, kArtifact);
      insert.bindText(2, kDate);
      insert.bindText(3, "complete");
      check(sqlite3_bind_null(insert.p, 4) == SQLITE_OK);
      check(sqlite3_bind_int64(insert.p, 5, 186) == SQLITE_OK);
      insert.bindText(6, accepted);
      check(sqlite3_step(insert.p) == SQLITE_DONE);
    }
    impl_->verifyPromoted(accepted);
    impl_->commit(V1UpgradePhase::promotion);
    impl_->promoted = true;
    return result;
  } catch (...) {
    const auto reason = failure();
    try { if (lock.owns_lock() && impl_->db) impl_->rollback(); } catch (...) { return Failure::commit_unknown; }
    return reason;
  }
}
void NativeIngestV1Upgrade::close() noexcept {
  std::lock_guard lock(impl_->mutex);
  impl_->retired = true;
  impl_->used = true;
  impl_->bytes.clear(); // Ordinary lifetime cleanup, not a secure-erasure guarantee.
  if (impl_->db) {
    sqlite3_close_v2(impl_->db);
    impl_->db = nullptr;
  }
}
} // namespace healthmd_conformance
