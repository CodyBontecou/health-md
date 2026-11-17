// Pre-cancel and timeout conformance probe. No OS store, Node, network or SDK reader.
#include "same-image-get.h"
#if !defined(HEALTHMD_GET_TIMEOUT_STATE_PATH)
#error "Compile with one fixed absolute path inside a new owned 0700 directory."
#endif
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace healthmd_conformance;
namespace {
constexpr char kStatePath[]=HEALTHMD_GET_TIMEOUT_STATE_PATH;
static_assert(kStatePath[0]=='/',"The probe path must be an absolute compile-time constant.");
constexpr char kEntered[]="authenticated-native-callback-entered\n";
constexpr char kSuccess[]="SYNTHETIC-NATIVE-GATE-REUSABLE";
unsigned checks=0;
void check(bool okay,const char* fixed_label) {
  ++checks;if(!okay)throw std::runtime_error(fixed_label);
}
struct Fd {
  int value=-1;
  explicit Fd(int fd=-1):value(fd){}
  ~Fd(){if(value>=0)::close(value);}
  Fd(const Fd&)=delete;Fd& operator=(const Fd&)=delete;
};
std::string directory() {const std::string path(kStatePath);return path.substr(0,path.rfind('/'));}
std::string leaf() {const std::string path(kStatePath);return path.substr(path.rfind('/')+1);}
int openDirectory() {
  const auto parent=directory();const auto name=leaf();
  if(parent.empty()||name.empty()||name=="."||name=="..")return -1;
  const int fd=::open(parent.c_str(),O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
  if(fd<0)return -1;
  struct stat info{};
  if(::fstat(fd,&info)!=0||!S_ISDIR(info.st_mode)||info.st_uid!=::getuid()||(info.st_mode&0777)!=0700){::close(fd);return -1;}
  return fd;
}
bool validState(int fd,struct stat* result=nullptr) {
  struct stat info{};
  if(::fstat(fd,&info)!=0||!S_ISREG(info.st_mode)||info.st_uid!=::getuid()||
     (info.st_mode&0777)!=0600||info.st_size!=static_cast<off_t>(sizeof(kEntered)-1))return false;
  char bytes[sizeof(kEntered)]{};std::size_t offset=0;
  while(offset<sizeof(kEntered)-1){
    const auto count=::read(fd,bytes+offset,sizeof(kEntered)-1-offset);
    if(count<0&&errno==EINTR)continue;
    if(count<=0)return false;
    offset+=static_cast<std::size_t>(count);
  }
  if(std::memcmp(bytes,kEntered,sizeof(kEntered)-1)!=0)return false;
  if(result)*result=info;
  return true;
}
HelperGetReply success() {
  return {HelperGetKind::value,std::vector<std::uint8_t>(kSuccess,kSuccess+sizeof(kSuccess)-1)};
}
HelperGetReply fixedBlockingCallback() {
  // Called only AFTER actual same-image authentication, EOF and GET-codec admission.
  // The one fixed private marker is test phase state, never a runtime selector.
  Fd parent(openDirectory());if(parent.value<0)return {};
  const auto name=leaf();
  Fd created(::openat(parent.value,name.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600));
  if(created.value>=0){
    std::size_t offset=0;
    while(offset<sizeof(kEntered)-1){
      const auto count=::write(created.value,kEntered+offset,sizeof(kEntered)-1-offset);
      if(count<0&&errno==EINTR)continue;
      if(count<=0)return {};
      offset+=static_cast<std::size_t>(count);
    }
    // Never complete a finite sleep before a delayed parent gets scheduled.
    // Even an unexpected SIGCONT leaves this callback blocked until SIGKILL.
    ::raise(SIGSTOP);
    for(;;)::pause();
  }
  if(errno!=EEXIST)return {};
  Fd existing(::openat(parent.value,name.c_str(),O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOFOLLOW));
  if(existing.value<0||!validState(existing.value))return {};
  return success();
}
struct OwnedMarker {
  Fd parent;
  struct stat identity{};
  bool owned=false;
  OwnedMarker():parent(openDirectory()){
    check(parent.value>=0,"probe requires a fresh owned 0700 directory");
    struct stat info{};
    check(::fstatat(parent.value,leaf().c_str(),&info,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,
          "probe refuses any preexisting marker");
  }
  void capture(){
    Fd marker(::openat(parent.value,leaf().c_str(),O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOFOLLOW));
    check(marker.value>=0&&validState(marker.value,&identity),"authenticated child entered blocking callback");
    owned=true;
  }
  bool remove(){
    if(!owned)return true;
    struct stat now{};
    if(::fstatat(parent.value,leaf().c_str(),&now,AT_SYMLINK_NOFOLLOW)!=0||!S_ISREG(now.st_mode)||
       now.st_dev!=identity.st_dev||now.st_ino!=identity.st_ino||now.st_uid!=::getuid())return false;
    if(::unlinkat(parent.value,leaf().c_str(),0)!=0)return false;
    owned=false;return true;
  }
  ~OwnedMarker(){(void)remove();}
};
void preCanceledBeforeMarker() {
  Fd parent(openDirectory());
  check(parent.value>=0,"pre-cancel requires a fresh owned directory");
  struct stat missing{};
  check(::fstatat(parent.value,leaf().c_str(),&missing,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,
        "pre-cancel starts without a marker");
  std::atomic_bool canceled{true};
  SameImageGetStats stats;
  const auto reply=superviseSameImageGet(stats,std::chrono::seconds(10),&canceled);
  check(reply.kind==HelperGetKind::native_failure&&reply.bytes.empty(),"pre-cancel produces fixed native failure");
  check(stats.spawned==0&&stats.reaped==0&&!stats.request_dispatched&&stats.child_exit==-1,
        "pre-cancel has no child or dispatch");
  check(canceled.load(std::memory_order_acquire),"pre-cancel leaves caller cancellation set");
  check(::fstatat(parent.value,leaf().c_str(),&missing,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,
        "pre-cancel never enters marker callback");
}
void timeoutThenReusableGate() {
  OwnedMarker marker;
  SameImageGetStats timed_out;
  const auto started=std::chrono::steady_clock::now();
  const auto reply=superviseSameImageGet(timed_out,std::chrono::milliseconds(500));
  const auto elapsed=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-started).count();
  marker.capture();
  check(reply.kind==HelperGetKind::native_failure&&reply.bytes.empty(),"timeout produces fixed native failure");
  check(timed_out.spawned==1&&timed_out.reaped==1&&timed_out.request_dispatched,
        "timeout dispatched and reaped exactly one owned child");
  check(timed_out.child_exit==128+SIGKILL,"blocking child terminated by owned SIGKILL");
  // This is an observation only. Kernel spawn/reap can exceed the operation
  // deadline; there is intentionally no fake hard wallclock return assertion.
  std::printf("timeout probe: budget_ms=500 observed_ms=%lld spawned=1 reaped=1 signal=SIGKILL\n",
              static_cast<long long>(elapsed));
  SameImageGetStats recovered;
  const auto after=superviseSameImageGet(recovered,std::chrono::seconds(2));
  check(after.kind==HelperGetKind::value&&after.bytes==success().bytes,"gate supports successful GET after timeout");
  check(recovered.spawned==1&&recovered.reaped==1&&recovered.request_dispatched&&recovered.child_exit==0,
        "recovered GET dispatch and reap exact");
  check(marker.remove(),"remove only owned marker after both children ended");
  struct stat missing{};
  check(::fstatat(marker.parent.value,leaf().c_str(),&missing,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,
        "owned marker cleanup verified");
}
}
int main(int argc,char** argv) {
  if(argc>=2&&std::strcmp(argv[1],kCredentialHelperArgument)==0)return runHelperGetChild(argc,argv,fixedBlockingCallback);
  try {
    check(argc==1,"timeout probe has no runtime fixture selectors");
    preCanceledBeforeMarker();
    timeoutThenReusableGate();
    std::printf("same-image-get-timeout: %u checks passed; one pre-canceled request and two synthetic GET calls only\n",checks);
    return 0;
  }catch(const std::exception& error){
    std::fprintf(stderr,"same-image GET timeout conformance failed: %s\n",error.what());return 1;
  }
}
