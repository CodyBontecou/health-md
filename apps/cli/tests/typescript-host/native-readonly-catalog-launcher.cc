// Private full-grant synthetic snapshot consumer only. Never product admission.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1 || !defined(HEALTHMD_SYNTHETIC_READONLY_CATALOG) || HEALTHMD_SYNTHETIC_READONLY_CATALOG != 1
#error "Explicit synthetic readonly catalog profile only."
#endif
#include "native-readonly-catalog-bundle.h"
// Deliberately one translation unit, byte-exact original reader implementation.
// Do not also compile agent-data-sqlite.cc in this new target.
#include "agent-data-sqlite.cc"
#include <node.h>
#include <node_version.h>
#include <uv.h>
#include <v8.h>
#include <cstdio>
#include <exception>
#include <chrono>
#include <poll.h>
#include <cstdlib>
#include <limits>
#include <memory>
#include <string_view>
#include <vector>
extern char** environ;
#if NODE_MAJOR_VERSION != 26 || NODE_MINOR_VERSION != 13 || NODE_PATCH_VERSION != 0
#error "Requires the pinned Node26.13.0 closed-host SDK."
#endif
namespace {
using namespace healthmd_conformance;
constexpr char kUnavailable[] = "healthmd closed readonly catalog unavailable\n";
constexpr char kScriptLabel[] = "healthmd-native-readonly-catalog.cjs";
struct ScopeFailure : std::exception {};
void Check(bool value) { if (!value) throw ScopeFailure{}; }
struct Db {
  sqlite3* value = nullptr;
  ~Db() { if (value) sqlite3_close(value); }
};
struct NativeBuffer {
  unsigned char* value = nullptr;
  ~NativeBuffer() { sqlite3_free(value); }
};
struct Backup {
  sqlite3_backup* value = nullptr;
  ~Backup() { if (value) sqlite3_backup_finish(value); }
};
struct Counts {
  unsigned grant_calls = 0, snapshot_calls = 0, rejected = 0;
  unsigned sources = 0, source_closes = 0, backups = 0, serializations = 0, deserializations = 0;
  unsigned metadata_loads = 0, projection_returns = 0, snapshot_closes = 0;
};
// Same checked body as the qualified native snapshot proof. Source remains owned
// by its caller. The memory consumer owns its allocation via FREEONCLOSE.
void CaptureReadonly(sqlite3* admitted, Db& readonly, Counts& counts) {
  Check(admitted && !readonly.value);
  Check(sqlite3_db_readonly(admitted, "main") == 1);
  Check(sqlite3_get_autocommit(admitted) == 0);
  Check(sqlite3_txn_state(admitted, "main") == SQLITE_TXN_READ);
  Check(sqlite3_next_stmt(admitted, nullptr) == nullptr);
  {
    Statement journal(admitted, "PRAGMA journal_mode");
    Check(journal.row() && text(journal.p, 0) == "delete");
  }
  Db memory;
  Check(sqlite3_open_v2(":memory:", &memory.value,
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX, nullptr) == SQLITE_OK);
  Backup backup{sqlite3_backup_init(memory.value, "main", admitted, "main")};
  Check(backup.value != nullptr);
  ++counts.backups;
  const int stepped = sqlite3_backup_step(backup.value, -1);
  const int finished = sqlite3_backup_finish(backup.value);
  backup.value = nullptr;
  Check(stepped == SQLITE_DONE && finished == SQLITE_OK);
  Check(sqlite3_get_autocommit(admitted) == 0 && sqlite3_txn_state(admitted, "main") == SQLITE_TXN_READ);
  sqlite3_int64 size = -1;
  NativeBuffer bytes{sqlite3_serialize(memory.value, "main", &size, 0)};
  ++counts.serializations;
  Check(bytes.value && size >= 100);
  Check(std::memcmp(bytes.value, "SQLite format 3\0", 16) == 0);
  Check(bytes.value[18] == 1 && bytes.value[19] == 1);
  Check(sqlite3_open_v2(":memory:", &readonly.value,
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX, nullptr) == SQLITE_OK);
  unsigned char* transferred = bytes.value;
  bytes.value = nullptr;
  const int restored = sqlite3_deserialize(readonly.value, "main", transferred, size, size,
      SQLITE_DESERIALIZE_READONLY | SQLITE_DESERIALIZE_FREEONCLOSE);
  ++counts.deserializations;
  Check(restored == SQLITE_OK);
}
struct NativeState {
  Counts counts;
  std::unique_ptr<AgentDataSqliteCatalog> grant_owner;
  Authorization authorization;
  Db snapshot;
  bool full_profile = false, failed = false;
  v8::Global<v8::Object> receiver;

  std::variant<std::string, AgentDataStoreError> loadGrant() {
    if (counts.grant_calls != 0 || failed) { ++counts.rejected; throw ScopeFailure{}; }
    ++counts.grant_calls;
    // Independent unchanged native grant reader; database side is never used.
    grant_owner = std::make_unique<AgentDataSqliteCatalog>("", healthmd_snapshot_grant_path);
    auto result = grant_owner->loadGrant();
    if (const auto* value = std::get_if<std::string>(&result)) {
      full_profile = std::string_view(*value) == std::string_view(healthmd_snapshot_full_grant, sizeof(healthmd_snapshot_full_grant) - 1);
    }
    return result;
  }
  void captureSource() {
    struct stat info{};
    Check(::lstat(healthmd_snapshot_database_path, &info) == 0 && S_ISREG(info.st_mode) &&
        info.st_uid == ::geteuid() && info.st_nlink == 1 && (info.st_mode & 0777) == 0600);
    for (const char* suffix : {"-journal", "-wal", "-shm"}) {
      const std::string sidecar = std::string(healthmd_snapshot_database_path) + suffix;
      Check(::lstat(sidecar.c_str(), &info) == -1 && errno == ENOENT);
    }
    // Fixed exclusive synthetic owner only, not generalized race-safe admission.
    struct Source {
      sqlite3* value = nullptr;
      Counts& counts;
      ~Source() { if (value && sqlite3_close(value) == SQLITE_OK) ++counts.source_closes; }
    } source{nullptr, counts};
    Check(sqlite3_open_v2(healthmd_snapshot_database_path, &source.value,
        SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nullptr) == SQLITE_OK);
    ++counts.sources;
    Check(sqlite3_busy_timeout(source.value, 5000) == SQLITE_OK);
    exec(source.value, "BEGIN");
    verify(source.value);
    {
      // Exact original revision query pins a real read transaction, without
      // making an extra record projection or catalog snapshot callback.
      Statement pin(source.value, "SELECT value FROM store_meta WHERE key = 'content_revision'");
      Check(pin.row());
      (void)text(pin.p, 0);
    }
    CaptureReadonly(source.value, snapshot, counts);
    exec(source.value, "ROLLBACK");
    Check(sqlite3_close(source.value) == SQLITE_OK);
    source.value = nullptr;
    ++counts.source_closes;
    Check(sqlite3_busy_timeout(snapshot.value, 5000) == SQLITE_OK);
    Check(sqlite3_set_authorizer(snapshot.value, authorize, &authorization) == SQLITE_OK);
  }
  AgentDataCatalogSnapshot loadSnapshot() {
    if (!full_profile || failed || counts.snapshot_calls >= 2) {
      ++counts.rejected;
      throw ScopeFailure{};
    }
    ++counts.snapshot_calls;
    try {
      if (!snapshot.value) captureSource();
      exec(snapshot.value, "BEGIN");
      try {
        verify(snapshot.value);
        ++counts.metadata_loads;
        auto rich = metadata(snapshot.value);
        AgentDataCatalogSnapshot result;
        result.index_revision = std::move(rich.index_revision);
        for (auto& row : rich.records) result.records.push_back(std::move(static_cast<AgentDataCatalogRow&>(row)));
        exec(snapshot.value, "COMMIT");
        return result;
      } catch (...) {
        sqlite3_exec(snapshot.value, "ROLLBACK", nullptr, nullptr, nullptr);
        throw;
      }
    } catch (...) { failed = true; throw; }
  }
  void close() {
    Check(receiver.IsEmpty());
    if (snapshot.value) {
      Check(sqlite3_next_stmt(snapshot.value, nullptr) == nullptr);
      Check(sqlite3_close(snapshot.value) == SQLITE_OK);
      snapshot.value = nullptr;
      ++counts.snapshot_closes;
    }
  }
};
v8::MaybeLocal<v8::String> Text(v8::Isolate* isolate, const std::string& value) {
  if (value.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) return {};
  return v8::String::NewFromUtf8(isolate, value.data(), v8::NewStringType::kNormal, static_cast<int>(value.size()));
}
bool Put(v8::Local<v8::Context> c, v8::Local<v8::Object> o, const char* key, v8::Local<v8::Value> value) {
  v8::Local<v8::String> name;
  return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(), key).ToLocal(&name) && o->CreateDataProperty(c, name, value).FromMaybe(false);
}
bool PutText(v8::Local<v8::Context> c, v8::Local<v8::Object> o, const char* key, const std::string& value) {
  v8::Local<v8::String> valueText;
  return Text(v8::Isolate::GetCurrent(), value).ToLocal(&valueText) && Put(c, o, key, valueText);
}
bool PutOptional(v8::Local<v8::Context> c, v8::Local<v8::Object> o, const char* key, const std::optional<std::string>& value) {
  return value ? PutText(c, o, key, *value) : Put(c, o, key, v8::Null(v8::Isolate::GetCurrent()));
}
void Throw(v8::Isolate* isolate) {
  isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "private native readonly catalog unavailable")));
}
NativeState* State(const v8::FunctionCallbackInfo<v8::Value>& args) {
  if (!args.Data()->IsExternal()) return nullptr;
  auto* state = static_cast<NativeState*>(args.Data().As<v8::External>()->Value());
  if (!state) return nullptr;
  if (args.Length() != 0 || state->receiver.IsEmpty() ||
      !args.This()->StrictEquals(state->receiver.Get(args.GetIsolate()))) {
    ++state->counts.rejected;
    return nullptr;
  }
  return state;
}
const char* Reason(AgentDataStoreError error) {
  switch (error) {
    case AgentDataStoreError::database_unavailable: return "database_unavailable";
    case AgentDataStoreError::database_missing: return "database_missing";
    case AgentDataStoreError::store_metadata_invalid: return "store_metadata_invalid";
    case AgentDataStoreError::grant_unavailable: return "grant_unavailable";
    case AgentDataStoreError::grant_invalid_json: return "grant_invalid_json";
    case AgentDataStoreError::grant_too_large: return "grant_too_large";
    case AgentDataStoreError::database_not_healthmd: return "database_not_healthmd";
    case AgentDataStoreError::database_newer: return "database_newer";
    case AgentDataStoreError::index_invalid: return "index_invalid";
  }
  return "index_invalid";
}
void LoadGrant(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  try {
    auto* state = State(args); if (!state) { Throw(isolate); return; }
    auto result = state->loadGrant();
    auto context = isolate->GetCurrentContext(); auto reply = v8::Object::New(isolate);
    bool okay;
    if (const auto* error = std::get_if<AgentDataStoreError>(&result)) {
      okay = PutText(context, reply, "status", "failure") && PutText(context, reply, "reason", Reason(*error));
    } else okay = PutText(context, reply, "status", "success") && PutText(context, reply, "grantJson", std::get<std::string>(result));
    if (!okay) { Throw(isolate); return; }
    args.GetReturnValue().Set(reply);
  } catch (...) { Throw(isolate); }
}
void LoadSnapshot(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  try {
    auto* state = State(args); if (!state) { Throw(isolate); return; }
    const auto snapshot = state->loadSnapshot();
    auto c = isolate->GetCurrentContext(); auto reply = v8::Object::New(isolate);
    Check(snapshot.records.size() <= static_cast<std::size_t>(std::numeric_limits<int>::max()));
    Check(PutText(c, reply, "status", "success") && PutText(c, reply, "schema", "healthmd.native_agent_data_catalog_snapshot") &&
        Put(c, reply, "schemaVersion", v8::Integer::New(isolate, 1)) && PutText(c, reply, "backing", "database") && PutText(c, reply, "indexRevision", snapshot.index_revision));
    auto rows = v8::Array::New(isolate, static_cast<int>(snapshot.records.size()));
    for (std::size_t at = 0; at < snapshot.records.size(); ++at) {
      const auto& row = snapshot.records[at]; auto item = v8::Object::New(isolate);
      Check(PutText(c, item, "metricIdsJson", row.metric_ids_json) && PutText(c, item, "sourceId", row.source_id) && PutText(c, item, "detailLevel", row.detail_level) &&
          PutOptional(c, item, "ownerDate", row.owner_date) && PutOptional(c, item, "startTime", row.start_time) && PutOptional(c, item, "endTime", row.end_time) &&
          rows->CreateDataProperty(c, static_cast<std::uint32_t>(at), item).FromMaybe(false));
    }
    Check(Put(c, reply, "records", rows));
    args.GetReturnValue().Set(reply);
    ++state->counts.projection_returns;
  } catch (...) { Throw(isolate); }
}
void Stats(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  try {
    auto* state = State(args); if (!state) { Throw(isolate); return; }
    auto c = isolate->GetCurrentContext(); auto reply = v8::Object::New(isolate);
    const char* names[] = {"grantCalls", "snapshotCalls", "sourceAdmissions", "sourceCloses", "backups", "serializations", "deserializations", "metadataLoads", "projectionReturns", "rejected"};
    const auto& s = state->counts;
    const unsigned values[] = {s.grant_calls, s.snapshot_calls, s.sources, s.source_closes, s.backups, s.serializations, s.deserializations, s.metadata_loads, s.projection_returns, s.rejected};
    for (unsigned i = 0; i < 10; ++i) Check(Put(c, reply, names[i], v8::Integer::NewFromUnsigned(isolate, values[i])));
    args.GetReturnValue().Set(reply);
  } catch (...) { Throw(isolate); }
}
bool InstallNative(v8::Local<v8::Context> c, NativeState* state) {
  auto* isolate = v8::Isolate::GetCurrent(); auto object = v8::Object::New(isolate);
  state->receiver.Reset(isolate, object);
  const char* names[] = {"loadGrant", "loadSnapshot", "stats"};
  const v8::FunctionCallback methods[] = {LoadGrant, LoadSnapshot, Stats};
  for (unsigned i = 0; i < 3; ++i) {
    v8::Local<v8::Function> fn;
    if (!v8::Function::New(c, methods[i], v8::External::New(isolate, state)).ToLocal(&fn) || !Put(c, object, names[i], fn)) return false;
  }
  return object->SetIntegrityLevel(c, v8::IntegrityLevel::kFrozen).FromMaybe(false) &&
      c->Global()->DefineOwnProperty(c, v8::String::NewFromUtf8Literal(isolate, "__healthmdReadonlyCatalogNative"), object,
          static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete)).FromMaybe(false);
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

int RunNode(const std::vector<std::string>& application_arguments, NativeState* state) {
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
      struct TokenLifetime {
        NativeState* state;
        ~TokenLifetime() { state->receiver.Reset(); }
      } token_lifetime{state}; // Reset persistent V8 identities before isolate teardown.
      node::SetProcessExitHandler(setup->env(), [&](node::Environment* env, int code) {
        explicit_exit = true;
        explicit_code = code;
        node::Stop(env);
      });
      if (!InstallNative(setup->context(), state)) return 1;
      const std::string_view bundle(
          reinterpret_cast<const char*>(healthmd_snapshot_bootstrap), sizeof(healthmd_snapshot_bootstrap));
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
bool MatchInput() {
  const auto expected = std::string_view(healthmd_snapshot_request, sizeof(healthmd_snapshot_request) - 1);
  std::string got;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
  for (;;) {
    const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
    if (left <= 0) return false;
    pollfd input{STDIN_FILENO, POLLIN, 0};
    const int ready = ::poll(&input, 1, static_cast<int>(left));
    if (ready < 0 && errno == EINTR) continue;
    if (ready <= 0) return false;
    std::array<char, 4096> chunk{};
    const auto count = ::read(STDIN_FILENO, chunk.data(), chunk.size());
    if (count < 0 && errno == EINTR) continue;
    if (count < 0) return false;
    if (count == 0) return got == expected;
    got.append(chunk.data(), static_cast<std::size_t>(count));
    if (got.size() > expected.size()) return false;
  }
}
bool WriteAudit(const NativeState& state, int exit_code) {
  const auto grant = state.grant_owner ? state.grant_owner->stats() : AgentDataStoreStats{};
  const auto& c = state.counts;
  std::string bytes = "{\"exit\":" + std::to_string(exit_code) +
      ",\"grantCalls\":" + std::to_string(c.grant_calls) +
      ",\"grantReads\":" + std::to_string(grant.grant_reads) +
      ",\"grantDatabaseOpens\":" + std::to_string(grant.database_opens) +
      ",\"snapshotCalls\":" + std::to_string(c.snapshot_calls) +
      ",\"sourceAdmissions\":" + std::to_string(c.sources) +
      ",\"sourceCloses\":" + std::to_string(c.source_closes) +
      ",\"backups\":" + std::to_string(c.backups) +
      ",\"serializations\":" + std::to_string(c.serializations) +
      ",\"deserializations\":" + std::to_string(c.deserializations) +
      ",\"metadataLoads\":" + std::to_string(c.metadata_loads) +
      ",\"projectionReturns\":" + std::to_string(c.projection_returns) +
      ",\"snapshotCloses\":" + std::to_string(c.snapshot_closes) +
      ",\"snapshotLive\":" + std::to_string(state.snapshot.value ? 1 : 0) +
      ",\"fullGrant\":" + (state.full_profile ? "true" : "false") +
      ",\"rejected\":" + std::to_string(c.rejected) + "}\n";
  const int fd = ::open(healthmd_snapshot_audit_path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) return false;
  Fd owned; owned.fd = fd;
  std::string_view pending(bytes);
  while (!pending.empty()) {
    const auto count = ::write(fd, pending.data(), pending.size());
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    pending.remove_prefix(static_cast<std::size_t>(count));
  }
  return ::fsync(fd) == 0;
}
} // namespace
int main(int argc, char**) {
  NativeState state;
  int result = 1;
  try {
    Check(argc == 1 && healthmd_snapshot_caller_allowed);
    Check(MatchInput()); // Entire exact bounded input before grant/Node/source work.
    result = RunNode({}, &state);
    if (result == 0) {
      const auto& c = state.counts;
      Check(c.grant_calls == 1 && c.snapshot_calls == 2 && c.sources == 1 && c.source_closes == 1 &&
          c.backups == 1 && c.serializations == 1 && c.deserializations == 1 &&
          c.metadata_loads == 2 && c.projection_returns == 2);
    }
  } catch (...) { result = 1; }
  try { state.close(); } catch (...) { result = 1; }
  if (!WriteAudit(state, result)) result = 1;
  if (result != 0) std::fputs(kUnavailable, stderr);
  return result;
}
