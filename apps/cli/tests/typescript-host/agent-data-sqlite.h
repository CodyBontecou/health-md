#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Synthetic fixed SQLite catalog host only."
#endif
#if !defined(__APPLE__)
#error "First fixed-descriptor SQLite conformance is macOS-only."
#endif
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <variant>
#include <vector>
namespace healthmd_conformance {
struct AgentDataCatalogRow {
  std::string metric_ids_json, source_id, detail_level;
  std::optional<std::string> owner_date, start_time, end_time;
};
struct AgentDataCatalogSnapshot {
  std::string index_revision;
  std::vector<AgentDataCatalogRow> records;
};
class AgentDataSqliteCatalog;
// Only the native store can mint a descriptor. Its owner identity stays alive
// with the capability, preventing address reuse from admitting another store.
class AgentDataArtifactCapability final {
  friend class AgentDataSqliteCatalog;
  AgentDataArtifactCapability(std::shared_ptr<const void> owner, std::uint64_t generation,
                             std::string artifact_id, std::uint64_t byte_count)
      : owner_(std::move(owner)), generation_(generation), artifact_id_(std::move(artifact_id)), byte_count_(byte_count) {}
  std::shared_ptr<const void> owner_;
  std::uint64_t generation_;
  std::string artifact_id_;
  std::uint64_t byte_count_;
};
struct AgentDataIndexedRecord : AgentDataCatalogRow {
  std::string record_id, artifact_id, locator_type, locator_value, source_schema, capture_status;
  std::optional<std::string> source_schema_version;
};
struct AgentDataArtifactDescriptor {
  std::string artifact_id;
  std::uint64_t byte_count;
  std::shared_ptr<const AgentDataArtifactCapability> capability;
  struct SchemaRow { std::string schema; std::optional<std::string> schema_version_raw; };
  std::string byte_count_raw, media_type, physical_format_raw, capture_status, record_count_raw;
  std::vector<SchemaRow> schemas_raw;
  std::vector<std::string> detail_levels_raw;
};
struct AgentDataRecordsSnapshot {
  std::string index_revision;
  std::vector<AgentDataIndexedRecord> records;
  std::vector<AgentDataArtifactDescriptor> artifacts;
};
enum class AgentDataPayloadError { index_invalid, store_corrupt };
enum class AgentDataStoreError { database_unavailable, database_missing, store_metadata_invalid, grant_unavailable, grant_invalid_json,
  grant_too_large, database_not_healthmd, database_newer, index_invalid };
struct AgentDataStoreStats {
  std::uint64_t grant_reads=0, database_opens=0, snapshot_calls=0, metadata_loads=0;
  std::uint64_t payload_read_attempts=0, verified_payload_reads=0, verified_payload_bytes=0;
};
// Native-only fixed paths selected by the synthetic build. No caller SQL/paths in JS.
// Initial profile: closed, quiescent rollback-journal DB. WAL/sidecars/concurrent
// writers/general path admission remain UNQUALIFIED; do not activate real stores.
class AgentDataSqliteCatalog final {
 public:
  AgentDataSqliteCatalog(std::string database_path, std::string grant_path);
  ~AgentDataSqliteCatalog();
  AgentDataSqliteCatalog(const AgentDataSqliteCatalog&)=delete;
  AgentDataSqliteCatalog& operator=(const AgentDataSqliteCatalog&)=delete;
  std::variant<std::string,AgentDataStoreError> loadGrant() noexcept;
  std::variant<AgentDataCatalogSnapshot,AgentDataStoreError> loadSnapshot() noexcept;
  std::variant<AgentDataRecordsSnapshot,AgentDataStoreError> loadRecordsSnapshot() noexcept;
  std::variant<std::vector<std::uint8_t>,AgentDataPayloadError> readVerifiedArtifact(
      const std::shared_ptr<const AgentDataArtifactCapability>& capability) noexcept;
  AgentDataStoreStats stats() const noexcept;
 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
}
