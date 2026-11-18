// Private local ABI qualifier, following legacy-failed-job-{launcher,owner}.cc.
#if !defined(__APPLE__) || !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || \
    HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Private macOS host only"
#endif

#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <node.h>
#include <node_version.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <uv.h>
#include <v8.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "android-raw-resume-conformance-config.h"

#if NODE_MAJOR_VERSION != 26 || NODE_MINOR_VERSION != 13 || \
    NODE_PATCH_VERSION != 0
#error "Pinned Node26.13.0 local ABI only"
#endif

extern char** environ;

namespace {
using Clock = std::chrono::steady_clock;
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
#if HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER != 1
#error "Private interrupted router requires an enabled selector"
#endif
constexpr char kOracle[] = "healthmd-android-raw-interrupted-resume-owner";
constexpr char kJob[] = "01234567-89ab-4cde-8012-3456789abcee";
#else
constexpr char kOracle[] = "healthmd-android-raw-resume-oracle";
constexpr char kJob[] = "01234567-89ab-4cde-8012-3456789abcdf";
#endif
constexpr char kUnavailable[] = "healthmd: private Android raw resume unavailable\n";
constexpr char kScriptLabel[] = "healthmd-private-android-raw-resume.cjs";
constexpr char kArtifactSha256[] =
    "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8";
constexpr std::size_t kArtifactBytes = 1242;
constexpr off_t kMaxExecutableBytes = 256 * 1024 * 1024;
constexpr std::array kArguments{
    "--json", "resume", kJob, "--timeout",
    "5", "--wake-timeout", "0", "--format", "json"};
static_assert(sizeof(healthmd_android_raw_resume_oracle_sha256) == 65);
static_assert(healthmd_android_raw_resume_package_root[0] == '/');
static_assert(healthmd_android_raw_resume_proof_root[0] == '/');

struct Fd {
  explicit Fd(int fd = -1) : value(fd) {}
  ~Fd() { close(); }
  Fd(const Fd&) = delete;
  Fd& operator=(const Fd&) = delete;
  void close() {
    if (value >= 0) ::close(std::exchange(value, -1));
  }
  int value;
};

bool PrivateDirectory(int fd) {
  struct stat info{};
  return ::fstat(fd, &info) == 0 && S_ISDIR(info.st_mode) &&
         info.st_uid == ::geteuid() && (info.st_mode & 0777) == 0700;
}

bool SameFile(const struct stat& first, const struct stat& second) {
  return first.st_dev == second.st_dev && first.st_ino == second.st_ino &&
         first.st_size == second.st_size;
}

std::string Hex(const std::array<unsigned char, CC_SHA256_DIGEST_LENGTH>& hash) {
  constexpr char digits[] = "0123456789abcdef";
  std::string output;
  output.reserve(hash.size() * 2);
  for (auto byte : hash) {
    output += digits[byte >> 4];
    output += digits[byte & 15];
  }
  return output;
}

bool VerifyOracle(int directory, const struct stat* before,
                  struct stat& info, Clock::time_point deadline) {
  Fd oracle(::openat(directory, kOracle, O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
  if (::fstat(oracle.value, &info) != 0 || !S_ISREG(info.st_mode) ||
      info.st_uid != ::geteuid() || (info.st_mode & 0777) != 0700 ||
      info.st_nlink != 1 || info.st_size <= 0 ||
      info.st_size > kMaxExecutableBytes || (before && !SameFile(*before, info)))
    return false;

  CC_SHA256_CTX context;
  if (CC_SHA256_Init(&context) != 1) return false;
  std::array<unsigned char, 65536> buffer;
  off_t read = 0;
  while (Clock::now() < deadline) {
    const auto count = ::pread(oracle.value, buffer.data(), buffer.size(), read);
    if (count < 0 && errno == EINTR) continue;
    if (count < 0 || count > info.st_size - read) return false;
    if (count == 0) {
      std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> hash;
      struct stat after{};
      return read == info.st_size && ::fstat(oracle.value, &after) == 0 &&
             SameFile(info, after) && CC_SHA256_Final(hash.data(), &context) == 1 &&
             Hex(hash) == healthmd_android_raw_resume_oracle_sha256;
    }
    if (CC_SHA256_Update(&context, buffer.data(), static_cast<CC_LONG>(count)) != 1)
      return false;
    read += count;
  }
  return false;
}

struct Proof {
  bool node_initialized = false;
  bool typescript_accepted = false;
  bool denied = false;
  unsigned dispatches = 0;
  unsigned spawned = 0;
  unsigned reaped = 0;
  int child_exit = -1;
  int node_exit = -1;
  pid_t child_pid = -1;
  std::array<char, kArtifactBytes> artifact{};
  std::size_t staged_bytes = 0;
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
  unsigned pause_reads = 0;
  unsigned resume_calls = 0;
  std::size_t pause_frame_bytes = 0;
  bool abandoned = false;
#endif
};

class Child {
 public:
  explicit Child(Proof& proof) : proof_(proof) {}
  ~Child() {
    if (pid < 0 || Reap(WNOHANG)) return;
    ::kill(pid, SIGKILL);
    Reap(0);
  }
  bool Reap(int options) {
    if (pid < 0) return true;
    int status = 0;
    pid_t result;
    do {
      result = ::waitpid(pid, &status, options);
    } while (result < 0 && errno == EINTR);
    if (result == 0) return false;
    if (result == pid) {
      ++proof_.reaped;
      if (WIFEXITED(status)) proof_.child_exit = WEXITSTATUS(status);
      if (WIFSIGNALED(status)) proof_.child_exit = 128 + WTERMSIG(status);
    }
    // A lost child cannot be reported as a success or killed by a recycled PID.
    pid = -1;
    return true;
  }
  pid_t pid = -1;

 private:
  Proof& proof_;
};

struct Spawn {
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  bool actions_ready = false;
  bool attributes_ready = false;
  bool Init() {
    actions_ready = ::posix_spawn_file_actions_init(&actions) == 0;
    if (!actions_ready) return false;
    attributes_ready = ::posix_spawnattr_init(&attributes) == 0;
    return attributes_ready;
  }
  ~Spawn() {
    if (actions_ready) ::posix_spawn_file_actions_destroy(&actions);
    if (attributes_ready) ::posix_spawnattr_destroy(&attributes);
  }
};

bool OpenPipe(Fd& reader, Fd& writer) {
  int descriptors[2];
  if (::pipe(descriptors) != 0) return false;
  reader.value = descriptors[0];
  writer.value = descriptors[1];
  return ::fcntl(reader.value, F_SETFD, FD_CLOEXEC) == 0 &&
         ::fcntl(writer.value, F_SETFD, FD_CLOEXEC) == 0 &&
         ::fcntl(reader.value, F_SETFL, O_NONBLOCK) == 0;
}

bool ReadOutput(Fd& reader, char* output, std::size_t limit, std::size_t& size) {
  // One spare byte detects overlong output, including any stderr at all.
  std::array<char, kArtifactBytes + 1> buffer;
  const auto count = ::read(reader.value, buffer.data(), limit - size + 1);
  if (count < 0)
    return errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK;
  if (count == 0) {
    reader.close();
    return true;
  }
  const auto bytes = static_cast<std::size_t>(count);
  if (bytes > limit - size) return false;
  std::copy_n(buffer.begin(), bytes, output + size);
  size += bytes;
  return true;
}

#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
#include "android-raw-interrupted-resume-host.inc"
#else
bool CaptureOracle(Proof& proof) {
  const auto deadline = Clock::now() + std::chrono::seconds(15);
  struct sigaction signal_policy{};
  if (::sigaction(SIGCHLD, nullptr, &signal_policy) != 0 ||
      signal_policy.sa_handler != SIG_DFL ||
      (signal_policy.sa_flags & SA_NOCLDWAIT))
    return false;

  Fd package(::open(healthmd_android_raw_resume_package_root,
                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (!PrivateDirectory(package.value)) return false;
  Fd native(::openat(package.value, "native",
                     O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  struct stat before{};
  if (!PrivateDirectory(native.value) ||
      !VerifyOracle(native.value, nullptr, before, deadline) ||
      Clock::now() >= deadline)
    return false;

  Fd output, child_output, error, child_error;
  Fd input(::open("/dev/null", O_RDONLY | O_CLOEXEC));
  Spawn spawn;
  if (input.value < 0 || !OpenPipe(output, child_output) ||
      !OpenPipe(error, child_error) || !spawn.Init())
    return false;

  // Resolve the literal oracle basename inside a held private native directory.
  if (::posix_spawn_file_actions_addinherit_np(&spawn.actions, native.value) != 0 ||
      ::posix_spawn_file_actions_addfchdir(&spawn.actions, native.value) != 0 ||
      ::posix_spawn_file_actions_addclose(&spawn.actions, native.value) != 0 ||
      ::posix_spawn_file_actions_adddup2(&spawn.actions, input.value, STDIN_FILENO) != 0 ||
      ::posix_spawn_file_actions_adddup2(&spawn.actions, child_output.value, STDOUT_FILENO) != 0 ||
      ::posix_spawn_file_actions_adddup2(&spawn.actions, child_error.value, STDERR_FILENO) != 0 ||
      ::posix_spawnattr_setflags(&spawn.attributes, POSIX_SPAWN_CLOEXEC_DEFAULT) != 0)
    return false;

  std::array<char*, kArguments.size() + 2> argv{};
  argv[0] = const_cast<char*>(kOracle);
  for (std::size_t i = 0; i < kArguments.size(); ++i)
    argv[i + 1] = const_cast<char*>(kArguments[i]);
  char color[] = "NO_COLOR=1";
  char terminal[] = "TERM=dumb";
  char* env[] = {color, terminal, nullptr};
  Child child(proof);
  pid_t pid = -1;
  if (::posix_spawn(&pid, kOracle, &spawn.actions, &spawn.attributes, argv.data(), env) != 0)
    return false;
  child.pid = pid;
  proof.child_pid = pid;
  ++proof.spawned;
  child_output.close();
  child_error.close();

  std::size_t stdout_size = 0;
  std::size_t stderr_size = 0;
  char unused = 0;
  while (output.value >= 0 || error.value >= 0 || !child.Reap(WNOHANG)) {
    if (Clock::now() >= deadline) return false;
    pollfd pipes[]{{output.value, POLLIN, 0}, {error.value, POLLIN, 0}};
    const int available = ::poll(pipes, 2, 10);
    if (available < 0 && errno == EINTR) continue;
    if (available < 0 || (pipes[0].revents & POLLNVAL) || (pipes[1].revents & POLLNVAL))
      return false;
    if (pipes[0].revents &&
        !ReadOutput(output, proof.artifact.data(), proof.artifact.size(), stdout_size))
      return false;
    if (pipes[1].revents && !ReadOutput(error, &unused, 0, stderr_size))
      return false;
  }

  std::array<unsigned char, CC_SHA256_DIGEST_LENGTH> hash;
  struct stat after{};
  if (proof.reaped != 1 || proof.child_exit != 0 ||
      stdout_size != proof.artifact.size() ||
      CC_SHA256(proof.artifact.data(), static_cast<CC_LONG>(stdout_size), hash.data()) == nullptr ||
      Hex(hash) != kArtifactSha256 || !VerifyOracle(native.value, &before, after, deadline))
    return false;
  proof.staged_bytes = stdout_size;
  return true;
}

void Resume(const v8::FunctionCallbackInfo<v8::Value>& arguments) {
  auto& proof = *static_cast<Proof*>(arguments.Data().As<v8::External>()->Value(v8::kExternalPointerTypeTagDefault));
  auto* isolate = arguments.GetIsolate();
  auto context = isolate->GetCurrentContext();
  ++proof.dispatches;
  try {
    if (proof.dispatches == 1 && arguments.Length() == 0 && CaptureOracle(proof)) {
      auto completion = v8::Object::New(isolate);
      if (completion->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "version"),
                                         v8::Integer::New(isolate, 1)).FromMaybe(false) &&
          completion->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "outcome"),
                                         v8::String::NewFromUtf8Literal(isolate, "completed")).FromMaybe(false) &&
          completion->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false)) {
        arguments.GetReturnValue().Set(completion);
        return;
      }
    }
  } catch (...) {
    // The embedded caller receives one fixed error for any native refusal.
  }
  proof.denied = true;
  isolate->ThrowException(v8::Exception::Error(
      v8::String::NewFromUtf8Literal(isolate, "Private Android raw resume unavailable.")));
}

bool InstallPort(v8::Local<v8::Context> context, Proof& proof) {
  auto* isolate = v8::Isolate::GetCurrent();
  auto port = v8::Object::New(isolate);
  v8::Local<v8::Function> callback;
  return v8::Function::New(context, Resume, v8::External::New(isolate, &proof, v8::kExternalPointerTypeTagDefault),
                           0, v8::ConstructorBehavior::kThrow).ToLocal(&callback) &&
         port->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "resumeFixedAndroidRawJob"),
                                  callback).FromMaybe(false) &&
         port->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen).FromMaybe(false) &&
         context->Global()->DefineOwnProperty(
             context, v8::String::NewFromUtf8Literal(isolate, "__healthmdAndroidRawResume"),
             port, static_cast<v8::PropertyAttribute>(v8::ReadOnly | v8::DontDelete)).FromMaybe(false);
}

#endif

bool Accepted(v8::Local<v8::Context> context) {
  auto* isolate = v8::Isolate::GetCurrent();
  v8::Local<v8::Value> descriptor;
  if (!context->Global()->GetOwnPropertyDescriptor(
          context, v8::String::NewFromUtf8Literal(isolate, "__healthmdAndroidRawResumeAccepted"))
          .ToLocal(&descriptor) || !descriptor->IsObject())
    return false;
  auto object = descriptor.As<v8::Object>();
  auto key = v8::String::NewFromUtf8Literal(isolate, "value");
  v8::Local<v8::Value> value;
  return object->HasOwnProperty(context, key).FromMaybe(false) &&
         object->Get(context, key).ToLocal(&value) && value->IsTrue();
}

bool SanitizeRuntimeEnvironment() {
  std::vector<std::string> remove;
  for (char** entry = environ; entry != nullptr && *entry != nullptr; ++entry) {
    const std::string_view assignment(*entry);
    const auto equals = assignment.find('=');
    if (equals != 0 && equals != std::string_view::npos)
      remove.emplace_back(assignment.substr(0, equals));
  }
  for (const auto& name : remove)
    if (::unsetenv(name.c_str()) != 0) return false;
  return true;
}

struct RuntimeLifetime {
  std::unique_ptr<node::MultiIsolatePlatform> platform;
  bool v8_initialized = false;
  ~RuntimeLifetime() {
    if (v8_initialized) v8::V8::Dispose();
    if (platform) v8::V8::DisposePlatform();
    platform.reset();
    node::TearDownOncePerProcess();
  }
};

int RunNode(Proof& proof) {
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
  InterruptedOracle interrupted(proof);
#endif
  std::vector<char> executable(4096);
  std::size_t size = executable.size();
  if (uv_exepath(executable.data(), &size) != 0 || !SanitizeRuntimeEnvironment()) return 1;
  const std::string executable_path(executable.data(), size);
  const std::vector<std::string> runtime_args{executable_path, kScriptLabel};
  auto initialized = node::InitializeOncePerProcess(
      runtime_args,
      {node::ProcessInitializationFlags::kDisableNodeOptionsEnv,
       node::ProcessInitializationFlags::kDisableCLIOptions,
       node::ProcessInitializationFlags::kNoParseGlobalDebugVariables,
       node::ProcessInitializationFlags::kNoInitializeV8,
       node::ProcessInitializationFlags::kNoInitializeNodeV8Platform,
       node::ProcessInitializationFlags::kNoInitOpenSSL,
       node::ProcessInitializationFlags::kNoPrintHelpOrVersionOutput});
  if (!initialized) return 1;
  RuntimeLifetime runtime;
  if (!initialized->errors().empty() || initialized->early_return()) return 1;
  runtime.platform = node::MultiIsolatePlatform::Create(4);
  if (!runtime.platform) return 1;
  v8::V8::InitializePlatform(runtime.platform.get());
  if (!v8::V8::Initialize()) return 1;
  runtime.v8_initialized = true;

  auto argv = runtime_args;
  argv.insert(argv.end(), kArguments.begin(), kArguments.end());
  const auto flags = static_cast<node::EnvironmentFlags::Flags>(
      node::EnvironmentFlags::kDefaultFlags | node::EnvironmentFlags::kNoNativeAddons |
      node::EnvironmentFlags::kNoGlobalSearchPaths | node::EnvironmentFlags::kNoCreateInspector |
      node::EnvironmentFlags::kNoStartDebugSignalHandler);
  std::vector<std::string> errors;
  bool explicit_exit = false;
  const std::vector<std::string> exec_args;
  auto setup = node::CommonEnvironmentSetup::Create(runtime.platform.get(), &errors, argv, exec_args, flags);
  if (!setup || !errors.empty()) return 1;
  auto* isolate = setup->isolate();
  v8::Locker locker(isolate);
  v8::Isolate::Scope isolate_scope(isolate);
  v8::HandleScope handle_scope(isolate);
  auto context = setup->context();
  v8::Context::Scope context_scope(context);
  node::SetProcessExitHandler(setup->env(), [&](node::Environment* env, int) {
    explicit_exit = true;
    node::Stop(env);
  });
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
  if (!InstallPort(context, interrupted)) return 1;
#else
  if (!InstallPort(context, proof)) return 1;
#endif

  proof.node_initialized = true;
  int exit = 1;
  if (!node::LoadEnvironment(setup->env(),
                             std::string_view(healthmd_android_raw_resume_bootstrap)).IsEmpty()) {
    exit = node::SpinEventLoop(setup->env()).FromMaybe(1);
    proof.typescript_accepted = !explicit_exit && exit == 0 && Accepted(context);
  }
  node::Stop(setup->env());
  return explicit_exit ? 1 : exit;
}

// Use private /dev/null sinks while Node runs. Even a rejected bootstrap cannot
// put diagnostics or a premature write on the public streams.
struct QuietNode {
  Fd stdout_copy;
  Fd stderr_copy;
  bool Start() {
    stdout_copy.value = ::fcntl(STDOUT_FILENO, F_DUPFD_CLOEXEC, 3);
    stderr_copy.value = ::fcntl(STDERR_FILENO, F_DUPFD_CLOEXEC, 3);
    Fd sink(::open("/dev/null", O_WRONLY | O_CLOEXEC));
    return stdout_copy.value >= 0 && stderr_copy.value >= 0 && sink.value >= 0 &&
           ::dup2(sink.value, STDOUT_FILENO) >= 0 &&
           ::dup2(sink.value, STDERR_FILENO) >= 0;
  }
  bool Restore() {
    const bool out = stdout_copy.value >= 0 && ::dup2(stdout_copy.value, STDOUT_FILENO) >= 0;
    const bool err = stderr_copy.value >= 0 && ::dup2(stderr_copy.value, STDERR_FILENO) >= 0;
    stdout_copy.close();
    stderr_copy.close();
    return out && err;
  }
  ~QuietNode() { Restore(); }
};

bool WriteProof(const Proof& proof, bool release_authorized) {
  Fd root(::open(healthmd_android_raw_resume_proof_root,
                 O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (!PrivateDirectory(root.value)) return false;
  const auto name = "host-" + std::to_string(::getpid()) + ".json";
  const int fd = ::openat(root.value, name.c_str(),
                          O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return false;
  std::FILE* output = ::fdopen(fd, "w");
  if (!output) {
    ::close(fd);
    return false;
  }
  const bool written = std::fprintf(
      output,
      "{\"node_initialized\":%s,\"typescript_accepted\":%s,\"dispatches\":%u,"
      "\"spawned\":%u,\"reaped\":%u,\"child_exit\":%d,\"child_pid\":%d,"
      "\"node_exit\":%d,\"staged_bytes\":%zu,\"release_authorized\":%s"
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
      ",\"pause_reads\":%u,\"resume_calls\":%u,\"pause_frame_bytes\":%zu,\"abandoned\":%s"
#endif
      "}\n",
      proof.node_initialized ? "true" : "false", proof.typescript_accepted ? "true" : "false",
      proof.dispatches, proof.spawned, proof.reaped, proof.child_exit, proof.child_pid,
      proof.node_exit, proof.staged_bytes, release_authorized ? "true" : "false"
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
      , proof.pause_reads, proof.resume_calls, proof.pause_frame_bytes,
      proof.abandoned ? "true" : "false"
#endif
      ) >= 0 &&
      std::fflush(output) == 0 && ::fsync(fd) == 0;
  const bool closed = std::fclose(output) == 0;
  return written && closed;
}

bool ExactInvocation(int argc, char** argv) {
  if (argc != static_cast<int>(kArguments.size()) + 1) return false;
  for (std::size_t i = 0; i < kArguments.size(); ++i)
    if (std::string_view(argv[i + 1]) != kArguments[i]) return false;
  return true;
}

int Unavailable() {
  std::fputs(kUnavailable, stderr);
  return 1;
}
}  // namespace

int main(int argc, char** argv) {
  Proof proof;
  try {
    if (ExactInvocation(argc, argv)) {
      QuietNode quiet;
      if (!quiet.Start()) {
        quiet.Restore();
        return Unavailable();
      }
      proof.node_exit = RunNode(proof);
      const bool out_flushed = std::fflush(stdout) == 0;
      const bool err_flushed = std::fflush(stderr) == 0;
      if (!quiet.Restore() || !out_flushed || !err_flushed) return Unavailable();
    }
    const bool release = proof.node_exit == 0 && proof.typescript_accepted &&
                         !proof.denied && proof.spawned == 1 &&
#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)
                         proof.dispatches == 2 && proof.pause_reads == 1 &&
                         proof.resume_calls == 1 && proof.pause_frame_bytes == kPauseFrameBytes &&
                         !proof.abandoned &&
#else
                         proof.dispatches == 1 &&
#endif
                         proof.reaped == 1 && proof.child_exit == 0 &&
                         proof.staged_bytes == kArtifactBytes;
    if (!WriteProof(proof, release) || !release) return Unavailable();

    // A broken public sink is a failure. Prevent SIGPIPE from bypassing it.
    if (::signal(SIGPIPE, SIG_IGN) == SIG_ERR ||
        std::fwrite(proof.artifact.data(), 1, proof.staged_bytes, stdout) != proof.staged_bytes ||
        std::fflush(stdout) != 0)
      return Unavailable();
    return 0;
  } catch (...) {
    return Unavailable();
  }
}
