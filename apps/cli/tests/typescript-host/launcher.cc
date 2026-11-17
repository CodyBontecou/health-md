// Synthetic fixed-metadata/memory binding conformance only; never a product host.
// This does not qualify any real native credential principal, OS store or signed upgrade.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif

// Synthetic conformance host only. Credential operations use injected memory tables.
// No real credential store, socket or destination is opened.
// The coordinator supplies a generated, immutable proof-assets.h at compile time.
#include <cstddef>
#include "retained-context.h"
#include "proof-assets.h"
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
#include "raw-fixture-port.h"
#endif
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
#if !defined(HEALTHMD_RAW_FIXTURE) || HEALTHMD_RAW_FIXTURE != 1
#error "The synthetic helper requires a compile-time raw fixture."
#endif
#include "same-image-get.h"
#endif
#if defined(HEALTHMD_SYNTHETIC_GET_TIMEOUT) && HEALTHMD_SYNTHETIC_GET_TIMEOUT == 1
#if !defined(HEALTHMD_SAME_IMAGE_GET) || HEALTHMD_SAME_IMAGE_GET != 1
#error "The synthetic timeout requires the same-image fixture target."
#endif
#include <chrono>
#include <thread>
#endif

#if defined(HEALTHMD_SYNTHETIC_GET_PRE_CANCELED) && HEALTHMD_SYNTHETIC_GET_PRE_CANCELED == 1
#if !defined(HEALTHMD_SAME_IMAGE_GET) || HEALTHMD_SAME_IMAGE_GET != 1
#error "The synthetic pre-cancel requires the same-image fixture target."
#endif
#if defined(HEALTHMD_SYNTHETIC_GET_TIMEOUT) && HEALTHMD_SYNTHETIC_GET_TIMEOUT == 1
#error "Synthetic cancellation and timeout fixtures are separate targets."
#endif
#endif

#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
#if !defined(HEALTHMD_SAME_IMAGE_GET) || HEALTHMD_SAME_IMAGE_GET != 1
#error "Existing identity fixtures require the synthetic same-image GET target."
#endif
#include "existing-identity-file.h"
#include "codec/native-identity.h"
#endif

#include <node.h>
#include <node_version.h>
#include <uv.h>
#include <v8.h>

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#if defined(_WIN32)
#include <stdlib.h>
#else
extern char** environ;
#endif

#if NODE_MAJOR_VERSION != 26 || NODE_MINOR_VERSION != 13 || NODE_PATCH_VERSION != 0
#error "This isolated proof requires the pinned Node 26.13.0 headers and runtime."
#endif

namespace {
constexpr char kUnavailable[] = "healthmd closed host unavailable\n";
constexpr char kBindingName[] = "healthmd_metadata_conformance_v1";
constexpr char kScriptLabel[] = "healthmd-embedded-conformance.cjs";
struct ProofState {
  bool node_initialized = false;
  std::uint64_t native_context_calls = 0;
  std::uint64_t native_credential_reads = 0;
#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
  std::uint64_t identity_root_opens = 0;
  std::uint64_t identity_file_admissions = 0;
  std::uint64_t identity_decodes = 0;
#endif
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
  healthmd_conformance::SameImageGetStats helper_stats;
#endif
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
  healthmd_conformance::Uuid fixture_owner{};
#endif
  std::shared_ptr<healthmd_conformance::MemoryProvider> provider;
  std::unique_ptr<healthmd_conformance::RetainedContext> context;
};

#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
bool WriteHelperProof(std::uint64_t reads, bool blocking_fixture = false) {
  // This proof records actual child callback entry, never an inferred parent count.
  FILE* output = std::fopen(healthmd_proof::kHelperProofFile, "wx");
  if (output == nullptr) return false;
  const bool written = std::fprintf(output,
      "{\"node_initialized\":false,\"native_credential_reads\":%llu%s}\n",
      static_cast<unsigned long long>(reads),
      blocking_fixture ? ",\"blocking_fixture\":true" : "") >= 0 && std::fflush(output) == 0;
  const bool closed = std::fclose(output) == 0;
  return written && closed;
}
healthmd_conformance::HelperGetReply ReadHelperFixture() {
  using namespace healthmd_conformance;
#if defined(HEALTHMD_SYNTHETIC_GET_TIMEOUT) && HEALTHMD_SYNTHETIC_GET_TIMEOUT == 1
  // Compile-time fault only: prove reader entry, then block without touching any SDK.
  if (!WriteHelperProof(0, true)) return {};
  for (;;) std::this_thread::sleep_for(std::chrono::hours(24));
#else
  std::uint64_t reads = 0;
  auto raw = readRawFixtureCredential(reads);
  if (!WriteHelperProof(reads)) return {};
  if (std::holds_alternative<std::monostate>(raw)) return {HelperGetKind::missing, {}};
  if (auto* bytes = std::get_if<std::vector<std::uint8_t>>(&raw))
    return {HelperGetKind::value, std::move(*bytes)};
  return {};
#endif
}
healthmd_conformance::TrustResult LoadHelperTrust(ProofState& state) {
  using namespace healthmd_conformance;
#if defined(HEALTHMD_SYNTHETIC_GET_PRE_CANCELED) && HEALTHMD_SYNTHETIC_GET_PRE_CANCELED == 1
  const std::atomic_bool canceled{true};
  auto reply = superviseSameImageGet(state.helper_stats, std::chrono::seconds(10), &canceled);
#elif defined(HEALTHMD_SYNTHETIC_GET_TIMEOUT) && HEALTHMD_SYNTHETIC_GET_TIMEOUT == 1
  auto reply = superviseSameImageGet(state.helper_stats, std::chrono::milliseconds(500));
#else
  auto reply = superviseSameImageGet(state.helper_stats);
#endif
  if (reply.kind == HelperGetKind::missing) return std::monostate{};
  if (reply.kind != HelperGetKind::value) return Failure::direct_storage_unavailable;
  return decodeRawFixtureTrust(MacosTrustReadResult{std::move(reply.bytes)}, state.fixture_owner);
}
#endif
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
healthmd_conformance::TrustResult LoadFixtureTrust(ProofState& state) {
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
  return LoadHelperTrust(state);
#else
  return healthmd_conformance::loadRawFixtureTrust(state.fixture_owner, state.native_credential_reads);
#endif
}
#endif

#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
healthmd_conformance::IdentityResult LoadExistingFixtureIdentity(ProofState& state) {
  using namespace healthmd_conformance;
  ++state.identity_root_opens;
  auto root = ExistingIdentityRoot::open(healthmd_proof::kIdentityDirectory);
  if (std::holds_alternative<Failure>(root)) return Failure::direct_storage_unavailable;
  auto file = std::get<ExistingIdentityRoot>(root).admitExisting();
  if (!std::holds_alternative<ExistingIdentityFile>(file)) return Failure::direct_storage_unavailable;
  ++state.identity_file_admissions;
  auto raw = std::get<ExistingIdentityFile>(file).readAll();
  if (std::holds_alternative<Failure>(raw)) return Failure::direct_storage_unavailable;
  const auto& bytes = std::get<std::vector<std::uint8_t>>(raw);
  const auto view = bytes.empty() ? std::string_view{} :
      std::string_view(reinterpret_cast<const char*>(bytes.data()), bytes.size());
  ++state.identity_decodes;
  auto decoded = healthmd_native_prototype::decodeNativeIdentity(view);
  if (std::holds_alternative<Failure>(decoded)) return Failure::direct_storage_unavailable;
  return std::get<healthmd_native_prototype::DecodedNativeIdentity>(decoded).identity;
}
#endif

v8::MaybeLocal<v8::String> Text(v8::Isolate* isolate, const std::string& value) {
  if (value.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) return {};
  return v8::String::NewFromUtf8(isolate, value.data(), v8::NewStringType::kNormal,
                               static_cast<int>(value.size()));
}

bool Put(v8::Local<v8::Context> context, v8::Local<v8::Object> object,
         const char* key, v8::Local<v8::Value> value) {
  v8::Local<v8::String> name;
  return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(), key).ToLocal(&name) &&
         object->CreateDataProperty(context, name, value).FromMaybe(false);
}

bool PutText(v8::Local<v8::Context> context, v8::Local<v8::Object> object,
             const char* key, const std::string& value) {
  v8::Local<v8::String> text;
  return Text(v8::Isolate::GetCurrent(), value).ToLocal(&text) && Put(context, object, key, text);
}

v8::MaybeLocal<v8::String> Reply(v8::Local<v8::Context> context,
                                const healthmd_conformance::SnapshotResult& result) {
  auto* isolate = v8::Isolate::GetCurrent();
  auto reply = v8::Object::New(isolate);
  if (const auto* failure = std::get_if<healthmd_conformance::Failure>(&result)) {
    if (!PutText(context, reply, "status", "failure") ||
        !PutText(context, reply, "reason", healthmd_conformance::failureCode(*failure))) return {};
  } else {
    const auto& metadata = std::get<healthmd_conformance::Metadata>(result);
    if (!PutText(context, reply, "status", "success") ||
        !PutText(context, reply, "installationId", metadata.installation_id) ||
        metadata.sources.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) return {};
    auto sources = v8::Array::New(isolate, static_cast<int>(metadata.sources.size()));
    for (std::size_t index = 0; index < metadata.sources.size(); ++index) {
      const auto& source = metadata.sources[index];
      auto item = v8::Object::New(isolate);
      if (!PutText(context, item, "installationId", source.installation_id) ||
          !PutText(context, item, "displayName", source.display_name) ||
          !PutText(context, item, "pairedAtUtcSeconds", source.paired_at) ||
          !PutText(context, item, "lastConnectedAtUtcSeconds", source.last_connected_at)) return {};
      if (source.platform == healthmd_conformance::Platform::absent) {
        if (!Put(context, item, "platform", v8::Null(isolate))) return {};
      } else {
        if (source.platform != healthmd_conformance::Platform::ios &&
            source.platform != healthmd_conformance::Platform::android) return {};
        const char* platform = source.platform == healthmd_conformance::Platform::ios ? "ios" : "android";
        if (!PutText(context, item, "platform", platform)) return {};
      }
      if (!sources->CreateDataProperty(context, static_cast<std::uint32_t>(index), item).FromMaybe(false)) return {};
    }
    if (!Put(context, reply, "sources", sources)) return {};
  }
  return v8::JSON::Stringify(context, reply);
}

// No namespace discovery, paths, account or per-invocation configuration enters the binding.
void Snapshot(const v8::FunctionCallbackInfo<v8::Value>& args) {
  v8::Isolate* isolate = args.GetIsolate();
  auto fail = [&] {
    isolate->ThrowException(v8::Exception::TypeError(
        v8::String::NewFromUtf8Literal(isolate, "native snapshot unavailable")));
  };
  try {
  if (args.Length() != 0 || !args.Data()->IsExternal()) {
    fail();
    return;
  }
  auto* state = static_cast<ProofState*>(args.Data().As<v8::External>()->Value());
  if (state == nullptr ||
      state->native_context_calls == std::numeric_limits<std::uint64_t>::max()) {
    fail();
    return;
  }
  // This is the only lazy synthetic context entry. Registration is not a context open.
  ++state->native_context_calls;
  if (!state->provider) {
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
    const auto identity = LoadExistingFixtureIdentity(*state);
    if (const auto* value = std::get_if<healthmd_conformance::Identity>(&identity))
      state->fixture_owner = value->installation_id;
#else
    const auto identity = healthmd_proof::fixedIdentity();
    state->fixture_owner = identity.installation_id;
#endif
    state->provider = std::make_shared<healthmd_conformance::MemoryProvider>(identity, std::monostate{});
#else
    state->provider = std::make_shared<healthmd_conformance::MemoryProvider>(
        healthmd_proof::fixedIdentity(), healthmd_proof::fixedTrust());
#endif
  }
  healthmd_conformance::SnapshotResult result;
  if (!state->context) {
    auto opened = healthmd_conformance::RetainedContext::open(state->provider);
    if (const auto* failure = std::get_if<healthmd_conformance::Failure>(&opened)) {
      result = *failure;
    } else {
      state->context = std::move(std::get<std::unique_ptr<healthmd_conformance::RetainedContext>>(opened));
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
      state->provider->setTrust(LoadFixtureTrust(*state));
#endif
      result = state->context->snapshot();
    }
  } else {
#if defined(HEALTHMD_RAW_FIXTURE) && HEALTHMD_RAW_FIXTURE == 1
    state->provider->setTrust(LoadFixtureTrust(*state));
#endif
    result = state->context->snapshot();
  }
  v8::Local<v8::String> reply;
  if (!Reply(isolate->GetCurrentContext(), result).ToLocal(&reply)) {
    fail();
    return;
  }
  args.GetReturnValue().Set(reply);
  } catch (...) {
    fail();
  }
}

void RegisterMetadata(v8::Local<v8::Object> exports,
                      v8::Local<v8::Value> /* module */,
                      v8::Local<v8::Context> context, void* private_data) {
  v8::Isolate* isolate = v8::Isolate::GetCurrent();
  v8::Local<v8::Function> snapshot;
  if (!v8::Function::New(context, Snapshot, v8::External::New(isolate, private_data))
           .ToLocal(&snapshot) ||
      !exports->DefineOwnProperty(context,
          v8::String::NewFromUtf8Literal(isolate, "snapshot"), snapshot,
          static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete))
           .FromMaybe(false)) {
    isolate->ThrowException(v8::Exception::Error(
        v8::String::NewFromUtf8Literal(isolate, "native binding unavailable")));
  }
}

bool IgnoredRuntimeEnvironment(std::string_view name) {
  return (name.starts_with("NODE_") && name != "NODE_ENV") ||
         name == "OPENSSL_CONF" || name == "OPENSSL_MODULES" ||
         name == "OPENSSL_ENGINES";
}

bool SanitizeRuntimeEnvironment() {
  // Collect names first: unsetenv/_putenv_s may invalidate the environment array.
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

bool WriteProof(const ProofState& state) {
  // Fixed coordinator-owned path only; refuse to overwrite an existing/symlinked leaf.
  // The driver removes only its own previous receipt before starting the next child.
  if (healthmd_proof::kProofFile == nullptr) return false;
  FILE* output = std::fopen(healthmd_proof::kProofFile, "wx");
  if (output == nullptr) return false;
  const int result = std::fprintf(output,
      "{\"node_initialized\":%s,\"native_context_calls\":%llu,\"identity_reads\":%llu,\"trust_reads\":%llu,\"native_credential_reads\":%llu"
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
      ",\"helper_spawned\":%llu,\"helper_reaped\":%llu,\"helper_dispatched\":%s,\"helper_exit\":%d"
#endif
#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
      ",\"identity_root_opens\":%llu,\"identity_file_admissions\":%llu,\"identity_decodes\":%llu"
#endif
      "}\n",
      state.node_initialized ? "true" : "false",
      static_cast<unsigned long long>(state.native_context_calls),
      static_cast<unsigned long long>(state.provider ? state.provider->identityReads() : 0),
      static_cast<unsigned long long>(state.provider ? state.provider->trustReads() : 0),
      static_cast<unsigned long long>(state.native_credential_reads)
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
      , static_cast<unsigned long long>(state.helper_stats.spawned),
      static_cast<unsigned long long>(state.helper_stats.reaped),
      state.helper_stats.request_dispatched ? "true" : "false", state.helper_stats.child_exit
#endif
#if defined(HEALTHMD_EXISTING_IDENTITY_FIXTURE) && HEALTHMD_EXISTING_IDENTITY_FIXTURE == 1
      , static_cast<unsigned long long>(state.identity_root_opens),
      static_cast<unsigned long long>(state.identity_file_admissions),
      static_cast<unsigned long long>(state.identity_decodes)
#endif
      );
  const bool okay = result >= 0 && std::fflush(output) == 0;
  const bool closed = std::fclose(output) == 0;
  return okay && closed;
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

int RunNode(const std::vector<std::string>& application_arguments, ProofState* state) {
  std::string executable;
  if (!ExecutablePath(&executable) || !SanitizeRuntimeEnvironment()) return 1;

  // Never pass application argv to Node's process option parser. No code/path/flags
  // from argv or the environment are eligible as Node execution instructions.
  const std::vector<std::string> runtime_arguments{executable, kScriptLabel};
  auto initialized = node::InitializeOncePerProcess(runtime_arguments, {
      node::ProcessInitializationFlags::kDisableNodeOptionsEnv,
      node::ProcessInitializationFlags::kDisableCLIOptions,
      node::ProcessInitializationFlags::kNoParseGlobalDebugVariables,
      node::ProcessInitializationFlags::kNoInitializeV8,
      node::ProcessInitializationFlags::kNoInitializeNodeV8Platform,
      node::ProcessInitializationFlags::kNoInitOpenSSL,
      node::ProcessInitializationFlags::kNoPrintHelpOrVersionOutput,
  });
  if (!initialized || !initialized->errors().empty() || initialized->early_return()) {
    if (initialized) node::TearDownOncePerProcess();
    return 1;
  }
  state->node_initialized = true;

  int exit_code = 1;
  RuntimeLifetime runtime;
  runtime.platform = node::MultiIsolatePlatform::Create(4);
  if (!runtime.platform) return 1;
  v8::V8::InitializePlatform(runtime.platform.get());
  runtime.platform_initialized = true;
  if (!v8::V8::Initialize()) return 1;
  runtime.v8_initialized = true;
  {
    // These are data for process.argv; CreateEnvironment does not parse options.
    std::vector<std::string> data_arguments{executable, kScriptLabel};
    data_arguments.insert(data_arguments.end(), application_arguments.begin(), application_arguments.end());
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
    auto setup = node::CommonEnvironmentSetup::Create(runtime.platform.get(), &errors,
        data_arguments, execution_arguments, environment_flags);
    if (setup && errors.empty()) {
      v8::Isolate* isolate = setup->isolate();
      v8::Locker locker(isolate);
      v8::Isolate::Scope isolate_scope(isolate);
      v8::HandleScope handle_scope(isolate);
      v8::Context::Scope context_scope(setup->context());
      node::SetProcessExitHandler(setup->env(), [&](node::Environment* env, int code) {
        explicit_exit = true;
        explicit_code = code;
        node::Stop(env);
      });
      node::AddLinkedBinding(setup->env(), kBindingName, RegisterMetadata, state);
      const std::string_view bundle(healthmd_proof::kBundle, healthmd_proof::kBundleSize);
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
#if defined(HEALTHMD_SAME_IMAGE_GET) && HEALTHMD_SAME_IMAGE_GET == 1
  // Private admission runs before Node, context creation and normal proof output.
  if (argc > 1 && std::strcmp(argv[1], healthmd_conformance::kCredentialHelperArgument) == 0)
    return healthmd_conformance::runHelperGetChild(argc, argv, ReadHelperFixture);
#endif
  ProofState state;
  int exit_code = 1;
  try {
    std::vector<std::string> application_arguments;
    for (int index = 1; index < argc; ++index) application_arguments.emplace_back(argv[index]);
    exit_code = RunNode(application_arguments, &state);
  } catch (...) {
    // No native/runtime error payload crosses the diagnostic boundary.
    exit_code = 1;
  }
  if (!WriteProof(state)) {
    std::fputs(kUnavailable, stderr);
    return 1;
  }
  return exit_code;
}
