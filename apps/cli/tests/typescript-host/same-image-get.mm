#include "same-image-get.h"
#if !defined(__APPLE__)
#error "First same-image GET conformance process host is macOS-only."
#endif
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <spawn.h>
#include <fcntl.h>
#include <poll.h>
#include <unistd.h>
#include <signal.h>
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstring>
#include <mutex>
#include <string>
#include <utility>
extern char** environ;

namespace healthmd_conformance {
namespace {
using Clock=std::chrono::steady_clock;
std::timed_mutex process_gate;
struct Fd {
  int value=-1;
  Fd()=default;
  explicit Fd(int fd):value(fd) {}
  Fd(const Fd&)=delete;
  Fd& operator=(const Fd&)=delete;
  ~Fd(){reset();}
  void reset(){if(value>=0){::close(value);value=-1;}}
};
bool imagePath(pid_t pid,std::string& result) {
  std::array<char,PROC_PIDPATHINFO_MAXSIZE> bytes{};
  const int n=proc_pidpath(pid,bytes.data(),static_cast<uint32_t>(bytes.size()));
  if(n<=0)return false;
  const auto length=strnlen(bytes.data(),bytes.size());
  if(length==0||length==bytes.size())return false;
  result.assign(bytes.data(),length);return true;
}
bool processInfo(pid_t pid,proc_bsdinfo& info) {
  return proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,sizeof(info))==static_cast<int>(sizeof(info))&&info.pbi_pid==static_cast<uint32_t>(pid);
}
bool sameStart(const proc_bsdinfo& a,const proc_bsdinfo& b) {
  return a.pbi_pid==b.pbi_pid&&a.pbi_start_tvsec==b.pbi_start_tvsec&&a.pbi_start_tvusec==b.pbi_start_tvusec;
}
bool regularImage(const std::string& path,Fd& fd,struct stat& info) {
  // Follow symlink/hardlink aliases like incumbent same-file; O_NONBLOCK avoids FIFO blocking.
  fd.value=::open(path.c_str(),O_RDONLY|O_CLOEXEC|O_NONBLOCK);
  return fd.value>=0&&::fstat(fd.value,&info)==0&&S_ISREG(info.st_mode);
}
bool sameFile(const struct stat& a,const struct stat& b) {return a.st_dev==b.st_dev&&a.st_ino==b.st_ino;}
bool pipePair(Fd& read_end,Fd& write_end) {
  int values[2];if(::pipe(values)!=0)return false;
  read_end.value=values[0];write_end.value=values[1];
  for(Fd* fd:{&read_end,&write_end}) {
    if(fd->value<3) {
      const int next=::fcntl(fd->value,F_DUPFD_CLOEXEC,3);
      if(next<0)return false;
      ::close(fd->value);fd->value=next;
    }
    if(::fcntl(fd->value,F_SETFD,FD_CLOEXEC)<0)return false;
  }
  return true;
}
bool nonblocking(int fd) {
  const int flags=::fcntl(fd,F_GETFL);
  return flags>=0&&::fcntl(fd,F_SETFL,flags|O_NONBLOCK)==0;
}
struct SpawnConfig {
  posix_spawn_file_actions_t actions{};
  posix_spawnattr_t attributes{};
  bool actions_ready=false,attributes_ready=false;
  ~SpawnConfig(){if(actions_ready)posix_spawn_file_actions_destroy(&actions);if(attributes_ready)posix_spawnattr_destroy(&attributes);}
};
struct Child {
  pid_t pid=-1;
  SameImageGetStats& stats;
  bool reaped=false;
  void finish(int status) {
    reaped=true;++stats.reaped;
    stats.child_exit=WIFEXITED(status)?WEXITSTATUS(status):WIFSIGNALED(status)?128+WTERMSIG(status):-1;
  }
  bool pollExit() {
    if(reaped)return true;
    int status=0;pid_t result;
    do{result=::waitpid(pid,&status,WNOHANG);}while(result<0&&errno==EINTR);
    if(result==pid){finish(status);return true;}
    if(result<0&&errno==ECHILD)pid=-1; // Lost ownership: never signal a potentially reused PID.
    return result==0;
  }
  ~Child(){
    if(pid>0&&!reaped){
      // Check for an already exited/reaped child before signaling. ECHILD must
      // invalidate PID ownership rather than signaling a possibly reused number.
      (void)pollExit();
      if(reaped||pid<=0)return;
      ::kill(pid,SIGKILL);
      int status=0;pid_t result;
      // Mandatory owned-child reap may exceed the I/O deadline during OS stalls;
      // this is not a hard wallclock return guarantee or parent-death containment.
      do{result=::waitpid(pid,&status,0);}while(result<0&&errno==EINTR);
      if(result==pid)finish(status);
      else if(result<0&&errno==ECHILD)pid=-1;
    }
  }
};
bool stopped(Clock::time_point end,const std::atomic_bool* canceled) {
  return Clock::now()>=end||(canceled&&canceled->load(std::memory_order_acquire));
}
bool defaultChildDisposition() {
  struct sigaction action{};
  return ::sigaction(SIGCHLD,nullptr,&action)==0&&action.sa_handler==SIG_DFL&&
         (action.sa_flags&SA_NOCLDWAIT)==0;
}
}
bool parentIsSameExecutable() noexcept {
  try {
    const pid_t self=::getpid(),parent=::getppid();if(parent<=1)return false;
    proc_bsdinfo self_before{},parent_before{},self_after{},parent_after{};
    if(!processInfo(self,self_before)||!processInfo(parent,parent_before)||self_before.pbi_ppid!=static_cast<uint32_t>(parent))return false;
    std::string self_path,parent_path;
    if(!imagePath(self,self_path)||!imagePath(parent,parent_path))return false;
    Fd self_fd,parent_fd;struct stat self_file{},parent_file{};
    if(!regularImage(self_path,self_fd,self_file)||!regularImage(parent_path,parent_fd,parent_file)||!sameFile(self_file,parent_file))return false;
    if(::getppid()!=parent||!processInfo(self,self_after)||!processInfo(parent,parent_after)||
       !sameStart(self_before,self_after)||!sameStart(parent_before,parent_after)||self_after.pbi_ppid!=static_cast<uint32_t>(parent))return false;
    std::string checked_self,checked_parent;
    if(!imagePath(self,checked_self)||!imagePath(parent,checked_parent))return false;
    Fd self_check,parent_check;struct stat self_checked{},parent_checked{};
    if(!regularImage(checked_self,self_check,self_checked)||!regularImage(checked_parent,parent_check,parent_checked)||
       !sameFile(self_file,self_checked)||!sameFile(parent_file,parent_checked))return false;
    proc_bsdinfo final_parent{};
    return ::getppid()==parent&&processInfo(parent,final_parent)&&sameStart(parent_before,final_parent);
  }catch(...){return false;}
}
int runHelperGetChild(int argc,char** argv,const std::function<HelperGetReply()>& reader) noexcept {
  try {
    if(argc!=2||argv==nullptr||argv[1]==nullptr||std::strcmp(argv[1],kCredentialHelperArgument)!=0||!parentIsSameExecutable())return 1;
    std::string input;std::array<char,8192> buffer{};
    for(;;){
      const auto maximum=std::min(buffer.size(),kHelperFrameLimit+1-input.size());
      ssize_t n=::read(STDIN_FILENO,buffer.data(),maximum);
      if(n<0){if(errno==EINTR)continue;return 1;}
      if(n==0)break;
      input.append(buffer.data(),static_cast<std::size_t>(n));if(input.size()>kHelperFrameLimit)return 1;
    }
    if(!admitHelperGetRequest(input)||!reader)return 1;
    const auto response=encodeHelperGetReply(reader());if(!response||response->size()>kHelperFrameLimit)return 1;
    if(::fcntl(STDOUT_FILENO,F_SETNOSIGPIPE,1)<0)return 1;
    std::size_t offset=0;
    while(offset<response->size()){
      const ssize_t n=::write(STDOUT_FILENO,response->data()+offset,response->size()-offset);
      if(n<0){if(errno==EINTR)continue;return 1;}if(n==0)return 1;offset+=static_cast<std::size_t>(n);
    }
    return 0;
  }catch(...){return 1;}
}
HelperGetReply superviseSameImageGet(SameImageGetStats& stats,std::chrono::milliseconds budget,const std::atomic_bool* canceled) noexcept {
  stats={};
  try {
    if(budget<=std::chrono::milliseconds::zero())return {};
    budget=std::min(budget,std::chrono::milliseconds(10000));
    const auto end=Clock::now()+budget;
    std::unique_lock<std::timed_mutex> gate(process_gate,std::defer_lock);
    while(!gate.owns_lock()){
      if(stopped(end,canceled))return {};
      gate.try_lock_for(std::chrono::milliseconds(5));
    }
    if(stopped(end,canceled))return {};
    std::string executable;if(!imagePath(::getpid(),executable))return {};
    Fd image;struct stat image_info{};if(!regularImage(executable,image,image_info))return {};
    Fd child_input,parent_input,parent_output,child_output;
    if(!pipePair(child_input,parent_input)||!pipePair(parent_output,child_output)||
       !nonblocking(parent_input.value)||!nonblocking(parent_output.value)||::fcntl(parent_input.value,F_SETNOSIGPIPE,1)<0)return {};
    SpawnConfig spawn;
    if(posix_spawn_file_actions_init(&spawn.actions)!=0)return {};spawn.actions_ready=true;
    if(posix_spawnattr_init(&spawn.attributes)!=0)return {};spawn.attributes_ready=true;
    if(posix_spawn_file_actions_adddup2(&spawn.actions,child_input.value,STDIN_FILENO)!=0||
       posix_spawn_file_actions_adddup2(&spawn.actions,child_output.value,STDOUT_FILENO)!=0||
       posix_spawn_file_actions_addopen(&spawn.actions,STDERR_FILENO,"/dev/null",O_WRONLY,0)!=0||
       posix_spawn_file_actions_addclose(&spawn.actions,child_input.value)!=0||
       posix_spawn_file_actions_addclose(&spawn.actions,child_output.value)!=0||
       posix_spawn_file_actions_addclose(&spawn.actions,parent_input.value)!=0||
       posix_spawn_file_actions_addclose(&spawn.actions,parent_output.value)!=0)return {};
    sigset_t mask;sigemptyset(&mask);
    if(posix_spawnattr_setsigmask(&spawn.attributes,&mask)!=0||
       posix_spawnattr_setflags(&spawn.attributes,POSIX_SPAWN_CLOEXEC_DEFAULT|POSIX_SPAWN_SETSIGMASK)!=0)return {};
    std::vector<std::string> environment;
    for(char** entry=environ;entry&&*entry;++entry){
      std::string_view value(*entry);
      if(value.starts_with("RUST_BACKTRACE=")||value.starts_with("RUST_LOG="))continue;
      environment.emplace_back(value);
    }
    std::vector<char*> env;for(auto& value:environment)env.push_back(value.data());env.push_back(nullptr);
    std::array<char*,3> arguments{executable.data(),const_cast<char*>(kCredentialHelperArgument),nullptr};
    if(stopped(end,canceled))return {};
    // Reopen current path immediately before spawn and retain native image identities.
    Fd checked;struct stat checked_info{};
    if(!regularImage(executable,checked,checked_info)||!sameFile(image_info,checked_info))return {};
    // Query only; never overwrite a host's global signal policy. This admission
    // check assumes the closed host has no independent reaper or concurrent
    // signal-disposition changes. It is not atomic exclusive process ownership.
    if(!defaultChildDisposition()||stopped(end,canceled))return {};
    pid_t pid=-1;
    const int launched=posix_spawn(&pid,executable.c_str(),&spawn.actions,&spawn.attributes,arguments.data(),env.data());
    if(launched!=0)return {};
    ++stats.spawned;Child child{pid,stats};child_input.reset();child_output.reset();
    std::size_t written=0;bool eof=false;std::string output;std::array<char,8192> bytes{};
    for(;;){
      if(stopped(end,canceled))return {};
      if(!child.pollExit())return {};
      if(child.reaped&&eof){
        if(!stats.request_dispatched||stats.child_exit!=0)return {};
        auto decoded=decodeHelperGetReply(output);
        if(!decoded||stopped(end,canceled))return {};
        return std::move(*decoded);
      }
      std::array<pollfd,2> fds{{{parent_input.value,POLLOUT,0},{parent_output.value,POLLIN,0}}};
      const auto remaining=std::chrono::duration_cast<std::chrono::milliseconds>(end-Clock::now()).count();
      const int timeout=static_cast<int>(std::max<std::int64_t>(0,std::min<std::int64_t>(20,remaining)));
      const int polled=::poll(fds.data(),fds.size(),timeout);
      if(polled<0){if(errno==EINTR)continue;return {};}
      if(parent_input.value>=0&&(fds[0].revents&(POLLOUT|POLLHUP|POLLERR))){
        const ssize_t n=::write(parent_input.value,kHelperGetRequest.data()+written,kHelperGetRequest.size()-written);
        if(n<0){if(errno!=EINTR&&errno!=EAGAIN)return {};}
        else written+=static_cast<std::size_t>(n);
        if(written==kHelperGetRequest.size()){stats.request_dispatched=true;parent_input.reset();}
      }
      if(parent_output.value>=0&&(fds[1].revents&(POLLIN|POLLHUP|POLLERR))){
        for(;;){
          const auto maximum=std::min(bytes.size(),kHelperFrameLimit+1-output.size());
          const ssize_t n=::read(parent_output.value,bytes.data(),maximum);
          if(n<0){if(errno==EINTR)continue;if(errno==EAGAIN)break;return {};}
          if(n==0){eof=true;parent_output.reset();break;}
          output.append(bytes.data(),static_cast<std::size_t>(n));if(output.size()>kHelperFrameLimit)return {};
        }
      }
    }
  }catch(...){return {};}
}
} // namespace healthmd_conformance
