#include <cstdio>
#include <stdexcept>

#include "legacy-failed-job-owner.h"
using namespace healthmd_conformance;
namespace {
unsigned checks = 0;
void check(bool okay, const char* text) {
  ++checks;
  if (!okay) throw std::runtime_error(text);
}
}  // namespace
int main(int argc, char**) {
  try {
    check(argc == 1, "fixed native no-selector owner proof");
    auto owner = LegacyFailedJobOwner::open();
    check(static_cast<bool>(owner),
          "held private installed root and pinned executable");
    check(owner->stats().dispatches == 0 && owner->stats().spawned == 0,
          "no eager action");
    auto refusal = owner->refuseResume();
    check(refusal.has_value(),
          "actual Rust resume_raw yields closed failed refusal");
    check(refusal->job_id == "22222222-2222-4222-8222-222222222222",
          "native fixed v1 lookup identity");
    auto stats = owner->stats();
    check(stats.dispatches == 1 && stats.spawned == 1 && stats.reaped == 1 &&
              stats.child_exit == 0 && stats.child_pid > 0,
          "one exact native request/process");
    check(!owner->refuseResume(), "no repeated native resume action");
    check(!owner->load(), "no second status lookup via consumed owner");
    check(owner->stats().dispatches == 1 && owner->stats().spawned == 1 &&
              owner->stats().reaped == 1,
          "replays have no native sideeffects");
    std::printf(
        "legacy failed resume owner: %u checks passed; child_pid=%d; actual "
        "Rust resume_raw refusal\n",
        checks, stats.child_pid);
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "private failed resume owner proof failed: %s\n",
                 e.what());
    return 1;
  }
}
