// Source-adapted local ABI prototype from qualified
// agent-data-catalog-launcher.cc. Compile-gated synthetic only. Not production
// signing or executable-safety proof.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || \
    HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Private host only"
#endif
#include <node.h>
#include <node_version.h>
#include <uv.h>
#include <v8.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "legacy-failed-job-binding.h"
#include "legacy-failed-job-bundle.h"
extern char** environ;
#if NODE_MAJOR_VERSION != 26 || NODE_MINOR_VERSION != 13 || \
    NODE_PATCH_VERSION != 0
#error "Pinned Node26.13.0 local ABI only"
#endif
namespace {
constexpr char kUnavailable[] =
    "healthmd: private failed job status unavailable\n";
constexpr char kScriptLabel[] = "healthmd-private-failed-job-status.cjs";
struct ProofState {
  bool node_initialized = false;
  std::unique_ptr<healthmd_conformance::LegacyFailedJobBinding> binding;
};
bool IgnoredRuntimeEnvironment(std::string_view name) {
  return (name.starts_with("NODE_") && name != "NODE_ENV") ||
         name == "OPENSSL_CONF" || name == "OPENSSL_MODULES" ||
         name == "OPENSSL_ENGINES";
}

bool SanitizeRuntimeEnvironment() {
  // Collect names first: unsetenv/_putenv_s may invalidate the environment
  // array.
  std::vector<std::string> remove;
#if defined(_WIN32)
  char** entries = _environ;
#else
  char** entries = environ;
#endif
  for (char** entry = entries; entry != nullptr && *entry != nullptr; ++entry) {
    const std::string_view text(*entry);
    const auto equals = text.find('=');
    if (equals == std::string_view::npos) continue;
    const auto name = text.substr(0, equals);
#if defined(_WIN32)
    std::string canonical(name);
    for (char& character : canonical) {
      if (character >= 'a' && character <= 'z') character -= ('a' - 'A');
    }
    if (IgnoredRuntimeEnvironment(canonical)) remove.emplace_back(name);
#else
    if (IgnoredRuntimeEnvironment(name)) remove.emplace_back(name);
#endif
  }
  for (const auto& name : remove) {
#if defined(_WIN32)
    if (_putenv_s(name.c_str(), "") != 0) return false;
#else
    if (unsetenv(name.c_str()) != 0) return false;
#endif
  }
  return true;
}

bool ExecutablePath(std::string* path) {
  std::vector<char> buffer(4096);
  std::size_t size = buffer.size();
  int result = uv_exepath(buffer.data(), &size);
  if (result == UV_ENOBUFS && size > buffer.size() && size <= 1048576) {
    buffer.resize(size + 1);
    size = buffer.size();
    result = uv_exepath(buffer.data(), &size);
  }
  if (result != 0 || size == 0) return false;
  path->assign(buffer.data(), size);
  return true;
}

struct RuntimeLifetime {
  std::unique_ptr<node::MultiIsolatePlatform> platform;
  bool platform_initialized = false;
  bool v8_initialized = false;
  ~RuntimeLifetime() {
    if (v8_initialized) v8::V8::Dispose();
    if (platform_initialized) v8::V8::DisposePlatform();
    platform.reset();
    node::TearDownOncePerProcess();
  }
};

int RunNode(const std::vector<std::string>& application_arguments,
            ProofState* state) {
  std::string executable;
  if (!ExecutablePath(&executable) || !SanitizeRuntimeEnvironment()) return 1;

  // Never pass application argv to Node's process option parser. No
  // code/path/flags from argv or the environment are eligible as Node execution
  // instructions.
  const std::vector<std::string> runtime_arguments{executable, kScriptLabel};
  auto initialized = node::InitializeOncePerProcess(
      runtime_arguments,
      {
          node::ProcessInitializationFlags::kDisableNodeOptionsEnv,
          node::ProcessInitializationFlags::kDisableCLIOptions,
          node::ProcessInitializationFlags::kNoParseGlobalDebugVariables,
          node::ProcessInitializationFlags::kNoInitializeV8,
          node::ProcessInitializationFlags::kNoInitializeNodeV8Platform,
          node::ProcessInitializationFlags::kNoInitOpenSSL,
          node::ProcessInitializationFlags::kNoPrintHelpOrVersionOutput,
      });
  if (!initialized || !initialized->errors().empty() ||
      initialized->early_return()) {
    if (initialized) node::TearDownOncePerProcess();
    return 1;
  }

  int exit_code = 1;
  RuntimeLifetime runtime;
  runtime.platform = node::MultiIsolatePlatform::Create(4);
  if (!runtime.platform) return 1;
  v8::V8::InitializePlatform(runtime.platform.get());
  runtime.platform_initialized = true;
  if (!v8::V8::Initialize()) return 1;
  runtime.v8_initialized = true;
  {
    // These are data for process.argv; CreateEnvironment does not parse
    // options.
    std::vector<std::string> data_arguments{executable, kScriptLabel};
    data_arguments.insert(data_arguments.end(), application_arguments.begin(),
                          application_arguments.end());
    const std::vector<std::string> execution_arguments;
    const auto environment_flags = static_cast<node::EnvironmentFlags::Flags>(
        node::EnvironmentFlags::kDefaultFlags |
        node::EnvironmentFlags::kNoNativeAddons |
        node::EnvironmentFlags::kNoGlobalSearchPaths |
        node::EnvironmentFlags::kNoCreateInspector |
        node::EnvironmentFlags::kNoStartDebugSignalHandler);
    std::vector<std::string> errors;
    bool explicit_exit = false;
    int explicit_code = 1;
    auto setup = node::CommonEnvironmentSetup::Create(
        runtime.platform.get(), &errors, data_arguments, execution_arguments,
        environment_flags);
    if (setup && errors.empty()) {
      v8::Isolate* isolate = setup->isolate();
      v8::Locker locker(isolate);
      v8::Isolate::Scope isolate_scope(isolate);
      v8::HandleScope handle_scope(isolate);
      v8::Context::Scope context_scope(setup->context());
      node::SetProcessExitHandler(setup->env(),
                                  [&](node::Environment* env, int code) {
                                    explicit_exit = true;
                                    explicit_code = code;
                                    node::Stop(env);
                                  });
      state->binding = healthmd_conformance::LegacyFailedJobBinding::install(
          setup->context());
      if (!state->binding) return 1;
      state->node_initialized = true;
      const std::string_view bundle = healthmd_legacy_failed_status_bootstrap;
      if (!node::LoadEnvironment(setup->env(), bundle).IsEmpty()) {
        exit_code = node::SpinEventLoop(setup->env()).FromMaybe(1);
      }
      if (explicit_exit) exit_code = explicit_code;
      node::Stop(setup->env());
      // setup is destroyed after V8 scopes and before the platform is disposed.
    }
  }
  return exit_code;
}
}  // namespace
int main(int argc, char** argv) {
  ProofState state;
  int exitCode = 1;
  bool resumeInvocation = false;
  try {
    const bool statusInvocation =
        argc == 5 && std::strcmp(argv[1], "--json") == 0 &&
        std::strcmp(argv[2], "status") == 0 &&
        std::strcmp(argv[3], "--job") == 0 &&
        std::strcmp(argv[4], "22222222-2222-4222-8222-222222222222") == 0;
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER) || \
    defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
    resumeInvocation =
        argc == 4 && std::strcmp(argv[1], "--json") == 0 &&
        std::strcmp(argv[2], "resume") == 0 &&
        std::strcmp(argv[3], "22222222-2222-4222-8222-222222222222") == 0;
#endif
    if (statusInvocation || resumeInvocation) {
      std::vector<std::string> arguments;
      for (int at = 1; at < argc; ++at) arguments.emplace_back(argv[at]);
      exitCode = RunNode(arguments, &state);
    } else
      std::fputs(kUnavailable, stderr);
  } catch (...) {
    std::fputs(kUnavailable, stderr);
  }
  const auto stats = state.binding
                         ? state.binding->stats()
                         : healthmd_conformance::LegacyFailedJobStats{};
  std::string proofPath = healthmd_legacy_failed_status_host_proof;
#if defined(HEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER) || \
    defined(HEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER)
  proofPath += resumeInvocation ? ".resume" : ".status";
#endif
  FILE* proof = std::fopen(proofPath.c_str(), "wx");
  if (!proof) return 1;
  const bool written =
      std::fprintf(proof,
                   "{\"node_initialized\":%s,\"dispatches\":%u,\"spawned\":%u,"
                   "\"reaped\":%u,\"child_exit\":%d,\"child_pid\":%d}\n",
                   state.node_initialized ? "true" : "false", stats.dispatches,
                   stats.spawned, stats.reaped, stats.child_exit,
                   stats.child_pid) >= 0 &&
      std::fflush(proof) == 0;
  const bool closed = std::fclose(proof) == 0;
  return written && closed ? exitCode : 1;
}
