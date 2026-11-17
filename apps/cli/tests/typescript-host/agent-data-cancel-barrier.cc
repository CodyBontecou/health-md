#include "agent-data-cancel-barrier.h"
#if !defined(__APPLE__)
#error "Diagnostic FD contract is qualified only on macOS."
#endif
#include <uv.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <cerrno>
#include <cstdint>
#include <utility>
namespace healthmd_conformance {
namespace {
constexpr int kRelease=198,kEvents=199;
constexpr char kFailure[]="synthetic snapshot barrier unavailable";
void Throw(v8::Isolate* isolate){isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate,kFailure)));}
bool Field(v8::Local<v8::Context> c,v8::Local<v8::Object> o,const char* key,v8::Local<v8::Value> value){
 v8::Local<v8::String> name;return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(),key).ToLocal(&name)&&o->CreateDataProperty(c,name,value).FromMaybe(false);
}
}
struct SyntheticSnapshotBarrier::Impl {
 v8::Isolate* isolate;uv_loop_t* loop;
 v8::Global<v8::Context> context;v8::Global<v8::Promise::Resolver> resolver;
 node::AsyncCleanupHookHandle cleanup;
 uv_poll_t poll{};uv_timer_t timer{};
 bool called=false,retiring=false,failed=false,cleaning=false;
 bool poll_ready=false,timer_ready=false,owns_fds=false;
 unsigned pending=0,entered=0,released=0,retired=0;
 void(*cleanup_done)(void*)=nullptr;void* cleanup_arg=nullptr;
 explicit Impl(v8::Isolate* i):isolate(i),loop(node::GetCurrentEventLoop(i)){}
 bool event(char byte) noexcept {
  for(unsigned tries=0;tries<8;++tries){const auto n=::write(kEvents,&byte,1);if(n==1)return true;if(n<0&&errno==EINTR)continue;return false;}return false;
 }
 void closeFds() noexcept {if(owns_fds){::close(kRelease);::close(kEvents);owns_fds=false;}}
 void complete() noexcept {
  if(pending)return;
  if(called&&!retired){retired=1;if(!cleaning&&!failed&&!event('D'))failed=true;}
  closeFds();
  if(!cleaning&&!resolver.IsEmpty()){
   v8::HandleScope handles(isolate);auto c=context.Get(isolate);v8::Context::Scope scope(c);node::CallbackScope callback(isolate,c->Global(),{0,0});auto r=resolver.Get(isolate);
   // Consume native ownership before invoking Promise machinery. D means handles retired ONLY.
   resolver.Reset();context.Reset();
   if(failed){auto unused=r->Reject(c,v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate,kFailure)));(void)unused;}
   else {auto unused=r->Resolve(c,v8::Undefined(isolate));(void)unused;}
  }else{resolver.Reset();context.Reset();}
  if(cleaning&&cleanup_done){auto done=cleanup_done;auto arg=cleanup_arg;cleanup_done=nullptr;done(arg);}
 }
 static void Closed(uv_handle_t* h) noexcept {auto* s=static_cast<Impl*>(h->data);--s->pending;s->complete();}
 void retire(bool error) noexcept {
  failed=failed||error;if(retiring){complete();return;}retiring=true;
  if(poll_ready){uv_poll_stop(&poll);++pending;uv_close(reinterpret_cast<uv_handle_t*>(&poll),Closed);}
  if(timer_ready){uv_timer_stop(&timer);++pending;uv_close(reinterpret_cast<uv_handle_t*>(&timer),Closed);}
  complete();
 }
 static void Poll(uv_poll_t* h,int status,int events) noexcept {
  auto* s=static_cast<Impl*>(h->data);if(status<0||!(events&UV_READABLE)){s->retire(true);return;}
  char bytes[2];ssize_t n=-1;for(unsigned tries=0;tries<8;++tries){n=::read(kRelease,bytes,sizeof bytes);if(n<0&&errno==EINTR)continue;break;}
  if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK))return;
  if(n==1&&bytes[0]=='R'){s->released=1;s->retire(false);}else s->retire(true);
 }
 static void Timeout(uv_timer_t* h) noexcept {static_cast<Impl*>(h->data)->retire(true);}
 static void Cleanup(void* p,void(*done)(void*),void* arg) noexcept {
  auto* s=static_cast<Impl*>(p);s->cleaning=true;s->cleanup_done=done;s->cleanup_arg=arg;s->resolver.Reset();s->context.Reset();s->retire(true);
 }
 bool admitFds() noexcept {
  struct stat r{},e{};if(fstat(kRelease,&r)||fstat(kEvents,&e)||!S_ISFIFO(r.st_mode)||!S_ISFIFO(e.st_mode))return false;
  const int rf=fcntl(kRelease,F_GETFL),ef=fcntl(kEvents,F_GETFL);
  if(rf<0||ef<0||(rf&O_ACCMODE)!=O_RDONLY||(ef&O_ACCMODE)!=O_WRONLY)return false;
  owns_fds=true;
  return fcntl(kRelease,F_SETFL,rf|O_NONBLOCK)==0&&fcntl(kEvents,F_SETFL,ef|O_NONBLOCK)==0&&fcntl(kEvents,F_SETNOSIGPIPE,1)==0;
 }
 static Impl* Get(const v8::FunctionCallbackInfo<v8::Value>& a){return a.Length()==0&&a.Data()->IsExternal()?static_cast<Impl*>(a.Data().As<v8::External>()->Value()):nullptr;}
 static void Wait(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* s=Get(a);auto* i=a.GetIsolate();if(!s||s->isolate!=i||s->called||s->cleaning||!s->loop){Throw(i);return;}
  auto c=i->GetCurrentContext();v8::Local<v8::Promise::Resolver> r;if(!v8::Promise::Resolver::New(c).ToLocal(&r)){Throw(i);return;}
  s->called=true;s->context.Reset(i,c);s->resolver.Reset(i,r);a.GetReturnValue().Set(r->GetPromise());
  if(!s->admitFds()||uv_poll_init(s->loop,&s->poll,kRelease)){s->retire(true);return;}
  s->poll_ready=true;s->poll.data=s;
  if(uv_timer_init(s->loop,&s->timer)){s->retire(true);return;}s->timer_ready=true;s->timer.data=s;
  if(uv_poll_start(&s->poll,UV_READABLE,Poll)||uv_timer_start(&s->timer,Timeout,10000,0)){s->retire(true);return;}
  if(!s->event('E')){s->retire(true);return;}s->entered=1;
 }
 static void Stats(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* s=Get(a);if(!s||s->cleaning){Throw(a.GetIsolate());return;}auto c=a.GetIsolate()->GetCurrentContext();auto o=v8::Object::New(a.GetIsolate());
  const char* keys[]={"entered","released","retired","live"};const unsigned values[]={s->entered,s->released,s->retired,s->retired?0u:unsigned(s->poll_ready)+unsigned(s->timer_ready)};
  for(unsigned n=0;n<4;++n)if(!Field(c,o,keys[n],v8::Integer::NewFromUnsigned(a.GetIsolate(),values[n]))){Throw(a.GetIsolate());return;}
  if(!o->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)){Throw(a.GetIsolate());return;}a.GetReturnValue().Set(o);
 }
};
SyntheticSnapshotBarrier::SyntheticSnapshotBarrier(std::unique_ptr<Impl> p):impl_(std::move(p)){}
SyntheticSnapshotBarrier::~SyntheticSnapshotBarrier()=default;
std::unique_ptr<SyntheticSnapshotBarrier> SyntheticSnapshotBarrier::install(v8::Local<v8::Context> c,v8::Local<v8::Object> native){
 auto* isolate=v8::Isolate::GetCurrent();
 auto p=std::make_unique<Impl>(isolate);if(!p->loop)return {};
 auto o=v8::Object::New(isolate);const char* names[]={"wait","stats"};const v8::FunctionCallback callbacks[]={Impl::Wait,Impl::Stats};
 for(unsigned n=0;n<2;++n){v8::Local<v8::Function> f;if(!v8::Function::New(c,callbacks[n],v8::External::New(isolate,p.get())).ToLocal(&f)||!Field(c,o,names[n],f))return {};}
 if(!o->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)||!Field(c,native,"testSnapshotBarrier",o))return {};
 p->cleanup=node::AddEnvironmentCleanupHook(isolate,Impl::Cleanup,p.get());
 return std::unique_ptr<SyntheticSnapshotBarrier>(new SyntheticSnapshotBarrier(std::move(p)));
}
}
