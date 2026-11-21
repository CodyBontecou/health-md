// Source-adapted fixed fresh insertion from Health.md data_sqlite.rs/ingest.rs.
// Synthetic macOS conformance only. Native caller owns absent-file admission; no path/V8 API.
#include "agent-data-ingest-fresh-store.h"
#include <CommonCrypto/CommonDigest.h>
#include <algorithm>
#include <array>
#include <limits>
#include <mutex>
#include <string_view>
#include <type_traits>
#include <utility>
namespace healthmd_conformance {
namespace {
using Failure = IngestFreshFailure;
struct Scope {};
struct Unavailable {};
struct CommitUnknown {};
void scope(bool value) {
  if (!value)
    throw Scope{};
}
void check(bool value) {
  if (!value)
    throw Unavailable{};
}
struct Statement {
  sqlite3_stmt *p = nullptr;
  Statement(sqlite3 *db, const char *sql) {
    if (sqlite3_prepare_v2(db, sql, -1, &p, nullptr) != SQLITE_OK) {
      sqlite3_finalize(p);
      throw Unavailable{};
    }
  }
  ~Statement() {
    sqlite3_finalize(p);
  }
  Statement(const Statement &) = delete;
  void text(int at, std::string_view value) {
    check(value.size() <= static_cast<std::size_t>(std::numeric_limits<int>::max()));
    check(sqlite3_bind_text(p, at, value.data(), static_cast<int>(value.size()),
                            SQLITE_TRANSIENT) == SQLITE_OK);
  }
  void nullable(int at, const std::optional<std::string> &value) {
    if (value)
      text(at, *value);
    else
      check(sqlite3_bind_null(p, at) == SQLITE_OK);
  }
  void number(int at, sqlite3_int64 value) {
    check(sqlite3_bind_int64(p, at, value) == SQLITE_OK);
  }
  void blob(int at, const std::vector<std::uint8_t> &bytes) {
    check(bytes.size() <= static_cast<std::size_t>(std::numeric_limits<int>::max()));
    check(sqlite3_bind_blob(p, at, bytes.data(), static_cast<int>(bytes.size()),
                            SQLITE_TRANSIENT) == SQLITE_OK);
  }
  bool row() {
    int result = sqlite3_step(p);
    check(result == SQLITE_ROW || result == SQLITE_DONE);
    return result == SQLITE_ROW;
  }
  std::string textAt(int at) {
    check(sqlite3_column_type(p, at) == SQLITE_TEXT);
    int n = sqlite3_column_bytes(p, at);
    const auto *v = sqlite3_column_text(p, at);
    check(n >= 0 && (n == 0 || v));
    return std::string(v ? reinterpret_cast<const char *>(v) : "", static_cast<std::size_t>(n));
  }
  sqlite3_int64 numberAt(int at) {
    check(sqlite3_column_type(p, at) == SQLITE_INTEGER);
    return sqlite3_column_int64(p, at);
  }
};
void exec(sqlite3 *db, const char *sql) {
  check(sqlite3_exec(db, sql, nullptr, nullptr, nullptr) == SQLITE_OK);
}
sqlite3_int64 number(sqlite3 *db, const char *sql) {
  Statement q(db, sql);
  check(q.row());
  auto result = q.numberAt(0);
  check(!q.row());
  return result;
}
std::string text(sqlite3 *db, const char *sql) {
  Statement q(db, sql);
  check(q.row());
  auto result = q.textAt(0);
  check(!q.row());
  return result;
}
std::uint64_t unsignedDecimal(const std::string &value) {
  scope(!value.empty() && (value == "0" || value.front() != '0'));
  std::uint64_t n = 0;
  for (char c : value) {
    scope(c >= '0' && c <= '9');
    unsigned d = static_cast<unsigned>(c - '0');
    scope(n <= (std::numeric_limits<std::uint64_t>::max() - d) / 10);
    n = n * 10 + d;
  }
  return n;
}
sqlite3_int64 saturated(const std::string &value) {
  auto n = unsignedDecimal(value);
  return n > static_cast<std::uint64_t>(std::numeric_limits<sqlite3_int64>::max())
             ? std::numeric_limits<sqlite3_int64>::max()
             : static_cast<sqlite3_int64>(n);
}
std::string digest(std::string_view value) {
  CC_SHA256_CTX context{};
  check(CC_SHA256_Init(&context) == 1);
  for (std::size_t at = 0; at < value.size();) {
    auto n = std::min<std::size_t>(65536, value.size() - at);
    check(CC_SHA256_Update(&context, value.data() + at, static_cast<CC_LONG>(n)) == 1);
    at += n;
  }
  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> bytes{};
  check(CC_SHA256_Final(bytes.data(), &context) == 1);
  constexpr char hex[] = "0123456789abcdef";
  std::string result;
  result.reserve(64);
  for (auto c : bytes) {
    result += hex[c >> 4];
    result += hex[c & 15];
  }
  return result;
}
std::string_view view(const std::vector<std::uint8_t> &bytes) {
  return {reinterpret_cast<const char *>(bytes.data()), bytes.size()};
}
bool lowerHex(std::string_view value) {
  return std::all_of(value.begin(), value.end(),
                     [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}
bool canonicalDate(std::string_view value) {
  if (value.size() != 10)
    return false;
  for (std::size_t i = 0; i < 10; ++i) {
    if (i == 4 || i == 7) {
      if (value[i] != '-')
        return false;
    } else if (value[i] < '0' || value[i] > '9')
      return false;
  }
  const int year =
      (value[0] - '0') * 1000 + (value[1] - '0') * 100 + (value[2] - '0') * 10 + value[3] - '0';
  const int month = (value[5] - '0') * 10 + value[6] - '0',
            day = (value[8] - '0') * 10 + value[9] - '0';
  if (month < 1 || month > 12)
    return false;
  constexpr int days[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  const bool leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
  return day >= 1 && day <= days[month - 1] + (month == 2 && leap ? 1 : 0);
}
std::string providerValue(const std::function<std::string()> &callback) {
  check(static_cast<bool>(callback));
  auto value = callback();
  check(!value.empty() && value.find('\0') == std::string::npos);
  return value;
}
constexpr char kRevisionPrefix[] = "healthmd.agent-data.sqlite.revision.v1\n";
// Declared Serde locator tag precedes pointer. First profile has one fixed ASCII pointer/metric.
std::string recordTranscript(const std::string &artifact) {
  return "healthmd.agent-data.record.v1\n" + artifact +
         "{\"type\":\"json_pointer\",\"pointer\":\"/activity/steps\"}[\"healthmd.health_data#/"
         "activity/steps\"]";
}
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
constexpr char kARTIFACT[] =
    R"SQL(INSERT INTO artifacts (artifact_id, byte_count, media_type, physical_format, capture_status, record_count, payload, first_imported_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8))SQL";
constexpr char kSCHEMA_ROW[] =
    R"SQL(INSERT INTO artifact_schemas (artifact_id, position, schema, schema_version) VALUES (?1, ?2, ?3, ?4))SQL";
constexpr char kDETAIL[] =
    R"SQL(INSERT INTO artifact_detail_levels (artifact_id, detail_level) VALUES (?1, ?2))SQL";
constexpr char kRECORD[] =
    R"SQL(INSERT INTO records (record_id, artifact_id, locator_type, locator_value, metric_ids, source_id, source_schema, source_schema_version, detail_level, owner_date, start_time, end_time, capture_status) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13))SQL";
constexpr char kPARTITION[] =
    R"SQL(INSERT INTO ingested_partitions (revision_id, owner_date, completeness, covered_owner_dates, byte_count, accepted_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(revision_id) DO UPDATE SET completeness = CASE WHEN excluded.completeness = 'complete' THEN 'complete' ELSE ingested_partitions.completeness END, covered_owner_dates = CASE WHEN excluded.completeness = 'partial' AND ingested_partitions.completeness = 'partial' THEN excluded.covered_owner_dates ELSE ingested_partitions.covered_owner_dates END)SQL";
constexpr char kAUTHORITY[] =
    R"SQL(SELECT revision_id, completeness, covered_owner_dates FROM ingested_partitions WHERE owner_date = ?1 ORDER BY CASE completeness WHEN 'complete' THEN 0 ELSE 1 END, ingest_sequence DESC LIMIT 1)SQL";
} // namespace
struct NativeIngestFreshStore::Impl {
  std::mutex mutex;
  sqlite3 *db = nullptr;
  std::vector<std::uint8_t> upload;
  NativeFreshProviders providers;
  FreshPayloadScope payload_scope;
  std::shared_ptr<const void> owner = std::make_shared<const unsigned char>(0);
  FreshUpload token;
  std::string count, checksum, store_id, initial_revision, revision;
  bool closed = false, promoted = false, unknown = false, hook_aborted = false;
  FreshWritePhase phase = FreshWritePhase::initialization;
  Impl(sqlite3 *connection, std::vector<std::uint8_t> bytes, NativeFreshProviders p,
       FreshPayloadScope scope)
      : db(connection), upload(std::move(bytes)), providers(std::move(p)), payload_scope(scope) {
  }
  ~Impl() {
    if (db) {
      sqlite3_commit_hook(db, nullptr, nullptr);
      sqlite3_close_v2(db);
    }
  }
  static int commitHook(void *pointer) noexcept {
    auto *self = static_cast<Impl *>(pointer);
    try {
      if (self->providers.abort_commit && self->providers.abort_commit(self->phase)) {
        self->hook_aborted = true;
        return 1;
      }
    } catch (...) {
      self->hook_aborted = true;
      return 1;
    }
    return 0;
  }
  bool owns(const FreshUpload &value) const {
    return !closed && !unknown && !promoted && value && value.get() == token.get() &&
           value->owner_.get() == owner.get();
  }
  void base(bool in_transaction = false) {
    scope(db && !closed && !unknown && sqlite3_get_autocommit(db) == (in_transaction ? 0 : 1));
    scope(sqlite3_db_readonly(db, "main") == 0);
    scope(number(db, "PRAGMA application_id") == 0x484d4441 &&
          number(db, "PRAGMA user_version") == 2);
    scope(
        number(db, "SELECT count(*) FROM pragma_database_list WHERE name NOT IN ('main','temp')") ==
        0);
    scope(number(db, "SELECT count(*) FROM sqlite_temp_master") == 0);
    scope(number(db, "SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view')") == 0);
    scope(text(db, "SELECT value FROM store_meta WHERE key = 'store_id'") == store_id);
  }
  void empty(bool in_transaction = false) {
    base(in_transaction);
    scope(!promoted);
    scope(text(db, "SELECT value FROM store_meta WHERE key = 'content_revision'") ==
          initial_revision);
    scope(number(db, "SELECT count(*) FROM store_meta") == 2);
    scope(number(db, "SELECT count(*) FROM artifacts") == 0 &&
          number(db, "SELECT count(*) FROM artifact_schemas") == 0 &&
          number(db, "SELECT count(*) FROM artifact_detail_levels") == 0 &&
          number(db, "SELECT count(*) FROM records") == 0 &&
          number(db, "SELECT count(*) FROM ingested_partitions") == 0 &&
          number(db, "SELECT count(*) FROM imports") == 0 &&
          number(db, "SELECT count(*) FROM artifact_sources") == 0 &&
          number(db, "SELECT count(*) FROM supersessions") == 0 &&
          number(db, "SELECT count(*) FROM sqlite_sequence") == 0);
  }
  void finishCommit(bool &active) {
    hook_aborted = false;
    const int result = sqlite3_exec(db, "COMMIT", nullptr, nullptr, nullptr);
    if (result == SQLITE_OK) {
      check(sqlite3_get_autocommit(db) != 0);
      active = false;
      return;
    }
    if (sqlite3_get_autocommit(db) != 0) {
      active = false;
      if (hook_aborted && (result & 0xff) == SQLITE_CONSTRAINT)
        throw Unavailable{};
      unknown = true;
      throw CommitUnknown{};
    }
    throw Unavailable{};
  }
  bool rollback(bool &active) noexcept {
    if (!active)
      return true;
    if (sqlite3_get_autocommit(db) != 0) {
      active = false;
      return true;
    }
    if (sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr) != SQLITE_OK) {
      unknown = true;
      return false;
    }
    active = false;
    return true;
  }
};
NativeFreshUpload::NativeFreshUpload(std::shared_ptr<const void> owner, std::string date)
    : owner_(std::move(owner)), owner_date_(std::move(date)) {
}
NativeIngestFreshStore::NativeIngestFreshStore(std::unique_ptr<Impl> value)
    : impl_(std::move(value)) {
}
NativeIngestFreshStore::~NativeIngestFreshStore() = default;
std::variant<std::unique_ptr<NativeIngestFreshStore>, Failure>
NativeIngestFreshStore::initialize(sqlite3 *connection, std::vector<std::uint8_t> bytes,
                                   NativeFreshProviders providers,
                                   FreshPayloadScope payload_scope) noexcept {
  struct Close {
    void operator()(sqlite3 *db) const noexcept {
      if (db)
        sqlite3_close_v2(db);
    }
  };
  std::unique_ptr<sqlite3, Close> incoming(connection);
  std::unique_ptr<NativeIngestFreshStore> result;
  bool transaction = false;
  try {
    bool admitted_payload =
        payload_scope == FreshPayloadScope::apple_v8_single_steps && bytes.size() == 186;
#if defined(HEALTHMD_SYNTHETIC_INGEST_FINALIZED_PARTIAL) && HEALTHMD_SYNTHETIC_INGEST_FINALIZED_PARTIAL == 1
    if (payload_scope == FreshPayloadScope::apple_v8_finalized_partial_steps) {
      admitted_payload = bytes.size() == 184 &&
          digest(view(bytes)) == "755f2eaea025776e4239a28c802de28f2db13b2c9d27a2494b9ad562eba4cfe3";
    }
#endif
#if defined(HEALTHMD_SYNTHETIC_INGEST_FALLBACK) && HEALTHMD_SYNTHETIC_INGEST_FALLBACK == 1
    // Exact actual-Rust-owned 21-byte fixture only. This is not a generic malformed JSON route.
    if (payload_scope == FreshPayloadScope::apple_v8_malformed_json) {
      admitted_payload = view(bytes) == "{\"synthetic_marker\":\n";
    }
#endif
#if defined(HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION) && \
    HEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION == 1
    // Same length as the original manifest, but exact altered raw bytes. Native facts expose
    // their actual digest; the portable manifest verifier owns public checksum classification.
    if (payload_scope == FreshPayloadScope::apple_v8_checksum_mismatch_fixture) {
      admitted_payload = view(bytes) == "{\"synthetic_marker\": ";
    }
#endif
    scope(connection && admitted_payload && sqlite3_get_autocommit(connection) != 0 &&
          sqlite3_next_stmt(connection, nullptr) == nullptr);
    scope(sqlite3_db_readonly(connection, "main") == 0 &&
          number(connection, "PRAGMA application_id") == 0 &&
          number(connection, "PRAGMA user_version") == 0);
    scope(number(connection, "SELECT count(*) FROM sqlite_master") == 0 &&
          number(connection, "SELECT count(*) FROM sqlite_temp_master") == 0 &&
          number(connection,
                 "SELECT count(*) FROM pragma_database_list WHERE name NOT IN ('main','temp')") ==
              0);
    check(providers.store_id && providers.first_imported_at && providers.partition_accepted_at);
    auto state = std::make_unique<Impl>(connection, std::move(bytes), std::move(providers),
                                       payload_scope);
    incoming.release();
    result = std::unique_ptr<NativeIngestFreshStore>(new NativeIngestFreshStore(std::move(state)));
    auto &p = *result->impl_;
    p.count = std::to_string(p.upload.size());
    p.checksum = digest(view(p.upload));
    // Rusqlite enables extended codes and its bundled SQLite builds with default FK=1.
    // SDK SQLite may default FK=0: match the owning connection, not its system default.
    (void)sqlite3_extended_result_codes(connection, 1);
    check(sqlite3_busy_timeout(connection, 5000) == SQLITE_OK);
    exec(connection, "PRAGMA foreign_keys = ON");
    check(number(connection, "PRAGMA foreign_keys") == 1);
    // First private profile is a new quiescent DELETE/FULL database; no WAL conversion.
    scope(text(connection, "PRAGMA journal_mode") == "delete");
    scope(number(connection, "PRAGMA synchronous") == 2);
    sqlite3_commit_hook(connection, &Impl::commitHook, &p);
    exec(connection, "BEGIN");
    transaction = true;
    exec(connection, kSCHEMA_V1);
    exec(connection, kSCHEMA_V2);
    p.store_id = providerValue(p.providers.store_id);
    check(p.store_id.size() == 32 && lowerHex(p.store_id) && p.store_id[12] == '4' &&
          std::string_view("89ab").find(p.store_id[16]) != std::string_view::npos);
    {
      Statement q(connection, "INSERT INTO store_meta (key, value) VALUES ('store_id', ?1)");
      q.text(1, p.store_id);
      check(!q.row());
    }
    p.initial_revision = digest(std::string(kRevisionPrefix) + p.store_id);
    p.revision = p.initial_revision;
    {
      Statement q(connection,
                  "INSERT INTO store_meta (key, value) VALUES ('content_revision', ?1)");
      q.text(1, p.initial_revision);
      check(!q.row());
    }
    exec(connection, "PRAGMA application_id = 0x484D4441; PRAGMA user_version = 2;");
    p.finishCommit(transaction);
    return std::move(result);
  } catch (const CommitUnknown &) {
    return Failure::commit_unknown;
  } catch (const Scope &) {
    if (result && !result->impl_->rollback(transaction))
      return Failure::commit_unknown;
    return Failure::outside_scope;
  } catch (...) {
    if (result && !result->impl_->rollback(transaction))
      return Failure::commit_unknown;
    return Failure::unavailable;
  }
}
std::variant<IngestFreshStatus, Failure> NativeIngestFreshStore::status() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    impl_->base();
    auto revision = text(impl_->db, "SELECT value FROM store_meta WHERE key = 'content_revision'");
    scope(revision == impl_->revision);
    return IngestFreshStatus{impl_->store_id, std::move(revision), impl_->promoted};
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<std::string, Failure> NativeIngestFreshStore::byteCount() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    scope(!impl_->closed && !impl_->unknown);
    return impl_->count;
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<std::string, Failure> NativeIngestFreshStore::sha256() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    scope(!impl_->closed && !impl_->unknown);
    return impl_->checksum;
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<FreshUpload, Failure>
NativeIngestFreshStore::prepare(const std::string &date, const std::string &count,
                                const std::string &checksum) noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    // Even a caller substituting the altered digest cannot acquire a promotable token.
    scope(impl_->payload_scope != FreshPayloadScope::apple_v8_checksum_mismatch_fixture);
    impl_->empty();
    scope(!impl_->token && count == impl_->count && checksum == impl_->checksum);
    scope(canonicalDate(date));
    if (impl_->payload_scope == FreshPayloadScope::apple_v8_finalized_partial_steps) {
      scope(date == "2026-03-15");
    }
    FreshUpload value(new NativeFreshUpload(impl_->owner, date));
    impl_->token = value;
    return value;
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<std::vector<std::uint8_t>, Failure>
NativeIngestFreshStore::readUpload(const FreshUpload &value) noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    scope(impl_->owns(value));
    return impl_->upload;
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<std::string, Failure>
NativeIngestFreshStore::hashIndex(const FreshUpload &value, FreshIndexTranscript kind,
                                  const std::vector<std::uint8_t> &bytes) noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    scope(impl_->owns(value));
    if (kind == FreshIndexTranscript::upload) {
      scope(value->hash_stage_ == 0 && bytes == impl_->upload);
      auto result = digest(view(bytes));
      value->hash_stage_ = 1;
      return std::move(result);
    }
    scope((impl_->payload_scope == FreshPayloadScope::apple_v8_single_steps ||
           impl_->payload_scope == FreshPayloadScope::apple_v8_finalized_partial_steps) &&
          kind == FreshIndexTranscript::record_identity && value->hash_stage_ == 1);
    auto expected = recordTranscript(impl_->checksum);
    scope(view(bytes) == expected);
    auto result = digest(view(bytes));
    std::string retained = result;
    value->record_digest_ = std::move(retained);
    value->hash_stage_ = 2;
    return std::move(result);
  } catch (const Scope &) {
    return Failure::outside_scope;
  } catch (...) {
    return Failure::unavailable;
  }
}
std::variant<IngestFreshPartition, Failure>
NativeIngestFreshStore::commit(const FreshUpload &value, const FreshDerivedIndex &index) noexcept {
  std::unique_lock<std::mutex> lock;
  bool transaction = false;
  try {
    lock = std::unique_lock<std::mutex>(impl_->mutex);
    scope(impl_->payload_scope != FreshPayloadScope::apple_v8_checksum_mismatch_fixture);
    scope(impl_->owns(value));
    const bool fallback = impl_->payload_scope == FreshPayloadScope::apple_v8_malformed_json;
    const bool partial = impl_->payload_scope == FreshPayloadScope::apple_v8_finalized_partial_steps;
    const auto completeness = partial ? "partial" : "complete";
    const auto covered_date = partial ? std::optional<std::string>(value->owner_date_) : std::nullopt;
    const auto covered_json = partial ? std::optional<std::string>("[\"" + value->owner_date_ + "\"]") : std::nullopt;
    scope(value->hash_stage_ == (fallback ? 1u : 2u));
    impl_->empty();
    const auto &a = index.artifact;
    scope(a.artifact_id == impl_->checksum && a.relative_path == "ingest/" + impl_->checksum &&
          a.byte_count_decimal == impl_->count && a.media_type == "application/json" &&
          a.physical_format == "json" && a.capture_status == completeness);
    scope(a.schemas.size() == 1 && a.schemas[0].schema == "healthmd.health_data" &&
          a.schemas[0].schema_version_decimal == std::optional<std::string>("8"));
    if (fallback) {
      scope(a.detail_levels.empty() && a.record_count_decimal == "0" && index.records.empty());
    } else {
      scope(a.detail_levels == std::vector<std::string>{"common"} && a.record_count_decimal == "1" &&
            index.records.size() == 1);
      const auto &r = index.records[0];
      scope(r.record_id == value->record_digest_ && r.artifact_id == a.artifact_id &&
            r.locator_type == "json_pointer" && r.locator_value == "/activity/steps" &&
            r.metric_ids == std::vector<std::string>{"healthmd.health_data#/activity/steps"} &&
            r.source_id == "healthmd.health_data" && r.source_schema == "healthmd.health_data" &&
            r.source_schema_version_decimal == std::optional<std::string>("8") &&
            r.detail_level == "common" &&
            r.owner_date == std::optional<std::string>(value->owner_date_) && !r.start_time &&
            !r.end_time && r.capture_status == completeness);
    }
    scope(digest(view(impl_->upload)) == impl_->checksum);
    // Allocate the successful result before durable mutation; conversion/move after COMMIT is
    // noexcept.
    static_assert(std::is_nothrow_move_constructible_v<IngestFreshPartition>);
    static_assert(std::is_nothrow_constructible_v<std::variant<IngestFreshPartition, Failure>,
                                                  IngestFreshPartition &&>);
    IngestFreshPartition result{value->owner_date_, impl_->checksum, impl_->count, !partial, partial, covered_date};
    exec(impl_->db, "BEGIN");
    transaction = true;
    impl_->empty(true);
    {
      Statement q(impl_->db, "SELECT EXISTS(SELECT 1 FROM artifacts WHERE artifact_id = ?1)");
      q.text(1, a.artifact_id);
      check(q.row() && q.numberAt(0) == 0 && !q.row());
    }
    const auto imported = providerValue(impl_->providers.first_imported_at);
    {
      Statement q(impl_->db, kARTIFACT);
      q.text(1, a.artifact_id);
      q.number(2, saturated(a.byte_count_decimal));
      q.text(3, a.media_type);
      q.text(4, a.physical_format);
      q.text(5, a.capture_status);
      q.number(6, static_cast<sqlite3_int64>(index.records.size()));
      q.blob(7, impl_->upload);
      q.text(8, imported);
      check(!q.row());
    }
    for (std::size_t position = 0; position < a.schemas.size(); ++position) {
      const auto &schema = a.schemas[position];
      Statement q(impl_->db, kSCHEMA_ROW);
      q.text(1, a.artifact_id);
      q.number(2, static_cast<sqlite3_int64>(position));
      q.text(3, schema.schema);
      if (schema.schema_version_decimal)
        q.number(4, saturated(*schema.schema_version_decimal));
      else
        q.nullable(4, std::nullopt);
      check(!q.row());
    }
    for (const auto &detail : a.detail_levels) {
      Statement q(impl_->db, kDETAIL);
      q.text(1, a.artifact_id);
      q.text(2, detail);
      check(!q.row());
    }
    for (const auto &record : index.records) {
      Statement q(impl_->db, kRECORD);
      q.text(1, record.record_id);
      q.text(2, record.artifact_id);
      q.text(3, record.locator_type);
      q.text(4, record.locator_value);
      // First private shape has exactly this known safe ASCII metric; preserve provided typed
      // value/order.
      const auto metrics = "[\"" + record.metric_ids[0] + "\"]";
      q.text(5, metrics);
      q.text(6, record.source_id);
      q.text(7, record.source_schema);
      if (record.source_schema_version_decimal)
        q.number(8, saturated(*record.source_schema_version_decimal));
      else
        q.nullable(8, std::nullopt);
      q.text(9, record.detail_level);
      q.nullable(10, record.owner_date);
      q.nullable(11, record.start_time);
      q.nullable(12, record.end_time);
      q.text(13, record.capture_status);
      check(!q.row());
    }
    const auto previous =
        text(impl_->db, "SELECT value FROM store_meta WHERE key = 'content_revision'");
    auto next = digest(std::string(kRevisionPrefix) + previous + "\n" + a.artifact_id);
    {
      Statement q(impl_->db, "UPDATE store_meta SET value = ?1 WHERE key = 'content_revision'");
      q.text(1, next);
      check(!q.row());
    }
    {
      Statement q(impl_->db, kAUTHORITY);
      q.text(1, value->owner_date_);
      check(!q.row());
    }
    {
      Statement q(impl_->db, kPARTITION);
      q.text(1, a.artifact_id);
      q.text(2, value->owner_date_);
      q.text(3, completeness);
      q.nullable(4, covered_json);
      q.number(5, saturated(a.byte_count_decimal));
      q.text(6, providerValue(impl_->providers.partition_accepted_at));
      check(!q.row());
    }
    {
      Statement q(impl_->db, kAUTHORITY);
      q.text(1, value->owner_date_);
      check(q.row() && q.textAt(0) == a.artifact_id && q.textAt(1) == completeness);
      if (covered_json) {
        check(q.textAt(2) == *covered_json);
      } else {
        check(sqlite3_column_type(q.p, 2) == SQLITE_NULL);
      }
      check(!q.row());
    }
    impl_->phase = FreshWritePhase::promotion;
    impl_->finishCommit(transaction);
    impl_->promoted = true;
    impl_->revision = std::move(next);
    return std::move(result);
  } catch (const CommitUnknown &) {
    return Failure::commit_unknown;
  } catch (const Scope &) {
    if (!impl_->rollback(transaction))
      return Failure::commit_unknown;
    return Failure::outside_scope;
  } catch (...) {
    if (!impl_->rollback(transaction))
      return Failure::commit_unknown;
    return Failure::unavailable;
  }
}
void NativeIngestFreshStore::close() noexcept {
  try {
    std::lock_guard lock(impl_->mutex);
    if (!impl_->closed) {
      impl_->closed = true;
      impl_->token.reset();
      impl_->upload.clear();
      if (impl_->db) {
        sqlite3_commit_hook(impl_->db, nullptr, nullptr);
        sqlite3_close_v2(impl_->db);
        impl_->db = nullptr;
      }
      impl_->providers = {};
    }
  } catch (...) {
  }
}
} // namespace healthmd_conformance
