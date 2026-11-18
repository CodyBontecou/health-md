#include "legacy-failed-job-owner.h"

#include <simdjson.h>

#include <cstdio>
#include <stdexcept>

#include "legacy-failed-job-test-fixture.h"
using namespace healthmd_conformance;
namespace {
unsigned checks = 0;
void check(bool okay, const char* text) {
  ++checks;
  if (!okay) throw std::runtime_error(text);
}
std::string text(simdjson::dom::element value) {
  return std::string(std::string_view(value.get_string()));
}
}  // namespace
int main(int argc, char**) {
  try {
    check(argc == 1, "no arbitrary selector");
    auto owner = LegacyFailedJobOwner::open();
    check(static_cast<bool>(owner),
          "held installed package root/executable hash admitted");
    check(owner->stats().dispatches == 0 && owner->stats().spawned == 0,
          "no eager job read or process");
    auto actual = owner->load();
    check(actual.has_value(),
          "one actual incumbent job read returns closed view");
    auto stats = owner->stats();
    check(stats.dispatches == 1 && stats.spawned == 1 && stats.reaped == 1 &&
              stats.child_exit == 0 && stats.child_pid > 0,
          "exact native process frontier");
    simdjson::dom::parser parser;
    simdjson::dom::element record;
    check(!parser
               .parse(healthmd_legacy_failed_job_record,
                      sizeof(healthmd_legacy_failed_job_record) - 1)
               .get(record),
          "immutable raw Rust input record parse");
    check(actual->job_id == "22222222-2222-4222-8222-222222222222",
          "native canonical job ID");
    check(actual->session_id == "55555555-5555-4555-8555-555555555555",
          "native canonical session ID");
    check(actual->created_at == text(record["createdAt"]) &&
              actual->updated_at == text(record["updatedAt"]) &&
              actual->expires_at == text(record["expiresAt"]),
          "native UTC data from original input");
    check(actual->committed_bytes ==
                  std::to_string(std::int64_t(record["committedBytes"])) &&
              actual->committed_partitions ==
                  std::to_string(std::int64_t(record["committedPartitions"])) &&
              actual->processed_days ==
                  std::to_string(std::int64_t(record["processedDays"])),
          "native decimal counts from original input");
    check(!actual->total_days, "original absent total retained as null");
    check(!owner->load(), "one-shot load rejects replay");
    check(owner->stats().dispatches == 1 && owner->stats().spawned == 1 &&
              owner->stats().reaped == 1,
          "replay causes no process or native read");
    std::printf(
        "legacy failed job owner: %u checks passed; child_pid=%d; one actual "
        "Rust owner read\n",
        checks, stats.child_pid);
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "private native owner proof failed: %s\n", e.what());
    return 1;
  }
}
