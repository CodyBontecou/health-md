#pragma once
#if !defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY) || HEALTHMD_SYNTHETIC_INGEST_REPLAY != 1
#error "Private replay-only write conformance, never product activation."
#endif
#if !defined(__APPLE__)
#error "First native replay slice is macOS-only."
#endif
#include <sqlite3.h>
#include <cstdint>
#include <memory>
#include <string>
#include <variant>
#include <vector>
namespace healthmd_conformance {
enum class IngestReplayFailure { outside_scope, unavailable, commit_unknown };
class NativeIngestReplay;
class NativeIngestReplaySnapshot final {
 friend class NativeIngestReplay;
 NativeIngestReplaySnapshot(std::shared_ptr<const void>,std::string,std::string,std::string,std::string);
 std::shared_ptr<const void> owner_;
 std::string state_,owner_date_,byte_count_,digest_;
 public:
 const std::string& ownerDate() const noexcept {return owner_date_;}
 const std::string& byteCountDecimal() const noexcept {return byte_count_;}
 const std::string& sha256() const noexcept {return digest_;}
};
using IngestReplaySnapshot=std::shared_ptr<const NativeIngestReplaySnapshot>;
struct IngestReplayPartition {
 std::string owner_date,revision_id,byte_count_decimal;
 bool complete_revision_present=true,partial_revision_present=false;
};
/** Native caller transfers exclusive ownership of an ALREADY admitted fixed-clone connection.
 * No filenames, arbitrary SQL, manifest/payload expectations, or clock providers cross JS.
 * The caller must not retain/use sqlite3* after adoption, including admission failure.
 * Version2 ONLY; first-ingest clone with sequence1 and one complete Apple-v8 artifact.
 */
class NativeIngestReplay final {
 public:
 static std::variant<std::unique_ptr<NativeIngestReplay>,IngestReplayFailure>
 adopt(sqlite3* owned_connection,std::vector<std::uint8_t> owned_upload) noexcept;
 ~NativeIngestReplay();
 std::variant<IngestReplaySnapshot,IngestReplayFailure> snapshot() noexcept;
 std::variant<std::vector<std::uint8_t>,IngestReplayFailure> readUpload(const IngestReplaySnapshot&) noexcept;
 std::variant<IngestReplayPartition,IngestReplayFailure> replay(const IngestReplaySnapshot&,
   const std::string& owner_date,const std::string& byte_count_decimal,const std::string& sha256) noexcept;
 void close() noexcept;
 private:
 struct Impl;std::unique_ptr<Impl> impl_;
 explicit NativeIngestReplay(std::unique_ptr<Impl>);
};
}
