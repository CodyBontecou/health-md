// Synthetic child-entry framing only. No Node, credentials, SDK or test selector.
#include "same-image-get.h"
#include <simdjson.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/wait.h>
#include <spawn.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <unistd.h>
#include <array>
#include <chrono>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <optional>
#include <string>

extern char** environ;
using namespace healthmd_conformance;
namespace {
using Clock=std::chrono::steady_clock;
constexpr int callbackDescriptor=198;
unsigned cases=0,checks=0;
struct CheckFailure {const char* label;};
void check(bool value,const char* label) {
  ++checks;
  if(!value)throw CheckFailure{label};
}
struct Fd {
  int value=-1;
  ~Fd(){reset();}
  void reset(){if(value>=0){::close(value);value=-1;}}
};
struct Child {
  pid_t pid=-1;
  Fd input,output,error,callbacks;
  ~Child(){
    if(pid<=0)return;
    // Only an owned unreaped child can be signaled. Cleanup itself uses a
    // bounded nonblocking reap loop; it does not install a process-wide reaper.
    int status=0;const auto first=::waitpid(pid,&status,WNOHANG);
    if(first==pid||(first<0&&errno==ECHILD)){pid=-1;return;}
    ::kill(pid,SIGKILL);
    const auto until=Clock::now()+std::chrono::seconds(2);
    while(Clock::now()<until){
      const auto result=::waitpid(pid,&status,WNOHANG);
      if(result==pid||(result<0&&errno==ECHILD)){pid=-1;return;}
      ::poll(nullptr,0,5);
    }
    std::fputs("helper child framing failed: owned child cleanup deadline\n",stderr);
    std::_Exit(1);
  }
};
void pipe(std::array<int,2>& descriptors) {
  check(::pipe(descriptors.data())==0,"owned pipe");
  for(const int descriptor:descriptors)check(::fcntl(descriptor,F_SETFD,FD_CLOEXEC)==0,"pipe closes by default");
}
void nonblocking(int descriptor) {
  const auto flags=::fcntl(descriptor,F_GETFL);
  check(flags>=0&&::fcntl(descriptor,F_SETFL,flags|O_NONBLOCK)==0,"nonblocking owned endpoint");
}
std::string executable() {
  char path[PROC_PIDPATHINFO_MAXSIZE]{};
  check(::proc_pidpath(::getpid(),path,sizeof(path))>0,"own executable identity");
  return path;
}
void spawn(Child& child) {
  std::array<int,2> input,output,error,events;
  pipe(input);pipe(output);pipe(error);pipe(events);
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  check(::posix_spawn_file_actions_init(&actions)==0&&::posix_spawnattr_init(&attributes)==0,"spawn controls");
  check(::posix_spawnattr_setflags(&attributes,POSIX_SPAWN_CLOEXEC_DEFAULT)==0,"child closed descriptor default");
  for(const auto pair:std::array<std::array<int,2>,4>{{{input[0],STDIN_FILENO},{output[1],STDOUT_FILENO},{error[1],STDERR_FILENO},{events[1],callbackDescriptor}}}) {
    check(::posix_spawn_file_actions_adddup2(&actions,pair[0],pair[1])==0,"explicit owned descriptor action");
  }
  const std::string image=executable();
  char* const arguments[]={const_cast<char*>(image.c_str()),const_cast<char*>(kCredentialHelperArgument),nullptr};
  pid_t spawned=-1;
  const auto result=::posix_spawn(&spawned,image.c_str(),&actions,&attributes,arguments,environ);
  if(result==0)child.pid=spawned;
  ::posix_spawn_file_actions_destroy(&actions);::posix_spawnattr_destroy(&attributes);
  ::close(input[0]);::close(output[1]);::close(error[1]);::close(events[1]);
  child.input.value=input[1];child.output.value=output[0];child.error.value=error[0];child.callbacks.value=events[0];
  check(result==0&&child.pid>0,"spawn same opened image");
  check(::fcntl(child.input.value,F_SETNOSIGPIPE,1)==0,"owned write endpoint SIGPIPE guard");
  nonblocking(child.input.value);nonblocking(child.output.value);nonblocking(child.error.value);nonblocking(child.callbacks.value);
}
void drain(Fd& descriptor,std::string& bytes,std::size_t maximum) {
  if(descriptor.value<0)return;
  std::array<char,8192> buffer{};
  const auto count=::read(descriptor.value,buffer.data(),buffer.size());
  if(count>0){check(static_cast<std::size_t>(count)<=maximum-bytes.size(),"bounded child output");bytes.append(buffer.data(),static_cast<std::size_t>(count));}
  else if(count==0)descriptor.reset();
  else check(errno==EAGAIN||errno==EWOULDBLOCK||errno==EINTR,"owned pipe read");
}
struct Result {int exit=-1;std::string output,error,callbacks;bool checked_before_eof=false;};
Result runFrame(std::string_view frame,std::chrono::milliseconds holdEof={}) {
  Child child;spawn(child);Result result;std::size_t sent=0;bool exited=false;
  std::optional<Clock::time_point> eofAfter;
  const auto deadline=Clock::now()+std::chrono::seconds(5);
  while(Clock::now()<deadline){
    if(child.input.value>=0){
      if(sent==frame.size()) {
        if(!eofAfter)eofAfter=Clock::now()+holdEof;
        if(Clock::now()>=*eofAfter)child.input.reset();
      }
      else {
        const auto count=::write(child.input.value,frame.data()+sent,frame.size()-sent);
        if(count>0)sent+=static_cast<std::size_t>(count);
        else if(count<0&&errno==EPIPE)child.input.reset();
        else check(count<0&&(errno==EAGAIN||errno==EWOULDBLOCK||errno==EINTR),"owned request write");
      }
    }
    drain(child.output,result.output,kHelperFrameLimit+1);drain(child.error,result.error,1024);drain(child.callbacks,result.callbacks,16);
    if(!exited){
      int status=0;const auto waited=::waitpid(child.pid,&status,WNOHANG);
      if(waited==child.pid){check(WIFEXITED(status),"child has ordinary exit");result.exit=WEXITSTATUS(status);exited=true;child.pid=-1;}
      else check(waited==0||(waited<0&&errno==EINTR),"owned child reap");
    }
    if(child.input.value>=0&&eofAfter) {
      check(!exited&&result.output.empty()&&result.error.empty()&&result.callbacks.empty(),"no callback or frame before EOF");
      result.checked_before_eof=true;
    }
    if(exited&&child.output.value<0&&child.error.value<0&&child.callbacks.value<0)return result;
    ::poll(nullptr,0,1);
  }
  // Run RAII kill/reap before the caller reports the deadline failure.
  result.exit=-1;return result;
}
std::string string(simdjson::dom::element value){return std::string(std::string_view(value.get_string()));}
std::string frame(simdjson::dom::element descriptor) {
  simdjson::dom::element value;
  if(!descriptor.at_key("text").get(value))return string(value);
  const auto prefix=string(descriptor["prefix"]);
  const auto count=std::uint64_t(descriptor["repeat_count"]),byte=std::uint64_t(descriptor["repeat_byte"]);
  check(count<=kHelperFrameLimit+1&&byte<=255&&prefix.size()<=kHelperFrameLimit+1-count,"bounded actual Rust frame descriptor");
  return prefix+std::string(static_cast<std::size_t>(count),static_cast<char>(byte));
}
simdjson::dom::element find(const simdjson::dom::element& fixture,std::string_view id) {
  for(const auto row:fixture["cases"].get_array())if(std::string_view(row["case_id"].get_string())==id)return row;
  check(false,"immutable source case available");return {};
}
HelperGetReply callback() {
  const char event='G';
  if(::write(callbackDescriptor,&event,1)!=1)std::_Exit(120);
  ::close(callbackDescriptor);
  constexpr char value[]="synthetic";
  return {HelperGetKind::value,{value,value+sizeof(value)-1}};
}
}  // namespace
int main(int argc,char**argv) {
  if(argc>=2&&std::strcmp(argv[1],kCredentialHelperArgument)==0){
    const auto result=runHelperGetChild(argc,argv,callback);::close(callbackDescriptor);return result;
  }
  try {
    check(argc==1,"parent has no runtime test selectors");
    const auto fixturePath=std::filesystem::path(__FILE__).parent_path()/"codec/fixtures/helper-get-rust-v1.json";
    simdjson::dom::parser parser;const simdjson::dom::element fixture=parser.load(fixturePath.string());
    const auto request=string(fixture["canonical_request"]);
    check(request==kHelperGetRequest&&request.size()==58,"actual Rust canonical GET");
    const auto encoded=find(fixture,"encode-ascii");
    check(string(encoded["input"]["text"])=="synthetic","fixed native callback matches source fixture");
    const auto expected=string(encoded["result"]["frame"]["text"]);
    const auto valid=runFrame(request);
    check(valid.exit==0&&valid.output==expected&&valid.error.empty()&&valid.callbacks=="G","actual GET callback once and exact frame");++cases;
    const auto invalid=find(fixture,"request-trailing");check(!bool(invalid["result"]["admitted"]),"actual Rust invalid frame");
    const auto rejected=runFrame(string(invalid["input"]["text"]));
    check(rejected.exit==1&&rejected.output.empty()&&rejected.error.empty()&&rejected.callbacks.empty(),"invalid frame rejects before native callback");++cases;
    const auto delayed=runFrame(request,std::chrono::milliseconds(100));
    check(delayed.checked_before_eof&&delayed.exit==0&&delayed.output==expected&&delayed.error.empty()&&delayed.callbacks=="G","withheld EOF prevents GET until actual end of stream");++cases;
    const auto boundary=find(fixture,"request-padded-1048518");
    check(bool(boundary["result"]["admitted"]),"actual Rust frame-limit admission");
    const auto maximum=frame(boundary["input"]);check(maximum.size()==kHelperFrameLimit,"exact serialized frame limit");
    const auto maximumResult=runFrame(maximum);
    check(maximumResult.exit==0&&maximumResult.output==expected&&maximumResult.error.empty()&&maximumResult.callbacks=="G","frame limit dispatches native GET once");++cases;
    const auto oversized=find(fixture,"request-padded-1048519");
    check(!bool(oversized["result"]["admitted"]),"actual Rust frame-limit-plus-one rejection");
    const auto tooLarge=frame(oversized["input"]);check(tooLarge.size()==kHelperFrameLimit+1,"exact limit-plus-one serialized frame");
    const auto oversizedResult=runFrame(tooLarge);
    check(oversizedResult.exit==1&&oversizedResult.output.empty()&&oversizedResult.error.empty()&&oversizedResult.callbacks.empty(),"oversized frame rejects before native GET");++cases;
    std::printf("helper-get-child: %u framing cases / %u checks passed; native callback only\n",cases,checks);
  }catch(const CheckFailure& failure){std::fprintf(stderr,"helper child framing failed: %s\n",failure.label);return 1;}
  catch(const std::exception&){std::fputs("helper child framing failed: synthetic fixture read\n",stderr);return 1;}
}
