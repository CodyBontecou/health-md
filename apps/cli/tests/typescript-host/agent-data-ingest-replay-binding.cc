// Explicit immutable synthetic replay only. Not general database/path admission or production activation.
#include "agent-data-ingest-replay-binding.h"
#include "agent-data-ingest-replay.h"
#include "agent-data-ingest-replay-config.h"
#include <CommonCrypto/CommonDigest.h>
#include <sys/stat.h>
#include <array>
#include <cstring>
#include <iterator>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>
namespace healthmd_conformance {
namespace {
static_assert(sizeof(healthmd_ingest_replay_manifest)>0&&sizeof(healthmd_ingest_replay_manifest)<=1048576);
static_assert(sizeof(healthmd_ingest_replay_upload)==186);
static_assert(healthmd_ingest_replay_manifest[sizeof(healthmd_ingest_replay_manifest)-1]!=0);
static_assert(sizeof(healthmd_ingest_replay_database_path)>1&&sizeof(healthmd_ingest_replay_database_path)<=4097);
constexpr char kFailure[]="native ingest replay unavailable";
void Throw(v8::Isolate* i){i->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(i,kFailure)));}
bool Field(v8::Local<v8::Context> c,v8::Local<v8::Object> o,const char* key,v8::Local<v8::Value> value){
 v8::Local<v8::String> name;return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(),key).ToLocal(&name)&&o->CreateDataProperty(c,name,value).FromMaybe(false);
}
bool StringField(v8::Local<v8::Context> c,v8::Local<v8::Object> o,const char* key,const std::string& value){
 if(value.size()>static_cast<std::size_t>(std::numeric_limits<int>::max()))return false;
 v8::Local<v8::String> text;return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(),value.data(),v8::NewStringType::kNormal,static_cast<int>(value.size())).ToLocal(&text)&&Field(c,o,key,text);
}
std::optional<std::string> BoundedString(v8::Isolate* i,v8::Local<v8::Value> v,int maximum){
 if(!v->IsString()||v.As<v8::String>()->Length()>maximum)return std::nullopt;
 v8::String::Utf8Value utf8(i,v);if(!*utf8||utf8.length()>static_cast<std::size_t>(maximum))return std::nullopt;
 return std::string(*utf8,static_cast<std::size_t>(utf8.length()));
}
std::string HashUpload(const std::vector<std::uint8_t>& bytes){
 if(bytes.size()!=186)return {};
 std::array<unsigned char,CC_SHA256_DIGEST_LENGTH> digest{};
 if(!CC_SHA256(bytes.data(),static_cast<CC_LONG>(bytes.size()),digest.data()))return {};
 constexpr char hex[]="0123456789abcdef";std::string out;out.reserve(64);for(auto c:digest){out+=hex[c>>4];out+=hex[c&15];}return out;
}
struct CloseDatabase{void operator()(sqlite3* p)const noexcept{if(p)sqlite3_close_v2(p);}};
using Database=std::unique_ptr<sqlite3,CloseDatabase>;
bool ApplicationIdentity(sqlite3* db){
 sqlite3_stmt* raw=nullptr;
 if(sqlite3_prepare_v2(db,"PRAGMA application_id",-1,&raw,nullptr)!=SQLITE_OK){sqlite3_finalize(raw);return false;}
 struct Finalize{sqlite3_stmt* p;~Finalize(){sqlite3_finalize(p);}} finish{raw};
 return sqlite3_step(raw)==SQLITE_ROW&&sqlite3_column_type(raw,0)==SQLITE_INTEGER&&sqlite3_column_int64(raw,0)==0x484D4441&&sqlite3_step(raw)==SQLITE_DONE;
}
Database OpenFixedDatabase(){
 const char* path=healthmd_ingest_replay_database_path;
 if(path[0]!='/'||path[sizeof(healthmd_ingest_replay_database_path)-1]!='\0'||std::strlen(path)!=sizeof(healthmd_ingest_replay_database_path)-1)return {};
 struct stat before{},after{};
 if(lstat(path,&before)!=0||!S_ISREG(before.st_mode))return {};
 sqlite3* raw=nullptr;const int status=sqlite3_open_v2(path,&raw,SQLITE_OPEN_READWRITE|SQLITE_OPEN_FULLMUTEX|SQLITE_OPEN_NOFOLLOW,nullptr);Database db(raw);
 if(status!=SQLITE_OK||!db||lstat(path,&after)!=0||!S_ISREG(after.st_mode)||before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||
    sqlite3_busy_timeout(db.get(),5000)!=SQLITE_OK||!ApplicationIdentity(db.get()))return {};
 // No CREATE/URI/ATTACH/DDL and no runtime paths. Static clone admission is NOT a held-root race proof.
 return db;
}
}
struct NativeIngestReplayBinding::Impl {
 v8::Isolate* isolate;bool opened=false,closed=false,consumed=false;
 std::unique_ptr<NativeIngestReplay> session;IngestReplaySnapshot snapshot;
 explicit Impl(v8::Isolate* i):isolate(i){}
 void close() noexcept {closed=true;snapshot.reset();if(session){session->close();session.reset();}}
 static Impl* Get(const v8::FunctionCallbackInfo<v8::Value>& a,int count){
  if(a.Length()!=count||!a.Data()->IsExternal())return nullptr;
  auto* s=static_cast<Impl*>(a.Data().As<v8::External>()->Value());return s&&s->isolate==a.GetIsolate()&&!s->closed?s:nullptr;
 }
 bool ready()const noexcept{return opened&&!consumed&&session&&snapshot;}
 static void Open(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* i=a.GetIsolate();auto* s=Get(a,0);if(!s||s->opened){Throw(i);return;}s->opened=true;
  try{
   auto db=OpenFixedDatabase();if(!db){s->close();Throw(i);return;}
   std::vector<std::uint8_t> bytes(std::begin(healthmd_ingest_replay_upload),std::end(healthmd_ingest_replay_upload));
   auto adopted=NativeIngestReplay::adopt(db.release(),std::move(bytes));
   auto* owner=std::get_if<std::unique_ptr<NativeIngestReplay>>(&adopted);if(!owner||!*owner){s->close();Throw(i);return;}
   s->session=std::move(*owner);auto snap=s->session->snapshot();auto* cap=std::get_if<IngestReplaySnapshot>(&snap);
   if(!cap||!*cap){s->close();Throw(i);return;}s->snapshot=*cap;
  }catch(...){s->close();Throw(i);}
 }
 static void ReadManifest(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* i=a.GetIsolate();auto* s=Get(a,0);if(!s||!s->ready()){Throw(i);return;}
  try{
   auto buffer=v8::ArrayBuffer::New(i,sizeof(healthmd_ingest_replay_manifest));
   std::memcpy(buffer->GetBackingStore()->Data(),healthmd_ingest_replay_manifest,sizeof(healthmd_ingest_replay_manifest));
   a.GetReturnValue().Set(v8::Uint8Array::New(buffer,0,sizeof(healthmd_ingest_replay_manifest)));
  }catch(...){Throw(i);}
 }
 static void ReadCount(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* i=a.GetIsolate();auto* s=Get(a,0);if(!s||!s->ready()){Throw(i);return;}
  try{const auto& count=s->snapshot->byteCountDecimal();v8::Local<v8::String> text;
   if(!v8::String::NewFromUtf8(i,count.data(),v8::NewStringType::kNormal,static_cast<int>(count.size())).ToLocal(&text)){Throw(i);return;}a.GetReturnValue().Set(text);
  }catch(...){Throw(i);}
 }
 static void HashArtifact(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* i=a.GetIsolate();auto* s=Get(a,0);if(!s||!s->ready()){Throw(i);return;}
  try{
   auto owned=s->session->readUpload(s->snapshot);auto* bytes=std::get_if<std::vector<std::uint8_t>>(&owned);if(!bytes){s->close();Throw(i);return;}
   const auto hash=HashUpload(*bytes);if(hash.size()!=64||hash!=s->snapshot->sha256()){s->close();Throw(i);return;}
   v8::Local<v8::String> text;if(!v8::String::NewFromUtf8(i,hash.data(),v8::NewStringType::kNormal,64).ToLocal(&text)){Throw(i);return;}a.GetReturnValue().Set(text);
  }catch(...){s->close();Throw(i);}
 }
 static void Promote(const v8::FunctionCallbackInfo<v8::Value>& a){
  auto* i=a.GetIsolate();auto* s=Get(a,3);if(!s||!s->ready()){Throw(i);return;}
  try{
   const auto date=BoundedString(i,a[0],10),count=BoundedString(i,a[1],20),hash=BoundedString(i,a[2],64);
   if(!date||!count||!hash||*date!=s->snapshot->ownerDate()||*count!=s->snapshot->byteCountDecimal()||*hash!=s->snapshot->sha256()){Throw(i);return;}
   // Allocate/freeze the complete V8 return object BEFORE the durable mutation.
   auto c=i->GetCurrentContext();auto result=v8::Object::New(i);
   if(!StringField(c,result,"ownerDate",s->snapshot->ownerDate())||!StringField(c,result,"revisionId",s->snapshot->sha256())||
      !StringField(c,result,"byteCountDecimal",s->snapshot->byteCountDecimal())||!Field(c,result,"completeRevisionPresent",v8::True(i))||
      !Field(c,result,"partialRevisionPresent",v8::False(i))||!result->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)){Throw(i);return;}
   auto outcome=s->session->replay(s->snapshot,*date,*count,*hash);const auto* actual=std::get_if<IngestReplayPartition>(&outcome);
   if(!actual||actual->owner_date!=*date||actual->revision_id!=*hash||actual->byte_count_decimal!=*count||!actual->complete_revision_present||actual->partial_revision_present){s->close();Throw(i);return;}
   s->consumed=true;s->snapshot.reset(); // A second promotion/read cannot acquire a successor capability.
   a.GetReturnValue().Set(result);
  }catch(...){s->close();Throw(i);}
 }
};
NativeIngestReplayBinding::NativeIngestReplayBinding(std::unique_ptr<Impl> p):impl_(std::move(p)){}
NativeIngestReplayBinding::~NativeIngestReplayBinding(){close();}
void NativeIngestReplayBinding::close() noexcept {impl_->close();}
std::unique_ptr<NativeIngestReplayBinding> NativeIngestReplayBinding::install(v8::Local<v8::Context> c){
 auto* i=v8::Isolate::GetCurrent();
 auto owner=std::unique_ptr<NativeIngestReplayBinding>(new NativeIngestReplayBinding(std::make_unique<Impl>(i)));
 auto* p=owner->impl_.get();auto object=v8::Object::New(i);
 const char* names[]={"open","readManifest","readArtifactByteCount","hashArtifact","promoteCompleteReplay"};
 const v8::FunctionCallback calls[]={Impl::Open,Impl::ReadManifest,Impl::ReadCount,Impl::HashArtifact,Impl::Promote};
 for(unsigned n=0;n<5;++n){v8::Local<v8::Function> f;if(!v8::Function::New(c,calls[n],v8::External::New(i,p)).ToLocal(&f)||!Field(c,object,names[n],f))return {};}
 if(!object->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)||!c->Global()->DefineOwnProperty(c,v8::String::NewFromUtf8Literal(i,"__healthmdIngestReplay"),object,static_cast<v8::PropertyAttribute>(v8::ReadOnly|v8::DontDelete)).FromMaybe(false))return {};
 return owner;
}
}
