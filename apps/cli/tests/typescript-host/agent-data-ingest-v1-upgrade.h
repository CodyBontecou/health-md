#pragma once
#if !defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE) || HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE != 1
#error "Separate private retained-v1 conformance only; never product activation."
#endif
#if !defined(__APPLE__)
#error "First retained-v1 native proof is macOS-only."
#endif
#include <sqlite3.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <variant>
#include <vector>

namespace healthmd_conformance {
enum class V1UpgradeFailure { outside_scope, unavailable, commit_unknown };
enum class V1UpgradeSeed { first, second };
enum class V1UpgradePhase { migration, promotion };
struct NativeV1UpgradeProviders {
  // Native test adapter / native ordinary provider only. Never a JS value/callback.
  std::function<std::string()> partition_accepted_at;
  // Compile-only deterministic SQLite commit abort. No SQL is executed in this hook.
  std::function<bool(V1UpgradePhase)> abort_commit;
};
struct V1UpgradeStatus {
  int schema_version;
  bool promoted;
  std::string store_id, content_revision;
};
struct V1UpgradePartition {
  std::string owner_date, revision_id, byte_count_decimal;
  bool complete_revision_present = true, partial_revision_present = false;
};
class NativeIngestV1Upgrade;
class NativeV1UpgradeSnapshot final {
  friend class NativeIngestV1Upgrade;
  NativeV1UpgradeSnapshot(std::shared_ptr<const void>, std::string);
  std::shared_ptr<const void> owner_;
  std::string state_;
};
using V1UpgradeSnapshot = std::shared_ptr<const NativeV1UpgradeSnapshot>;

/** Exclusive native connection transfer on EVERY outcome; caller must not use sqlite3* again.
 * Caller retains held root/file guards until close and admits only a fixed exclusive owned clone.
 * No generic connection-FD/VFS, hostile path race, concurrent-writer or power-loss claim.
 *
 * stored_artifact_preimage is the OLD STORED 186B artifact, not an incoming upload. adopt does
 * not inspect an incoming manifest/upload. Future binding MUST migrate/commit first, then
 * independently read and native-verify incoming bytes before calling promote with verified facts.
 * readUpload exists only as a stored-preimage capability witness for this native experiment;
 * it MUST NOT be substituted for hashing an ordinary incoming upload.
 */
class NativeIngestV1Upgrade final {
public:
  static std::variant<std::unique_ptr<NativeIngestV1Upgrade>, V1UpgradeFailure>
  adopt(sqlite3* owned_connection, std::vector<std::uint8_t> stored_artifact_preimage,
        V1UpgradeSeed, NativeV1UpgradeProviders) noexcept;
  ~NativeIngestV1Upgrade();
  std::variant<V1UpgradeStatus, V1UpgradeFailure> status() noexcept;
  // First transaction commits independently, before any incoming manifest approval.
  // Exact already-migrated/zero-partition state is recognized without a second migration commit.
  std::variant<V1UpgradeStatus, V1UpgradeFailure> migrateExisting() noexcept;
  std::variant<V1UpgradeSnapshot, V1UpgradeFailure> snapshot() noexcept;
  std::variant<std::vector<std::uint8_t>, V1UpgradeFailure> readUpload(const V1UpgradeSnapshot&) noexcept;
  // Native caller supplies POST-migration verified incoming facts. No raw manifest/SQL/time/path API.
  // This first proof admits only the exact same complete artifact, already present in old storage.
  std::variant<V1UpgradePartition, V1UpgradeFailure>
  promote(const V1UpgradeSnapshot&, const std::string& owner_date,
          const std::string& verified_count_decimal, const std::string& verified_sha256) noexcept;
  void close() noexcept;
private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit NativeIngestV1Upgrade(std::unique_ptr<Impl>);
};
} // namespace healthmd_conformance
