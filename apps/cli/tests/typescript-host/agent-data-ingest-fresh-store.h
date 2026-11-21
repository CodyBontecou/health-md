#pragma once
#if !defined(HEALTHMD_SYNTHETIC_INGEST_FRESH) || HEALTHMD_SYNTHETIC_INGEST_FRESH != 1
#error "Private fresh-store conformance only; never product activation."
#endif
#if !defined(__APPLE__)
#error "First fresh-store slice is macOS-only."
#endif
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <sqlite3.h>
#include <string>
#include <variant>
#include <vector>
namespace healthmd_conformance {
enum class IngestFreshFailure { outside_scope, unavailable, commit_unknown };
// Explicit native-only shape selection. No payload sniffing or general fallback admission.
enum class FreshPayloadScope {
  apple_v8_single_steps,
  apple_v8_finalized_partial_steps,
  apple_v8_malformed_json,
  // Compile-only initialized-empty rejection witness; prepare/commit are always denied.
  apple_v8_checksum_mismatch_fixture
};
enum class FreshWritePhase { initialization, promotion };
enum class FreshIndexTranscript { upload, record_identity };
/** Native-only provider functions. Caller supplies source-compatible native outputs; these are
 * never V8 callbacks/arguments, expected row DTOs, runtime flags, or persisted credentials. */
struct NativeFreshProviders {
  std::function<std::string()> store_id;
  std::function<std::string()> first_imported_at;
  std::function<std::string()> partition_accepted_at;
  // true rejects the SQLite commit via sqlite3_commit_hook after writes; exceptions also abort.
  std::function<bool(FreshWritePhase)> abort_commit;
};
struct FreshSchemaRow {
  std::string schema;
  std::optional<std::string> schema_version_decimal;
};
struct FreshArtifactIndex {
  std::string artifact_id, relative_path, byte_count_decimal, media_type, physical_format,
      capture_status;
  std::vector<FreshSchemaRow> schemas;
  std::vector<std::string> detail_levels;
  std::string record_count_decimal;
};
struct FreshRecordIndex {
  std::string record_id, artifact_id, locator_type, locator_value;
  std::vector<std::string> metric_ids;
  std::string source_id, source_schema;
  std::optional<std::string> source_schema_version_decimal;
  std::string detail_level;
  std::optional<std::string> owner_date, start_time, end_time;
  std::string capture_status;
};
struct FreshDerivedIndex {
  FreshArtifactIndex artifact;
  std::vector<FreshRecordIndex> records;
};
struct IngestFreshStatus {
  std::string store_id, content_revision;
  bool promoted = false;
};
struct IngestFreshPartition {
  std::string owner_date, revision_id, byte_count_decimal;
  bool complete_revision_present = true, partial_revision_present = false;
  std::optional<std::string> covered_owner_date = std::nullopt;
};
class NativeIngestFreshStore;
class NativeFreshUpload final {
  friend class NativeIngestFreshStore;
  NativeFreshUpload(std::shared_ptr<const void>, std::string);
  std::shared_ptr<const void> owner_;
  std::string owner_date_;
  unsigned hash_stage_ = 0;
  std::string record_digest_;
};
using FreshUpload = std::shared_ptr<NativeFreshUpload>;
/** Caller transfers an EXCLUSIVE just-created owner-only SQLite connection with no schema,
 * statement, transaction, attached DB, custom commit hook or other reader/writer. Absent-file
 * root/path/permissions admission belongs to the native caller; no path API exists here.
 * initialize consumes/closes the connection on every failure and commits exact schema2 before
 * any manifest approval/prepare call. Raw upload is already privately admitted synthetic memory.
 */
class NativeIngestFreshStore final {
public:
  static std::variant<std::unique_ptr<NativeIngestFreshStore>, IngestFreshFailure>
  initialize(sqlite3 *owned_connection, std::vector<std::uint8_t> owned_upload,
             NativeFreshProviders,
             FreshPayloadScope payload_scope = FreshPayloadScope::apple_v8_single_steps) noexcept;
  ~NativeIngestFreshStore();
  std::variant<IngestFreshStatus, IngestFreshFailure> status() noexcept;
  std::variant<std::string, IngestFreshFailure> byteCount() noexcept;
  std::variant<std::string, IngestFreshFailure> sha256() noexcept;
  std::variant<FreshUpload, IngestFreshFailure> prepare(const std::string &owner_date,
                                                        const std::string &byte_count_decimal,
                                                        const std::string &sha256) noexcept;
  std::variant<std::vector<std::uint8_t>, IngestFreshFailure>
  readUpload(const FreshUpload &) noexcept;
  // Default: raw upload, then declared-tag record identity; token-bound/ordered.
  // Compile-only malformed scope: raw upload once; record identity is never admitted.
  // Checksum-mismatch fixture has no upload token and cannot enter either hash stage.
  std::variant<std::string, IngestFreshFailure>
  hashIndex(const FreshUpload &, FreshIndexTranscript,
            const std::vector<std::uint8_t> &owned_transcript) noexcept;
  std::variant<IngestFreshPartition, IngestFreshFailure> commit(const FreshUpload &,
                                                                const FreshDerivedIndex &) noexcept;
  void close() noexcept;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit NativeIngestFreshStore(std::unique_ptr<Impl>);
};
} // namespace healthmd_conformance
