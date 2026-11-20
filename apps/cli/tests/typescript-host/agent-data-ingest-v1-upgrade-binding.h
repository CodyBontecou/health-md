#pragma once
#if !defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE) || HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE != 1
#error "Explicit private synthetic retained-v1 binding only."
#endif
#include <v8.h>
#include <cstdint>
#include <memory>
#include <vector>
namespace healthmd_conformance {
enum class V1UpgradeBindingEvent {
  database_admitted, migration_committed, intake_admitted, manifest_read,
  incoming_read, incoming_hashed, promotion_committed, closed
};
struct V1UpgradeBindingAudit {
  std::uint64_t migration_commits = 0, manifest_reads = 0, incoming_reads = 0;
  std::uint64_t incoming_hashes = 0, promotion_commits = 0;
  std::vector<V1UpgradeBindingEvent> events;
};
/** Fixed synthetic roots only; no ordinary path/store admission or public activation.
 * Owner outlives all callbacks and CommonEnvironmentSetup. close BEFORE isolate teardown.
 * The old stored preimage is never the incoming intake. Bad role commits migration before
 * intake; good retry requires exact already-migrated/zero-partition state and does not commit
 * migration again. No incoming bytes/facts can authorize that earlier migration.
 * Native audit is only for a fixed-path coordinator proof; never printed by this binding.
 */
class NativeIngestV1UpgradeBinding final {
public:
  static std::unique_ptr<NativeIngestV1UpgradeBinding> install(v8::Local<v8::Context>);
  ~NativeIngestV1UpgradeBinding();
  V1UpgradeBindingAudit audit() const;
  void close() noexcept;
private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  explicit NativeIngestV1UpgradeBinding(std::unique_ptr<Impl>);
};
} // namespace healthmd_conformance
