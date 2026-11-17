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
enum class AgentDataStoreError { database_unavailable, database_missing, store_metadata_invalid, grant_unavailable, grant_invalid_json,
  grant_too_large, database_not_healthmd, database_newer, index_invalid };
struct AgentDataStoreStats {
  std::uint64_t grant_reads=0, database_opens=0, snapshot_calls=0, metadata_loads=0;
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
  AgentDataStoreStats stats() const noexcept;
 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};
}
