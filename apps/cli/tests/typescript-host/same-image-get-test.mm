#include "same-image-get.h"
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>

using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool okay,const char* label) {
  ++checks;
  if(!okay){std::fprintf(stderr,"same-image GET conformance failed: %s\n",label);std::exit(1);}
}
HelperGetReply nativeFixture() {
  // Fixed native callback, UTF8 control/Unicode payload; no OS store/SDK/identity work.
  constexpr char value[]="SYNTHETIC-NOT-A-CREDENTIAL-\"-é-😀-\n";
  return {HelperGetKind::value,std::vector<std::uint8_t>(value,value+sizeof(value)-1)};
}
std::string executable() {
  char path[PROC_PIDPATHINFO_MAXSIZE]{};
  check(proc_pidpath(getpid(),path,sizeof(path))>0,"current test image path");return path;
}
void noopChildSignal(int) {}
bool sameAction(const struct sigaction& first,const struct sigaction& second) {
  if(first.sa_handler!=second.sa_handler||first.sa_flags!=second.sa_flags)return false;
  for(int signal=1;signal<NSIG;++signal) {
    if(sigismember(&first.sa_mask,signal)!=sigismember(&second.sa_mask,signal))return false;
  }
  return true;
}
void dispositionRejections() {
  for(unsigned kind=0;kind<3;++kind) {
    struct sigaction saved{},desired{},installed{},after{},restored{};
    check(sigaction(SIGCHLD,nullptr,&saved)==0,"capture test signal policy");
    sigemptyset(&desired.sa_mask);
    desired.sa_handler=kind==0?SIG_IGN:kind==1?SIG_DFL:noopChildSignal;
    desired.sa_flags=kind==1?SA_NOCLDWAIT:0;
    check(sigaction(SIGCHLD,&desired,nullptr)==0&&sigaction(SIGCHLD,nullptr,&installed)==0,
          "install isolated signal policy");
    SameImageGetStats stats;
    const auto reply=superviseSameImageGet(stats);
    const bool observed=sigaction(SIGCHLD,nullptr,&after)==0;
    // Restore before assertions so even a boundary failure leaves no changed
    // policy while the test is reporting it. No actual credential API is used.
    const bool reset=sigaction(SIGCHLD,&saved,nullptr)==0&&sigaction(SIGCHLD,nullptr,&restored)==0;
    check(reset&&sameAction(saved,restored),"isolated test signal policy restored");
    check(observed&&sameAction(installed,after),"supervisor never mutates global signal policy");
    check(reply.kind==HelperGetKind::native_failure&&reply.bytes.empty(),"unsafe child policy fails closed");
    check(stats.spawned==0&&stats.reaped==0&&!stats.request_dispatched&&stats.child_exit==-1,
          "unsafe child policy rejects before spawn or GET");
  }
}
void rejected(const std::string& path,bool extra) {
  int output[2],error[2];check(pipe(output)==0&&pipe(error)==0,"owned test pipes");
  const pid_t child=fork();check(child>=0,"owned test fork");
  if(child==0){
    close(output[0]);close(error[0]);
    const int input=open("/dev/null",O_RDONLY);
    if(input<0||dup2(input,STDIN_FILENO)<0||dup2(output[1],STDOUT_FILENO)<0||dup2(error[1],STDERR_FILENO)<0)_exit(120);
    close(input);close(output[1]);close(error[1]);
    if(extra)execl(path.c_str(),path.c_str(),kCredentialHelperArgument,"--account=wrong",nullptr);
    else execl(path.c_str(),path.c_str(),kCredentialHelperArgument,nullptr);
    _exit(121);
  }
  close(output[1]);close(error[1]);
  char byte;const ssize_t out=read(output[0],&byte,1),err=read(error[0],&byte,1);
  close(output[0]);close(error[0]);int status=0;pid_t waited;
  do{waited=waitpid(child,&status,0);}while(waited<0&&errno==EINTR);
  check(waited==child&&WIFEXITED(status)&&WEXITSTATUS(status)==1,"private child rejects invocation");
  check(out==0&&err==0,"rejection emits no frame or diagnostic");
}
}
int main(int argc,char** argv) {
  if(argc>=2&&std::strcmp(argv[1],kCredentialHelperArgument)==0)return runHelperGetChild(argc,argv,nativeFixture);
  check(argc==1,"standalone test takes no runtime selectors");
  SameImageGetStats stats;
  const auto reply=superviseSameImageGet(stats);
  check(reply.kind==HelperGetKind::value&&reply.bytes==nativeFixture().bytes,"actual same-image GET roundtrip");
  check(stats.spawned==1&&stats.reaped==1&&stats.child_exit==0&&stats.request_dispatched,"owned child dispatched and reaped");
  dispositionRejections();
  // The original default disposition still permits the same fixed GET afterward.
  SameImageGetStats after_guard;
  const auto second=superviseSameImageGet(after_guard);
  check(second.kind==HelperGetKind::value&&second.bytes==nativeFixture().bytes&&
        after_guard.spawned==1&&after_guard.reaped==1&&after_guard.child_exit==0,
        "default GET remains usable after signal guards");
  const auto own=executable();rejected(own,true);
  char directory[]="/tmp/healthmd-same-image-get-XXXXXX";
  check(mkdtemp(directory)!=nullptr,"owned copied-image test directory");
  const auto copy=std::filesystem::path(directory)/"copied-image";
  std::filesystem::copy_file(own,copy);check(chmod(copy.c_str(),0700)==0,"owned copied test executable");
  rejected(copy.string(),false);
  std::filesystem::remove(copy);std::filesystem::remove(directory);
  std::printf("same-image-get: %u first-slice checks passed; synthetic native callback only\n",checks);
}
