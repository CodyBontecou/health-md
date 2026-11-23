// Private compile-only Darwin provider. The candidate result stays within this object.
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <mach-o/dyld.h>
#include <libproc.h>
#include <bsm/libbsm.h>
#include <mach/mach.h>
#include <mach/task_info.h>
#include <sys/proc.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <poll.h>
#include <spawn.h>
#include <fcntl.h>
#include <unistd.h>
#include <array>
#include <atomic>
#include <future>
#include <memory>
#include <pthread.h>
#include <thread>
#include <chrono>
#include <csignal>
#include <cerrno>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>
#include "installed-closure.inc"

namespace {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
constexpr char expectedCdHash[] = "08c588c2e7cb2031b47f2608aa5a16bdbfd76be4";
constexpr char installedNode[] = "/libexec/healthmd-node";
#if defined(HEALTHMD_C1_MCP_READ_CHUNKS_SHADOW)
constexpr size_t expectedBytes = 961;
#elif defined(HEALTHMD_C1_MCP_ARTIFACTS_SHADOW)
constexpr size_t expectedBytes = 2283;
constexpr size_t artifactsFrameBytes = 105;
constexpr size_t artifactsPageBytes = 1971;
#elif defined(HEALTHMD_C1_MCP_RECORDS_SHADOW)
constexpr size_t expectedBytes = 2209;
constexpr size_t recordsFrameBytes = 161;
constexpr size_t recordsPageBytes = 1917;
#elif defined(HEALTHMD_C1_MCP_CATALOG_SHADOW)
constexpr size_t expectedBytes = 2909;
constexpr size_t catalogFrameBytes = 103;
constexpr size_t catalogPageBytes = 2523;
#elif defined(HEALTHMD_C1_MCP_INITIALIZE_SHADOW)
constexpr size_t expectedBytes = 535;
constexpr size_t initializeFrameBytes = 106;
#elif defined(HEALTHMD_C1_QUERY_CATALOG_SHADOW)
constexpr size_t expectedBytes = 5576;
#else
constexpr size_t expectedBytes = 1762;
#endif
struct Audit {
  const char* outcome = "unavailable";
  int spawned = 0, stopped = 0, authenticated = 0, resumed = 0, reaped = 0;
  int guest_status = 0, validity = 0, signing_status = 0, process_status = 0, child_stderr = -1;
  int token_status = -1, validator_entered = 0, validation_timed_out = 0;
  int lookup_claimed = 0, auth_closed = 0, kill_requested = 0;
  size_t written = 0;
  ~Audit() {
#if defined(HEALTHMD_C1_SYNTHETIC_AUDIT_FD)
    constexpr int fd = HEALTHMD_C1_SYNTHETIC_AUDIT_FD;
    static_assert(fd == 9);
    struct stat info{};
    if (::fstat(fd, &info) != 0 || !S_ISFIFO(info.st_mode)
        || ::fcntl(fd, F_SETNOSIGPIPE, 1) != 0) return;
    const int flags = ::fcntl(fd, F_GETFL);
    if (flags < 0 || (flags & O_ACCMODE) != O_WRONLY || (flags & O_NONBLOCK) == 0) return;
    std::array<char,512> buffer{};
    const int length = std::snprintf(buffer.data(), buffer.size(),
        "{\"outcome\":\"%s\",\"spawned\":%d,\"stopped\":%d,\"authenticated\":%d,"
        "\"resumed\":%d,\"reaped\":%d,\"guest_status\":%d,\"validity\":%d,"
        "\"signing_status\":%d,\"process_status\":%d,\"child_stderr\":%d,\"written\":%zu,"
        "\"token_status\":%d,\"validator_entered\":%d,\"validation_timed_out\":%d,"
        "\"lookup_claimed\":%d,\"auth_closed\":%d,\"kill_requested\":%d}\n",
        outcome, spawned, stopped, authenticated, resumed, reaped, guest_status, validity,
        signing_status, process_status, child_stderr, written, token_status,
        validator_entered, validation_timed_out, lookup_claimed, auth_closed, kill_requested);
    if (length > 0 && static_cast<size_t>(length) < buffer.size())
      (void)::write(fd, buffer.data(), static_cast<size_t>(length));
#endif
  }
};
struct Child {
  Audit& audit;
  pid_t pid = -1;
  ~Child() {
    if (pid < 1) return;
    audit.kill_requested = ::kill(pid, SIGKILL) == 0;
    const auto limit = Clock::now() + 100ms;
    while (Clock::now() < limit) {
      int status = 0;
      const pid_t got = ::waitpid(pid,&status,WNOHANG);
      if (got == pid) { audit.reaped = 1; return; }
      if (got < 0 && errno != EINTR) return;
      ::poll(nullptr,0,5);
    }
  }
};
struct Pipe {
  std::array<int,2> fd{-1,-1};
  bool open() {
    return ::pipe(fd.data()) == 0 && ::fcntl(fd[0],F_SETFD,FD_CLOEXEC)==0 &&
        ::fcntl(fd[1],F_SETFD,FD_CLOEXEC)==0;
  }
  void close(int i) {
    if (fd[i]>=0) { ::close(fd[i]); fd[i]=-1; }
  }
  ~Pipe() { close(0); close(1); }
};
struct SpawnActions {
  posix_spawn_file_actions_t actions = nullptr;
  posix_spawnattr_t attributes = nullptr;
  ~SpawnActions() {
    if (actions) posix_spawn_file_actions_destroy(&actions);
    if (attributes) posix_spawnattr_destroy(&attributes);
  }
};
struct Releases {
  std::vector<CFTypeRef> owned;
  template<typename T> T keep(T object) {
    if (object) owned.push_back(object);
    return object;
  }
  ~Releases() { for (auto object : owned) CFRelease(object); }
};

std::string helperPath(Audit& audit) {
  std::array<char,PATH_MAX> supplied{}, canonical{};
  uint32_t size = supplied.size();
  if (_NSGetExecutablePath(supplied.data(),&size) != 0 || !::realpath(supplied.data(),canonical.data()))
    return {};
  std::string full(canonical.data());
  const std::string ending="/bin/healthmd";
  if (!full.ends_with(ending)) return {};
  const std::string root=full.substr(0,full.size()-ending.size());
  if (root.empty()) return {};
  for (const auto& dir : {root,root+"/bin",root+"/libexec"}) {
    struct stat info{};
    if (::lstat(dir.c_str(),&info) != 0 || !S_ISDIR(info.st_mode) ||
        info.st_uid != ::geteuid() || (info.st_mode&0022) != 0) {
      audit.outcome="path";
      return {};
    }
  }
  const auto helper = root+installedNode;
  struct stat info{};
  if (::lstat(helper.c_str(),&info) != 0) { audit.outcome="missing"; return {}; }
  if (!S_ISREG(info.st_mode) || info.st_nlink!=1 || info.st_uid!=::geteuid() ||
      (info.st_mode&0022)!=0 || (info.st_mode&0100)==0 ||
      !::realpath(helper.c_str(),canonical.data()) || helper!=canonical.data()) {
    audit.outcome="path";
    return {};
  }
  // The pathname is only a rendezvous; the actual suspended PID is authenticated next.
  return helper;
}

bool suspended(pid_t pid, Audit& audit) {
  proc_bsdinfo info{};
  if (proc_pidinfo(pid, PROC_PIDTBSDINFO,0,&info,sizeof(info)) != sizeof(info)) return false;
  audit.process_status = info.pbi_status;
  return info.pbi_pid == static_cast<unsigned>(pid) && info.pbi_ppid == static_cast<unsigned>(::getpid()) &&
      info.pbi_status == SSTOP;
}

bool acquire_token(pid_t pid, audit_token_t& token, Audit& audit) {
  mach_port_name_t task = MACH_PORT_NULL;
  audit.token_status = task_name_for_pid(mach_task_self(), pid, &task);
  if (!MACH_PORT_VALID(task)) return false;
  if (audit.token_status != KERN_SUCCESS) {
    (void)mach_port_deallocate(mach_task_self(),task);
    return false;
  }
  mach_msg_type_number_t count = TASK_AUDIT_TOKEN_COUNT;
  audit.token_status = task_info(task, TASK_AUDIT_TOKEN, reinterpret_cast<task_info_t>(&token), &count);
  if (mach_port_deallocate(mach_task_self(), task) != KERN_SUCCESS) return false;
  return audit.token_status == KERN_SUCCESS && count == TASK_AUDIT_TOKEN_COUNT &&
      audit_token_to_pid(token) == pid && audit_token_to_pidversion(token) > 0;
}

enum class Authorization { pending, lookup, closed };
struct ValidationGate {
  static_assert(std::atomic<Authorization>::is_always_lock_free);
  std::atomic<Authorization> phase{Authorization::pending};
  std::atomic_bool worker_entered{false};
  bool closed() const { return phase.load(std::memory_order_acquire) == Authorization::closed; }
};
struct VerifiedGuest {
  bool admitted = false;
  int guest_status = 0, validity = 0, signing_status = 0;
};

bool authenticate(const audit_token_t& token, const ValidationGate& gate, VerifiedGuest& audit) {
  Releases keep;
  auto identity=keep.keep(CFDataCreate(nullptr,reinterpret_cast<const UInt8*>(&token),sizeof(token)));
  if (!identity || gate.closed()) return false;
  const void* keys[]={kSecGuestAttributeAudit};
  const void* values[]={identity};
  auto attributes=keep.keep(CFDictionaryCreate(nullptr,keys,values,1,
      &kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks));
  if (!attributes) return false;
  SecCodeRef guest=nullptr;
  if (gate.closed()) return false;
  // Exactly one guest selection. This API receives the immutable kernel audit
  // token (PID and execution generation), never a bare reusable PID.
  audit.guest_status=SecCodeCopyGuestWithAttributes(nullptr,attributes,kSecCSDefaultFlags,&guest);
  keep.keep(guest);
  if (audit.guest_status!=errSecSuccess || !guest || gate.closed()) return false;
  SecRequirementRef requirement=nullptr;
  auto source=CFSTR("cdhash H\"08c588c2e7cb2031b47f2608aa5a16bdbfd76be4\" "
                   "and identifier \"node\" and certificate leaf[subject.OU] = \"HX7739G8FX\"");
  audit.validity=SecRequirementCreateWithString(source,kSecCSDefaultFlags,&requirement);
  keep.keep(requirement);
  if (audit.validity!=errSecSuccess || !requirement || gate.closed()) return false;
#if defined(HEALTHMD_C1_PROOF_STALL_VALIDATION)
  while (true) ::poll(nullptr, 0, -1);
#endif
  audit.validity=SecCodeCheckValidity(guest,kSecCSNoNetworkAccess,requirement);
  if (audit.validity!=errSecSuccess || gate.closed()) return false;
  CFDictionaryRef signing=nullptr;
  audit.signing_status=SecCodeCopySigningInformation(guest,kSecCSSigningInformation,&signing);
  keep.keep(signing);
  if (audit.signing_status!=errSecSuccess || !signing) return false;
  auto hash=static_cast<CFDataRef>(CFDictionaryGetValue(signing,kSecCodeInfoUnique));
  auto team=static_cast<CFStringRef>(CFDictionaryGetValue(signing,kSecCodeInfoTeamIdentifier));
  if (!hash || CFGetTypeID(hash)!=CFDataGetTypeID() || CFDataGetLength(hash)!=20 ||
      !team || CFGetTypeID(team)!=CFStringGetTypeID() || !CFEqual(team,CFSTR("HX7739G8FX"))) return false;
  constexpr char hex[]="0123456789abcdef";
  char text[41]{};
  const UInt8* bytes=CFDataGetBytePtr(hash);
  if (!bytes) return false;
  for (unsigned i=0;i<20;++i) {
    text[2*i]=hex[bytes[i]>>4]; text[2*i+1]=hex[bytes[i]&15];
  }
  return std::strcmp(text,expectedCdHash)==0;
}

using VerificationTask = std::packaged_task<VerifiedGuest()>;

void* work(void* owned) noexcept {
  std::unique_ptr<VerificationTask> task(static_cast<VerificationTask*>(owned));
  try {
    (*task)();
  } catch (...) {
    // A broken promise also refuses the one already scoped observation.
  }
  return nullptr;
}

bool start_detached(std::unique_ptr<VerificationTask> task) {
  pthread_attr_t options;
  if (pthread_attr_init(&options) != 0) return false;
  if (pthread_attr_setdetachstate(&options, PTHREAD_CREATE_DETACHED) != 0) {
    pthread_attr_destroy(&options);
    return false;
  }
  auto* owned = task.release();
  pthread_t thread;
  const int started = pthread_create(&thread, &options, work, owned);
  pthread_attr_destroy(&options);
  if (started == 0) return true;
  delete owned;
  return false;
}

// The detached worker receives no application state, pipes, signal capability,
// or Rust borrow. Its only product is a copied verification disposition.
bool authenticate_until(audit_token_t token, Clock::time_point deadline, Audit& audit) {
  auto gate = std::make_shared<ValidationGate>();
  auto task = std::make_unique<VerificationTask>([token, gate] {
    gate->worker_entered.store(true, std::memory_order_release);
#if defined(HEALTHMD_C1_PROOF_DELAY_LOOKUP)
    std::this_thread::sleep_for(900ms);
#endif
    auto pending = Authorization::pending;
    if (!gate->phase.compare_exchange_strong(pending, Authorization::lookup,
          std::memory_order_acq_rel)) return VerifiedGuest{};
    VerifiedGuest result;
    result.admitted = authenticate(token, *gate, result);
    return result;
  });
  auto response = task->get_future();
  if (!start_detached(std::move(task))) {
    gate->phase.store(Authorization::closed,std::memory_order_release);
    audit.auth_closed = 1;
    return false;
  }
  const auto ready = response.wait_until(deadline);
  const auto consumed = gate->phase.exchange(Authorization::closed, std::memory_order_acq_rel);
  audit.auth_closed = 1;
  audit.validator_entered = gate->worker_entered.load(std::memory_order_acquire);
  audit.lookup_claimed = consumed == Authorization::lookup;
  if (ready != std::future_status::ready) {
    audit.validation_timed_out = 1;
    return false;
  }
  const auto result = response.get();
  audit.guest_status = result.guest_status;
  audit.validity = result.validity;
  audit.signing_status = result.signing_status;
  return result.admitted && Clock::now() < deadline;
}

bool nonblocking(int fd) {
  int flags=::fcntl(fd,F_GETFL);
  return flags>=0 && ::fcntl(fd,F_SETFL,flags|O_NONBLOCK)==0;
}

bool exchange(Child& child, Pipe& input, Pipe& output, Pipe& error, Audit& audit,
              Clock::time_point deadline, std::string_view program, std::string& candidate, size_t expectedLength) {
  if (::fcntl(input.fd[1],F_SETNOSIGPIPE,1)!=0 || !nonblocking(input.fd[1]) ||
      !nonblocking(output.fd[0]) || !nonblocking(error.fd[0])) return false;
  char byte;
  auto readOutput=[&]() -> bool {
    char buffer[1024];
    ssize_t read=::read(output.fd[0],buffer,sizeof(buffer));
    if (read==0) output.close(0);
    if (read<0) return errno==EAGAIN || errno==EINTR;
    candidate.append(buffer,static_cast<size_t>(read));
    return candidate.size()<=expectedLength;
  };
  auto readError=[&]() -> bool {
    ssize_t read=::read(error.fd[0],&byte,1);
    if (read==0) { error.close(0); audit.child_stderr=0; }
    if (read>0) { audit.child_stderr=1; return false; }
    return read==0 || errno==EAGAIN || errno==EINTR;
  };
  while (Clock::now()<deadline) {
    if (input.fd[1]>=0) {
      ssize_t wrote=::write(input.fd[1],program.data()+audit.written,
                            program.size()-audit.written);
      if (wrote<0 && errno!=EAGAIN && errno!=EINTR) return false;
      if (wrote>0) audit.written+=static_cast<size_t>(wrote);
      if (audit.written==program.size()) input.close(1);
    }
    if (output.fd[0]>=0 && !readOutput()) return false;
    if (error.fd[0]>=0 && !readError()) return false;
    if (input.fd[1]<0 && output.fd[0]<0 && error.fd[0]<0) {
      int status=0;
      pid_t got=::waitpid(child.pid,&status,WNOHANG);
      if (got==child.pid) {
        child.pid=-1;
        audit.reaped=1;
        return WIFEXITED(status) && WEXITSTATUS(status)==0 && candidate.size()==expectedLength;
      }
      if (got<0 && errno!=EINTR) return false;
    }
    pollfd handles[]={{input.fd[1],POLLOUT,0},{output.fd[0],POLLIN,0},{error.fd[0],POLLIN,0}};
    if (::poll(handles,3,10)<0 && errno!=EINTR) return false;
  }
  return false;
}

int isolate_cwd(posix_spawn_file_actions_t* actions) {
  // The pinned Node image supports macOS 13.5+. The compatible entry was
  // deprecated at SDK 26 in favor of the symbol introduced in that OS.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  return posix_spawn_file_actions_addchdir_np(actions,"/");
#pragma clang diagnostic pop
}

int run(const unsigned char* expected, std::string_view program, Audit& audit, size_t expectedLength = expectedBytes) {
#if defined(HEALTHMD_C1_PROOF_DELAY_LOOKUP) || defined(HEALTHMD_C1_PROOF_STALL_VALIDATION)
  const auto deadline=Clock::now()+600ms;
#else
  const auto deadline=Clock::now()+3s;
#endif
  const auto helper=helperPath(audit);
  if (helper.empty()) return 1;
  Pipe input,output,error;
  SpawnActions setup;
  if (!input.open() || !output.open() || !error.open() ||
      posix_spawn_file_actions_init(&setup.actions)!=0 || posix_spawnattr_init(&setup.attributes)!=0 ||
      posix_spawn_file_actions_adddup2(&setup.actions,input.fd[0],STDIN_FILENO)!=0 ||
      posix_spawn_file_actions_adddup2(&setup.actions,output.fd[1],STDOUT_FILENO)!=0 ||
      posix_spawn_file_actions_adddup2(&setup.actions,error.fd[1],STDERR_FILENO)!=0 ||
      isolate_cwd(&setup.actions)!=0) return 1;
  auto flags=static_cast<short>(POSIX_SPAWN_START_SUSPENDED|POSIX_SPAWN_CLOEXEC_DEFAULT);
  if (posix_spawnattr_setflags(&setup.attributes,flags)!=0) return 1;
  Child child{audit};
  char label[]="healthmd-node", permissions[]="--permission", commonjs[]="--input-type=commonjs", dash[]="-";
  char* argv[]={label,permissions,commonjs,dash,nullptr};
  char* env[]={nullptr};
  if (posix_spawn(&child.pid,helper.c_str(),&setup.actions,&setup.attributes,argv,env)!=0) {
    child.pid=-1;
    audit.outcome="spawn";
    return 1;
  }
  audit.spawned=1;
  input.close(0); output.close(1); error.close(1);
  audit.outcome="suspended";
  if (!suspended(child.pid,audit)) return 1;
  audit.stopped=1;
  audit.outcome="token";
  audit_token_t token{};
  if (!acquire_token(child.pid, token, audit) || Clock::now()>=deadline) return 1;
  audit.outcome="authentication";
  if (!authenticate_until(token,deadline,audit) || !suspended(child.pid,audit) ||
      Clock::now()>=deadline) return 1;
  audit.authenticated=1;
  audit.outcome="resume";
  if (::kill(child.pid,SIGCONT)!=0) return 1;
  audit.resumed=1;
  audit.outcome="stream";
  std::string candidate;
  if (!exchange(child,input,output,error,audit,deadline,program,candidate,expectedLength)) return 1;
  if (std::memcmp(candidate.data(),expected,expectedLength)!=0) {
    audit.outcome="mismatch";
    return 1;
  }
  audit.outcome="match";
  return 0;
}
#if defined(HEALTHMD_C1_MCP_CATALOG_SHADOW) || defined(HEALTHMD_C1_MCP_RECORDS_SHADOW) || defined(HEALTHMD_C1_MCP_INITIALIZE_SHADOW) || defined(HEALTHMD_C1_MCP_ARTIFACTS_SHADOW) || defined(HEALTHMD_C1_MCP_READ_CHUNKS_SHADOW)
// A fixed-width ASCII hex literal carries data without injecting program text or arguments.
void appendHex(std::string& program, const unsigned char* bytes, size_t length) {
  constexpr char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < length; ++i) {
    program.push_back(hex[bytes[i] >> 4]);
    program.push_back(hex[bytes[i] & 0x0f]);
  }
}
#endif
} // namespace

#if defined(HEALTHMD_C1_MCP_READ_CHUNKS_SHADOW)
extern "C" void healthmd_c1_observe_installed_mcp_read_chunks(
    const unsigned char* frame, size_t frameLength,
    const unsigned char* page, size_t pageLength,
    const unsigned char* expected, size_t length) noexcept {
  const bool record = frameLength == 241 && pageLength == 590 && length == 740;
  const bool artifact = frameLength == 245 && pageLength == 811 && length == 961;
  if (frame == nullptr || page == nullptr || expected == nullptr || !(record || artifact)) return;
  Audit audit;
  try {
    std::string program(reinterpret_cast<const char*>(installedClosure), sizeof(installedClosure));
    program.append("\nobserveAgentDataReadChunkHex(\"");
    appendHex(program,frame,frameLength);
    program.append("\",\"");
    appendHex(program,page,pageLength);
    program.append("\");\n");
    (void)run(expected,program,audit,length);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#elif defined(HEALTHMD_C1_MCP_ARTIFACTS_SHADOW)
extern "C" void healthmd_c1_observe_installed_mcp_artifacts(
    const unsigned char* frame, size_t frameLength,
    const unsigned char* page, size_t pageLength,
    const unsigned char* expected, size_t length) noexcept {
  if (frame == nullptr || frameLength != artifactsFrameBytes ||
      page == nullptr || pageLength != artifactsPageBytes ||
      expected == nullptr || length != expectedBytes) return;
  Audit audit;
  try {
    std::string program(reinterpret_cast<const char*>(installedClosure), sizeof(installedClosure));
    program.append("\nobserveAgentDataArtifactsHex(\"");
    appendHex(program,frame,frameLength);
    program.append("\",\"");
    appendHex(program,page,pageLength);
    program.append("\");\n");
    (void)run(expected,program,audit);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#elif defined(HEALTHMD_C1_MCP_RECORDS_SHADOW)
extern "C" void healthmd_c1_observe_installed_mcp_records(
    const unsigned char* frame, size_t frameLength,
    const unsigned char* page, size_t pageLength,
    const unsigned char* expected, size_t length) noexcept {
  if (frame == nullptr || frameLength != recordsFrameBytes ||
      page == nullptr || pageLength != recordsPageBytes ||
      expected == nullptr || length != expectedBytes) return;
  Audit audit;
  try {
    std::string program(reinterpret_cast<const char*>(installedClosure), sizeof(installedClosure));
    program.append("\nobserveAgentDataRecordsHex(\"");
    appendHex(program,frame,frameLength);
    program.append("\",\"");
    appendHex(program,page,pageLength);
    program.append("\");\n");
    (void)run(expected,program,audit);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#elif defined(HEALTHMD_C1_MCP_CATALOG_SHADOW)
extern "C" void healthmd_c1_observe_installed_mcp_catalog(
    const unsigned char* frame, size_t frameLength,
    const unsigned char* page, size_t pageLength,
    const unsigned char* expected, size_t length) noexcept {
  if (frame == nullptr || frameLength != catalogFrameBytes ||
      page == nullptr || pageLength != catalogPageBytes ||
      expected == nullptr || length != expectedBytes) return;
  Audit audit;
  try {
    std::string program(reinterpret_cast<const char*>(installedClosure), sizeof(installedClosure));
    program.append("\nobserveAgentDataCatalogHex(\"");
    appendHex(program,frame,frameLength);
    program.append("\",\"");
    appendHex(program,page,pageLength);
    program.append("\");\n");
    (void)run(expected,program,audit);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#elif defined(HEALTHMD_C1_MCP_INITIALIZE_SHADOW)
extern "C" void healthmd_c1_observe_installed_mcp_initialize(
    const unsigned char* frame, size_t frameLength,
    const unsigned char* expected, size_t length) noexcept {
  if (frame == nullptr || frameLength != initializeFrameBytes ||
      expected == nullptr || length != expectedBytes) return;
  Audit audit;
  try {
    std::string program(reinterpret_cast<const char*>(installedClosure), sizeof(installedClosure));
    program.append("\nobserveAgentDataInitializeHex(\"");
    appendHex(program,frame,frameLength);
    program.append("\");\n");
    (void)run(expected,program,audit);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#else
#if defined(HEALTHMD_C1_QUERY_CATALOG_SHADOW)
extern "C" void healthmd_c1_observe_installed_query_catalog(const unsigned char* expected, size_t length) noexcept
#else
extern "C" void healthmd_c1_observe_installed_schema(const unsigned char* expected, size_t length) noexcept
#endif
{
  if (expected == nullptr || length != expectedBytes) return;
  Audit audit;
  try {
    (void)run(expected,{reinterpret_cast<const char*>(installedClosure),sizeof(installedClosure)},audit);
  } catch (...) {
    audit.outcome="unavailable";
  }
}
#endif
