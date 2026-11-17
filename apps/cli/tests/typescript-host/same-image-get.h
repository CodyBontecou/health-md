#pragma once
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#include "helper-get-codec.h"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>

namespace healthmd_conformance {
inline constexpr const char* kCredentialHelperArgument = "__credential-helper-v1";
struct SameImageGetStats {
  std::uint64_t spawned = 0;
  std::uint64_t reaped = 0;
  bool request_dispatched = false;
  int child_exit = -1;
};
bool parentIsSameExecutable() noexcept;
// Native early dispatch only. Authenticate before stdin parsing or reader entry.
int runHelperGetChild(int argc, char** argv,
                     const std::function<HelperGetReply()>& reader) noexcept;
// No caller-supplied executable, argv, account, destination or native provider.
// Spawn admission requires default SIGCHLD without SA_NOCLDWAIT. The closed host
// must also exclude independent reapers or concurrent signal-policy changes.
// The operation deadline starts before the process gate. Kernel spawn or mandatory
// synchronous kill/reap may exceed its wallclock; this is not a hard return bound.
HelperGetReply superviseSameImageGet(SameImageGetStats& stats,
    std::chrono::milliseconds budget = std::chrono::seconds(10),
    const std::atomic_bool* canceled = nullptr) noexcept;
}
