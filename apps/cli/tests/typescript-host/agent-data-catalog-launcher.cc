// Synthetic fixed closed-DELETE SQLite catalog host only; never product activation.
// Does not qualify arbitrary paths, WAL, OS stores, signing or credential identity.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only explicit synthetic host conformance."
#endif
#include "agent-data-sqlite.h"
#include "agent-data-value-sha256.h"
#include "agent-data-cursor-mac.h"
#include "agent-data-catalog-bundle.h"
#if (defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY) + defined(HEALTHMD_SYNTHETIC_INGEST_FRESH) + defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)) > 1
#error "Select one private ingest profile."
#elif defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
#include "agent-data-ingest-v1-upgrade-binding.h"
#include <cerrno>
#include <sys/stat.h>
#include <unistd.h>
#elif defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY)
#include "agent-data-ingest-replay-binding.h"
#elif defined(HEALTHMD_SYNTHETIC_INGEST_FRESH)
#include "agent-data-ingest-fresh-binding.h"
#endif
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER)
#include "agent-data-cancel-barrier.h"
#endif
#include <node.h>
#include <node_version.h>
#include <uv.h>
#include <v8.h>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <vector>
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
#include <stdexcept>
#include <unistd.h>
#endif
extern char** environ;
#if NODE_MAJOR_VERSION != 26 || NODE_MINOR_VERSION != 13 || NODE_PATCH_VERSION != 0
#error "The isolated conformance host requires pinned Node26.13.0 headers/runtime."
#endif
namespace {
constexpr char kUnavailable[]="healthmd closed host unavailable\n";
constexpr char kScriptLabel[]="healthmd-agent-data-catalog-conformance.cjs";
using namespace healthmd_conformance;
struct PayloadToken {
 v8::Global<v8::Object> token;
 std::shared_ptr<const AgentDataArtifactCapability> capability;
};
struct HashToken {
 v8::Global<v8::Object> token;
 ValueSha256Capability capability;
};
struct CursorToken { v8::Global<v8::Object> token; CursorMacCapability capability; };
struct NativeState {
#if defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY)
 std::unique_ptr<NativeIngestReplayBinding> ingest_replay; // Native owner outlives isolate callbacks/setup.
#elif defined(HEALTHMD_SYNTHETIC_INGEST_FRESH)
 std::unique_ptr<NativeIngestFreshBinding> ingest_fresh;
#elif defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
 std::unique_ptr<NativeIngestV1UpgradeBinding> ingest_upgrade;
#endif
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER)
 std::unique_ptr<SyntheticSnapshotBarrier> snapshot_barrier; // Outlives CommonEnvironmentSetup cleanup.
#endif
 std::unique_ptr<AgentDataSqliteCatalog> store;
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
 bool configured_retired = false;
#endif
 bool grant_ready=false, index_ready=false;
 std::vector<PayloadToken> payload_tokens;
 NativeValueSha256Session hashes;
 NativeCursorMacSession cursors;
 std::vector<CursorToken> cursor_tokens;
 std::vector<HashToken> hash_tokens;
#if defined(HEALTHMD_SYNTHETIC_HASH_BINDING_PROBE)
 bool fail_next_hash_finish=false;
#endif
 bool cursorReady() const noexcept { return grant_ready&&index_ready; }
 AgentDataSqliteCatalog& get(){
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
  if (configured_retired) throw std::runtime_error("configured owner retired");
#endif
  if(!store)store=std::make_unique<AgentDataSqliteCatalog>(std::string(healthmd_agent_data_database_path),std::string(healthmd_agent_data_grant_path));
  return *store;
 }
};
v8::MaybeLocal<v8::String> Text(v8::Isolate* isolate,const std::string& value){
 if(value.size()>static_cast<std::size_t>(std::numeric_limits<int>::max()))return {};
 return v8::String::NewFromUtf8(isolate,value.data(),v8::NewStringType::kNormal,static_cast<int>(value.size()));
}
bool Put(v8::Local<v8::Context> context,v8::Local<v8::Object> object,const char* key,v8::Local<v8::Value> value){
 v8::Local<v8::String> name;
 return v8::String::NewFromUtf8(v8::Isolate::GetCurrent(),key).ToLocal(&name)&&object->CreateDataProperty(context,name,value).FromMaybe(false);
}
bool PutText(v8::Local<v8::Context> c,v8::Local<v8::Object> o,const char* key,const std::string& value){
 v8::Local<v8::String> text;return Text(v8::Isolate::GetCurrent(),value).ToLocal(&text)&&Put(c,o,key,text);
}
bool PutOptional(v8::Local<v8::Context> c,v8::Local<v8::Object> o,const char* key,const std::optional<std::string>& value){
 return value?PutText(c,o,key,*value):Put(c,o,key,v8::Null(v8::Isolate::GetCurrent()));
}
void Throw(v8::Isolate* isolate){isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate,"native catalog unavailable")));}
NativeState* State(const v8::FunctionCallbackInfo<v8::Value>& args){
 if(args.Length()!=0||!args.Data()->IsExternal())return nullptr;
 return static_cast<NativeState*>(args.Data().As<v8::External>()->Value());
}
const char* Reason(AgentDataStoreError error){
 switch(error){
  case AgentDataStoreError::database_unavailable:return "database_unavailable";
  case AgentDataStoreError::database_missing:return "database_missing";
  case AgentDataStoreError::store_metadata_invalid:return "store_metadata_invalid";
  case AgentDataStoreError::grant_unavailable:return "grant_unavailable";
  case AgentDataStoreError::grant_invalid_json:return "grant_invalid_json";
  case AgentDataStoreError::grant_too_large:return "grant_too_large";
  case AgentDataStoreError::database_not_healthmd:return "database_not_healthmd";
  case AgentDataStoreError::database_newer:return "database_newer";
  case AgentDataStoreError::index_invalid:return "index_invalid";
 }
 return "index_invalid";
}
bool Failure(v8::Local<v8::Context> c,v8::Local<v8::Object> o,AgentDataStoreError e){return PutText(c,o,"status","failure")&&PutText(c,o,"reason",Reason(e));}
void LoadGrant(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  state->grant_ready=false;
  const auto result=state->get().loadGrant();const auto context=isolate->GetCurrentContext();auto reply=v8::Object::New(isolate);bool okay;
  if(const auto* error=std::get_if<AgentDataStoreError>(&result))okay=Failure(context,reply,*error);
  else okay=PutText(context,reply,"status","success")&&PutText(context,reply,"grantJson",std::get<std::string>(result));
  if(!okay){Throw(isolate);return;}state->grant_ready=std::holds_alternative<std::string>(result);args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
void CursorCreate(const v8::FunctionCallbackInfo<v8::Value>& args);
void LoadSnapshot(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  state->index_ready=false;
  const auto result=state->get().loadSnapshot();const auto context=isolate->GetCurrentContext();auto reply=v8::Object::New(isolate);
  if(const auto* error=std::get_if<AgentDataStoreError>(&result)){
   if(!Failure(context,reply,*error)){Throw(isolate);return;}
  }else{
   const auto& snapshot=std::get<AgentDataCatalogSnapshot>(result);
   if(snapshot.records.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||
      !PutText(context,reply,"status","success")||!PutText(context,reply,"schema","healthmd.native_agent_data_catalog_snapshot")||
      !Put(context,reply,"schemaVersion",v8::Integer::New(isolate,1))||!PutText(context,reply,"backing","database")||!PutText(context,reply,"indexRevision",snapshot.index_revision)){Throw(isolate);return;}
   auto rows=v8::Array::New(isolate,static_cast<int>(snapshot.records.size()));
   for(std::size_t at=0;at<snapshot.records.size();++at){const auto& row=snapshot.records[at];auto item=v8::Object::New(isolate);
    if(!PutText(context,item,"metricIdsJson",row.metric_ids_json)||!PutText(context,item,"sourceId",row.source_id)||!PutText(context,item,"detailLevel",row.detail_level)||
       !PutOptional(context,item,"ownerDate",row.owner_date)||!PutOptional(context,item,"startTime",row.start_time)||!PutOptional(context,item,"endTime",row.end_time)||
       !rows->CreateDataProperty(context,static_cast<std::uint32_t>(at),item).FromMaybe(false)){Throw(isolate);return;}
   }
   if(!Put(context,reply,"records",rows)){Throw(isolate);return;}
  }
  state->index_ready=std::holds_alternative<AgentDataCatalogSnapshot>(result);
#if defined(HEALTHMD_SYNTHETIC_CURSOR_ADMISSION_PROBE)
  if(state->index_ready||!state->grant_ready||state->get().stats().metadata_loads==0){Throw(isolate);return;}
  v8::Local<v8::Function> probe;
  if(!v8::Function::New(context,CursorCreate,v8::External::New(isolate,state)).ToLocal(&probe)){Throw(isolate);return;}
  v8::TryCatch rejected(isolate);
  auto outcome=probe->Call(context,v8::Undefined(isolate),0,nullptr);
  if(!outcome.IsEmpty()||!rejected.HasCaught()||state->cursors.stats().creates!=0){Throw(isolate);return;}
  rejected.Reset();
#endif
  args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
void LoadRecordsSnapshot(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  state->index_ready=false;
  const auto result=state->get().loadRecordsSnapshot();const auto c=isolate->GetCurrentContext();auto reply=v8::Object::New(isolate);
  if(const auto* error=std::get_if<AgentDataStoreError>(&result)){
   if(!Failure(c,reply,*error)){Throw(isolate);return;}
  }else{
   const auto& snapshot=std::get<AgentDataRecordsSnapshot>(result);
   if(snapshot.records.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||snapshot.artifacts.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||
      !PutText(c,reply,"status","success")||!PutText(c,reply,"schema","healthmd.native_agent_data_records_snapshot")||
      !Put(c,reply,"schemaVersion",v8::Integer::New(isolate,1))||!PutText(c,reply,"backing","database")||!PutText(c,reply,"indexRevision",snapshot.index_revision)){Throw(isolate);return;}
   auto rows=v8::Array::New(isolate,static_cast<int>(snapshot.records.size()));
   for(std::size_t at=0;at<snapshot.records.size();++at){const auto& row=snapshot.records[at];auto item=v8::Object::New(isolate);
    if(!PutText(c,item,"metricIdsJson",row.metric_ids_json)||!PutText(c,item,"sourceId",row.source_id)||!PutText(c,item,"detailLevel",row.detail_level)||
       !PutOptional(c,item,"ownerDate",row.owner_date)||!PutOptional(c,item,"startTime",row.start_time)||!PutOptional(c,item,"endTime",row.end_time)||
       !PutText(c,item,"recordId",row.record_id)||!PutText(c,item,"artifactId",row.artifact_id)||!PutText(c,item,"locatorType",row.locator_type)||
       !PutText(c,item,"locatorValue",row.locator_value)||!PutText(c,item,"sourceSchema",row.source_schema)||!PutOptional(c,item,"sourceSchemaVersion",row.source_schema_version)||
       !PutText(c,item,"captureStatus",row.capture_status)||!rows->CreateDataProperty(c,static_cast<std::uint32_t>(at),item).FromMaybe(false)){Throw(isolate);return;}
   }
   auto artifacts=v8::Array::New(isolate,static_cast<int>(snapshot.artifacts.size()));
   std::vector<PayloadToken> tokens;tokens.reserve(snapshot.artifacts.size());
   for(std::size_t at=0;at<snapshot.artifacts.size();++at){const auto& artifact=snapshot.artifacts[at];auto item=v8::Object::New(isolate),token=v8::Object::New(isolate);
    if(!artifact.capability||!token->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)||
       !PutText(c,item,"artifactId",artifact.artifact_id)||!PutText(c,item,"byteCount",std::to_string(artifact.byte_count))||!Put(c,item,"capability",token)||
       !artifacts->CreateDataProperty(c,static_cast<std::uint32_t>(at),item).FromMaybe(false)){Throw(isolate);return;}
    tokens.push_back({v8::Global<v8::Object>(isolate,token),artifact.capability});
   }
   if(!Put(c,reply,"records",rows)||!Put(c,reply,"artifacts",artifacts)){Throw(isolate);return;}
   state->payload_tokens=std::move(tokens); // Old JS identities are no longer admitted.
  }
  state->index_ready=std::holds_alternative<AgentDataRecordsSnapshot>(result);
#if defined(HEALTHMD_SYNTHETIC_RECORDS_CURSOR_ADMISSION_PROBE)
  if(state->index_ready||!state->grant_ready||state->get().stats().metadata_loads==0){Throw(isolate);return;}
  v8::Local<v8::Function> probe;
  if(!v8::Function::New(c,CursorCreate,v8::External::New(isolate,state)).ToLocal(&probe)){Throw(isolate);return;}
  v8::TryCatch rejected(isolate);
  auto outcome=probe->Call(c,v8::Undefined(isolate),0,nullptr);
  if(!outcome.IsEmpty()||!rejected.HasCaught()||state->cursors.stats().creates!=0){Throw(isolate);return;}
  rejected.Reset();
#endif
  args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
void ReadVerifiedArtifact(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=1||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());
  const auto c=isolate->GetCurrentContext();auto reply=v8::Object::New(isolate);
  std::shared_ptr<const AgentDataArtifactCapability> capability;
  if(args[0]->IsObject())for(const auto& entry:state->payload_tokens)if(entry.token.Get(isolate)->StrictEquals(args[0])){capability=entry.capability;break;}
  const auto result=state->get().readVerifiedArtifact(capability);
  if(const auto* error=std::get_if<AgentDataPayloadError>(&result)){
   if(!PutText(c,reply,"status","failure")||!PutText(c,reply,"reason",*error==AgentDataPayloadError::store_corrupt?"store_corrupt":"index_invalid")){Throw(isolate);return;}
  }else{
   const auto& bytes=std::get<std::vector<std::uint8_t>>(result);
   auto buffer=v8::ArrayBuffer::New(isolate,bytes.size());
   if(!bytes.empty())std::memcpy(buffer->GetBackingStore()->Data(),bytes.data(),bytes.size());
   if(!PutText(c,reply,"status","success")||!Put(c,reply,"bytes",v8::Uint8Array::New(buffer,0,bytes.size()))){Throw(isolate);return;}
  }
  args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
void LoadArtifactsSnapshot(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  state->index_ready=false;
  const auto result=state->get().loadRecordsSnapshot();const auto c=isolate->GetCurrentContext();auto reply=v8::Object::New(isolate);
  if(const auto* error=std::get_if<AgentDataStoreError>(&result)){
   if(!Failure(c,reply,*error)){Throw(isolate);return;}
  }else{
   const auto& snapshot=std::get<AgentDataRecordsSnapshot>(result);
   if(snapshot.artifacts.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||
      !PutText(c,reply,"status","success")||!PutText(c,reply,"schema","healthmd.native_agent_data_artifacts_snapshot")||
      !Put(c,reply,"schemaVersion",v8::Integer::New(isolate,1))||!PutText(c,reply,"backing","database")||!PutText(c,reply,"indexRevision",snapshot.index_revision)){Throw(isolate);return;}
   auto artifacts=v8::Array::New(isolate,static_cast<int>(snapshot.artifacts.size()));std::vector<PayloadToken> tokens;tokens.reserve(snapshot.artifacts.size());
   for(std::size_t at=0;at<snapshot.artifacts.size();++at){const auto& artifact=snapshot.artifacts[at];
    if(artifact.schemas_raw.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||artifact.detail_levels_raw.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())){Throw(isolate);return;}
    auto item=v8::Object::New(isolate),token=v8::Object::New(isolate);
    auto schemas=v8::Array::New(isolate,static_cast<int>(artifact.schemas_raw.size()));
    for(std::size_t i=0;i<artifact.schemas_raw.size();++i){const auto& row=artifact.schemas_raw[i];auto schema=v8::Object::New(isolate);
     if(!PutText(c,schema,"schema",row.schema)||!PutOptional(c,schema,"schemaVersionRaw",row.schema_version_raw)||!schemas->CreateDataProperty(c,static_cast<std::uint32_t>(i),schema).FromMaybe(false)){Throw(isolate);return;}}
    auto levels=v8::Array::New(isolate,static_cast<int>(artifact.detail_levels_raw.size()));
    for(std::size_t i=0;i<artifact.detail_levels_raw.size();++i){v8::Local<v8::String> value;
     if(!Text(isolate,artifact.detail_levels_raw[i]).ToLocal(&value)||!levels->CreateDataProperty(c,static_cast<std::uint32_t>(i),value).FromMaybe(false)){Throw(isolate);return;}}
    if(!artifact.capability||!token->SetIntegrityLevel(c,v8::IntegrityLevel::kFrozen).FromMaybe(false)||
       !PutText(c,item,"artifactId",artifact.artifact_id)||!PutText(c,item,"byteCountRaw",artifact.byte_count_raw)||!PutText(c,item,"mediaType",artifact.media_type)||
       !PutText(c,item,"physicalFormatRaw",artifact.physical_format_raw)||!PutText(c,item,"captureStatus",artifact.capture_status)||!PutText(c,item,"recordCountRaw",artifact.record_count_raw)||
       !Put(c,item,"schemasRaw",schemas)||!Put(c,item,"detailLevelsRaw",levels)||!Put(c,item,"capability",token)||
       !artifacts->CreateDataProperty(c,static_cast<std::uint32_t>(at),item).FromMaybe(false)){Throw(isolate);return;}
    tokens.push_back({v8::Global<v8::Object>(isolate,token),artifact.capability});
   }
   if(!Put(c,reply,"artifacts",artifacts)){Throw(isolate);return;}
   state->payload_tokens=std::move(tokens);
  }
  state->index_ready=std::holds_alternative<AgentDataRecordsSnapshot>(result);
#if defined(HEALTHMD_SYNTHETIC_ARTIFACTS_CURSOR_ADMISSION_PROBE)
  if(state->index_ready||!state->grant_ready||state->get().stats().metadata_loads==0){Throw(isolate);return;}
  v8::Local<v8::Function> probe;
  if(!v8::Function::New(c,CursorCreate,v8::External::New(isolate,state)).ToLocal(&probe)){Throw(isolate);return;}
  v8::TryCatch rejected(isolate);
  auto outcome=probe->Call(c,v8::Undefined(isolate),0,nullptr);
  if(!outcome.IsEmpty()||!rejected.HasCaught()||state->cursors.stats().creates!=0){Throw(isolate);return;}
  rejected.Reset();
#endif
  args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
std::size_t HashIndex(NativeState* state,v8::Isolate* isolate,v8::Local<v8::Value> value){
 if(value->IsObject())for(std::size_t at=0;at<state->hash_tokens.size();++at)if(state->hash_tokens[at].token.Get(isolate)->StrictEquals(value))return at;
 return state->hash_tokens.size();
}
void HashCreate(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  const auto result=state->hashes.create();
  if(!std::holds_alternative<ValueSha256Capability>(result)){Throw(isolate);return;}
  const auto capability=std::get<ValueSha256Capability>(result);
  struct PendingHash{NativeState* state;ValueSha256Capability cap;bool committed=false;~PendingHash(){if(!committed)state->hashes.discard(cap);}} pending{state,capability};
  auto token=v8::Object::New(isolate);
  if(!token->SetIntegrityLevel(isolate->GetCurrentContext(),v8::IntegrityLevel::kFrozen).FromMaybe(false)){Throw(isolate);return;}
  state->hash_tokens.push_back({v8::Global<v8::Object>(isolate,token),capability});
  pending.committed=true;args.GetReturnValue().Set(token);
 }catch(...){Throw(isolate);}
}
void HashUpdate(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=2||!args.Data()->IsExternal()||!args[1]->IsUint8Array()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());
  const auto at=HashIndex(state,isolate,args[0]);
  if(at==state->hash_tokens.size()){Throw(isolate);return;}
  auto view=args[1].As<v8::Uint8Array>();auto buffer=view->Buffer();
  if(buffer->IsSharedArrayBuffer()||buffer->WasDetached()||view->ByteLength()>65536){Throw(isolate);return;}
  const auto backing=buffer->GetBackingStore();const auto length=view->ByteLength(),offset=view->ByteOffset();
  if(offset>backing->ByteLength()||length>backing->ByteLength()-offset){Throw(isolate);return;}
  std::vector<std::uint8_t> owned(length);
  if(length)std::memcpy(owned.data(),static_cast<const std::uint8_t*>(backing->Data())+offset,length);
  if(!state->hashes.update(state->hash_tokens[at].capability,owned)){Throw(isolate);return;}
  args.GetReturnValue().Set(v8::Undefined(isolate));
 }catch(...){Throw(isolate);}
}
void HashFinish(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=1||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());const auto at=HashIndex(state,isolate,args[0]);
  if(at==state->hash_tokens.size()){Throw(isolate);return;}
  const auto capability=state->hash_tokens[at].capability;
  const auto result=
#if defined(HEALTHMD_SYNTHETIC_HASH_BINDING_PROBE)
    std::exchange(state->fail_next_hash_finish,false)
      ? std::variant<std::string,NativeValueSha256Error>(NativeValueSha256Error::unavailable)
      :
#endif
    state->hashes.finish(capability);
  // A failed finish may still own a live native state. Retire it before its
  // V8 identity disappears; the portable caller cannot discard a lost token.
  if(!std::holds_alternative<std::string>(result))state->hashes.discard(capability);
  state->hash_tokens.erase(state->hash_tokens.begin()+static_cast<std::ptrdiff_t>(at));
  if(!std::holds_alternative<std::string>(result)){Throw(isolate);return;}
  v8::Local<v8::String> digest;if(!Text(isolate,std::get<std::string>(result)).ToLocal(&digest)){Throw(isolate);return;}
  args.GetReturnValue().Set(digest);
 }catch(...){Throw(isolate);}
}
void HashDiscard(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=1||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());const auto at=HashIndex(state,isolate,args[0]);
  if(at==state->hash_tokens.size()){Throw(isolate);return;}
  const bool okay=state->hashes.discard(state->hash_tokens[at].capability);
  if(!okay){Throw(isolate);return;}
  state->hash_tokens.erase(state->hash_tokens.begin()+static_cast<std::ptrdiff_t>(at));
  args.GetReturnValue().Set(v8::Undefined(isolate));
 }catch(...){Throw(isolate);}
}
#if defined(HEALTHMD_SYNTHETIC_HASH_BINDING_PROBE)
void HashFailNextFinish(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* state=State(args);if(!state){Throw(args.GetIsolate());return;}
 state->fail_next_hash_finish=true;
}
#endif
// Copy exact Uint8Array views before native work; reject shared/detached backing.
bool CursorBytes(v8::Local<v8::Value> value,std::vector<std::uint8_t>& owned){
 if(!value->IsUint8Array())return false;
 auto view=value.As<v8::Uint8Array>();auto buffer=view->Buffer();
 if(buffer->IsSharedArrayBuffer()||buffer->WasDetached())return false;
 const auto backing=buffer->GetBackingStore();const auto length=view->ByteLength(),offset=view->ByteOffset();
 if(offset>backing->ByteLength()||length>backing->ByteLength()-offset)return false;
 owned.resize(length);if(length)std::memcpy(owned.data(),static_cast<const std::uint8_t*>(backing->Data())+offset,length);
 return true;
}
std::size_t CursorIndex(NativeState* state,v8::Isolate* isolate,v8::Local<v8::Value> value){
 if(value->IsObject())for(std::size_t at=0;at<state->cursor_tokens.size();++at)if(state->cursor_tokens[at].token.Get(isolate)->StrictEquals(value))return at;
 return state->cursor_tokens.size();
}
void CursorCreate(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);
  if(!state||!state->cursorReady()){Throw(isolate);return;}
  const auto result=state->cursors.create();
  if(!std::holds_alternative<CursorMacCapability>(result)){Throw(isolate);return;}
  const auto cap=std::get<CursorMacCapability>(result);
  struct Pending{NativeState* state;CursorMacCapability cap;bool committed=false;~Pending(){if(!committed)state->cursors.close(cap);}} pending{state,cap};
  auto token=v8::Object::New(isolate);
  if(!token->SetIntegrityLevel(isolate->GetCurrentContext(),v8::IntegrityLevel::kFrozen).FromMaybe(false)){Throw(isolate);return;}
  state->cursor_tokens.push_back({v8::Global<v8::Object>(isolate,token),cap});pending.committed=true;args.GetReturnValue().Set(token);
 }catch(...){Throw(isolate);}
}
void CursorSign(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=2||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());const auto at=CursorIndex(state,isolate,args[0]);
  std::vector<std::uint8_t> message;
  if(at==state->cursor_tokens.size()||!CursorBytes(args[1],message)){Throw(isolate);return;}
  const auto result=state->cursors.sign(state->cursor_tokens[at].capability,message);
  if(!std::holds_alternative<std::array<std::uint8_t,32>>(result)){Throw(isolate);return;}
  const auto& signature=std::get<std::array<std::uint8_t,32>>(result);
  auto buffer=v8::ArrayBuffer::New(isolate,signature.size());
  std::memcpy(buffer->GetBackingStore()->Data(),signature.data(),signature.size());
  args.GetReturnValue().Set(v8::Uint8Array::New(buffer,0,signature.size()));
 }catch(...){Throw(isolate);}
}
void CursorVerify(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=3||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());const auto at=CursorIndex(state,isolate,args[0]);
  std::vector<std::uint8_t> message,signature;
  if(at==state->cursor_tokens.size()||!CursorBytes(args[1],message)||!CursorBytes(args[2],signature)){Throw(isolate);return;}
  const auto result=state->cursors.verify(state->cursor_tokens[at].capability,message,signature);
  if(!std::holds_alternative<bool>(result)){Throw(isolate);return;}
  args.GetReturnValue().Set(v8::Boolean::New(isolate,std::get<bool>(result)));
 }catch(...){Throw(isolate);}
}
void CursorClose(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  if(args.Length()!=1||!args.Data()->IsExternal()){Throw(isolate);return;}
  auto* state=static_cast<NativeState*>(args.Data().As<v8::External>()->Value());const auto at=CursorIndex(state,isolate,args[0]);
  if(at==state->cursor_tokens.size()||!state->cursors.close(state->cursor_tokens[at].capability)){Throw(isolate);return;}
  state->cursor_tokens.erase(state->cursor_tokens.begin()+static_cast<std::ptrdiff_t>(at));args.GetReturnValue().Set(v8::Undefined(isolate));
 }catch(...){Throw(isolate);}
}
void Stats(const v8::FunctionCallbackInfo<v8::Value>& args){
 auto* isolate=args.GetIsolate();
 try{
  auto* state=State(args);if(!state){Throw(isolate);return;}
  const auto stats=state->store?state->store->stats():AgentDataStoreStats{};
  auto reply=v8::Object::New(isolate);const auto c=isolate->GetCurrentContext();
  const char* names[]={"grantReads","databaseOpens","snapshotCalls","metadataLoads","payloadReadAttempts","verifiedPayloadReads","verifiedPayloadBytes"};
  const std::uint64_t values[]={stats.grant_reads,stats.database_opens,stats.snapshot_calls,stats.metadata_loads,stats.payload_read_attempts,stats.verified_payload_reads,stats.verified_payload_bytes};
  for(unsigned i=0;i<7;++i){if(values[i]>9007199254740991ULL||!Put(c,reply,names[i],v8::Number::New(isolate,static_cast<double>(values[i])))){Throw(isolate);return;}}
  const auto hash=state->hashes.stats();
  const char* hash_names[]={"hashCreates","hashUpdates","hashFinishes","hashDiscards","hashLive"};
  const std::uint64_t hash_values[]={hash.creates,hash.updates,hash.finishes,hash.discards,hash.live};
  for(unsigned i=0;i<5;++i)if(hash_values[i]>9007199254740991ULL||!Put(c,reply,hash_names[i],v8::Number::New(isolate,static_cast<double>(hash_values[i])))){Throw(isolate);return;}
  if(!PutText(c,reply,"hashUpdatedBytes",std::to_string(hash.updated_bytes))){Throw(isolate);return;}
  const auto cursor=state->cursors.stats();
  const char* cursor_names[]={"cursorCreates","cursorSigns","cursorVerifies","cursorCloses","cursorLive","cursorRandomFills"};
  const std::uint64_t cursor_values[]={cursor.creates,cursor.signs,cursor.verifies,cursor.closes,cursor.live,cursor.random_fills};
  for(unsigned i=0;i<6;++i)if(cursor_values[i]>9007199254740991ULL||!Put(c,reply,cursor_names[i],v8::Number::New(isolate,static_cast<double>(cursor_values[i])))){Throw(isolate);return;}
  if(!PutText(c,reply,"cursorSignedBytes",std::to_string(cursor.signed_bytes))||!PutText(c,reply,"cursorVerifiedBytes",std::to_string(cursor.verified_bytes))){Throw(isolate);return;}
  args.GetReturnValue().Set(reply);
 }catch(...){Throw(isolate);}
}
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
void CloseConfiguredStdio(const v8::FunctionCallbackInfo<v8::Value>& args) {
 auto* isolate = args.GetIsolate();
 auto* state = State(args);
 if (!state || args.Length() != 0 || !state->store || state->configured_retired) {
  Throw(isolate); return;
 }
 state->configured_retired = true;
 state->grant_ready = false;
 state->index_ready = false;
 state->payload_tokens.clear();
 state->hash_tokens.clear();
 state->hashes.close();
 state->cursor_tokens.clear();
 state->cursors.closeAll();
 state->store.reset();
}
#endif
#if defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY) || defined(HEALTHMD_SYNTHETIC_INGEST_FRESH) || defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
[[maybe_unused]] // Legacy callback references remain compiled, but no legacy port is installed in this profile.
#endif
bool InstallNative(v8::Local<v8::Context> context,NativeState* state){
 auto* isolate=v8::Isolate::GetCurrent();auto object=v8::Object::New(isolate);
 const char* names[]={"loadGrant","loadSnapshot","loadRecordsSnapshot","readVerifiedArtifact","stats","loadArtifactsSnapshot"};
 const v8::FunctionCallback callbacks[]={LoadGrant,LoadSnapshot,LoadRecordsSnapshot,ReadVerifiedArtifact,Stats,LoadArtifactsSnapshot};
 for(unsigned i=0;i<6;++i){v8::Local<v8::Function> f;if(!v8::Function::New(context,callbacks[i],v8::External::New(isolate,state)).ToLocal(&f)||!Put(context,object,names[i],f))return false;}
 auto hash=v8::Object::New(isolate);
 const char* hash_names[]={"create","update","finish","discard"};
 const v8::FunctionCallback hash_callbacks[]={HashCreate,HashUpdate,HashFinish,HashDiscard};
 for(unsigned i=0;i<4;++i){v8::Local<v8::Function> f;if(!v8::Function::New(context,hash_callbacks[i],v8::External::New(isolate,state)).ToLocal(&f)||!Put(context,hash,hash_names[i],f))return false;}
#if defined(HEALTHMD_SYNTHETIC_HASH_BINDING_PROBE)
 v8::Local<v8::Function> fail_finish;
 if(!v8::Function::New(context,HashFailNextFinish,v8::External::New(isolate,state)).ToLocal(&fail_finish)||!Put(context,hash,"failNextFinish",fail_finish))return false;
#endif
 if(!hash->SetIntegrityLevel(context,v8::IntegrityLevel::kFrozen).FromMaybe(false)||!Put(context,object,"sha256",hash))return false;
 auto mac=v8::Object::New(isolate);
 const char* mac_names[]={"create","sign","verify","close"};
 const v8::FunctionCallback mac_callbacks[]={CursorCreate,CursorSign,CursorVerify,CursorClose};
 for(unsigned i=0;i<4;++i){v8::Local<v8::Function> f;if(!v8::Function::New(context,mac_callbacks[i],v8::External::New(isolate,state)).ToLocal(&f)||!Put(context,mac,mac_names[i],f))return false;}
 if(!mac->SetIntegrityLevel(context,v8::IntegrityLevel::kFrozen).FromMaybe(false)||!Put(context,object,"cursorMac",mac))return false;
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER)
 state->snapshot_barrier=SyntheticSnapshotBarrier::install(context,object);
 if(!state->snapshot_barrier)return false;
#endif
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
 v8::Local<v8::Function> close;
 if (!v8::Function::New(context, CloseConfiguredStdio, v8::External::New(isolate,state)).ToLocal(&close) ||
     !Put(context, object, "closeConfiguredStdio", close)) return false;
#endif
 return object->SetIntegrityLevel(context,v8::IntegrityLevel::kFrozen).FromMaybe(false)&&
  context->Global()->DefineOwnProperty(context,v8::String::NewFromUtf8Literal(isolate,"__healthmdAgentDataNative"),object,static_cast<v8::PropertyAttribute>(v8::ReadOnly|v8::DontDelete)).FromMaybe(false);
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
        ~TokenLifetime(){
#if defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY)
          if(state->ingest_replay)state->ingest_replay->close();
#elif defined(HEALTHMD_SYNTHETIC_INGEST_FRESH)
          if (state->ingest_fresh) state->ingest_fresh->close();
#elif defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
          if (state->ingest_upgrade) state->ingest_upgrade->close();
#endif
          state->payload_tokens.clear();state->hash_tokens.clear();state->hashes.close();state->cursor_tokens.clear();state->cursors.closeAll();}
      } token_lifetime{state}; // Reset persistent V8 identities before isolate teardown.
      node::SetProcessExitHandler(setup->env(), [&](node::Environment* env, int code) {
        explicit_exit = true;
        explicit_code = code;
        node::Stop(env);
      });
#if defined(HEALTHMD_SYNTHETIC_INGEST_REPLAY)
      state->ingest_replay=NativeIngestReplayBinding::install(setup->context());
      if(!state->ingest_replay)return 1;
#elif defined(HEALTHMD_SYNTHETIC_INGEST_FRESH)
      state->ingest_fresh = NativeIngestFreshBinding::install(setup->context());
      if (!state->ingest_fresh) return 1;
#elif defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
      state->ingest_upgrade = NativeIngestV1UpgradeBinding::install(setup->context());
      if (!state->ingest_upgrade) return 1;
#else
      if (!InstallNative(setup->context(), state)) return 1;
#endif
      const std::string_view bundle = healthmd_agent_data_bootstrap;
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
} // namespace
#if defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
static bool WriteUpgradeAudit(const V1UpgradeBindingAudit& audit) {
  constexpr int descriptor = 197;
  struct stat info {};
  if (fstat(descriptor, &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid() ||
      (info.st_mode & 0777) != 0600 || info.st_nlink != 1 || info.st_size != 0) return false;
  if (audit.events.size() > 8) return false;
  std::string bytes = "{\"migration_commits\":" + std::to_string(audit.migration_commits) +
      ",\"manifest_reads\":" + std::to_string(audit.manifest_reads) +
      ",\"incoming_reads\":" + std::to_string(audit.incoming_reads) +
      ",\"incoming_hashes\":" + std::to_string(audit.incoming_hashes) +
      ",\"promotion_commits\":" + std::to_string(audit.promotion_commits) + ",\"events\":[";
  for (const auto event : audit.events) {
    if (bytes.back() != '[') bytes += ',';
    bytes += std::to_string(static_cast<unsigned>(event));
  }
  bytes += "]}\n";
  std::string_view cursor(bytes);
  while (!cursor.empty()) {
    const auto count = write(descriptor, cursor.data(), cursor.size());
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    cursor.remove_prefix(static_cast<std::size_t>(count));
  }
  return true;
}
#endif
int main(int argc,char** argv){
 try{
  NativeState state;std::vector<std::string> arguments;
  for(int i=1;i<argc;++i)arguments.emplace_back(argv[i]);
#if defined(HEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY)
  const std::vector<std::string> exact{"mcp", "serve-data", "--database", std::string(healthmd_agent_data_database_path),
      "--grant", std::string(healthmd_agent_data_grant_path)};
  if (!arguments.empty() && arguments.front() == "--json") arguments.erase(arguments.begin());
  if (arguments != exact || isatty(STDOUT_FILENO) != 0) {
   std::fputs("healthmd: private native Agent Data stdio unavailable\n", stderr);
   return 2;
  }
  // Open through the same native owner now, before Node sees any command.
  // Keep the connection and cached grant. The normal session takes a new
  // initial snapshot rather than relying on stale preflight observations.
  auto& store = state.get();
  if (!std::holds_alternative<std::string>(store.loadGrant()) ||
      !std::holds_alternative<AgentDataCatalogSnapshot>(store.loadSnapshot())) {
   std::fputs("healthmd: private native Agent Data stdio unavailable\n", stderr);
   return 1;
  }
  arguments = {"mcp", "serve-data"};
#endif
  const int result = RunNode(arguments,&state);
#if defined(HEALTHMD_SYNTHETIC_INGEST_V1_UPGRADE)
  if (!state.ingest_upgrade || !WriteUpgradeAudit(state.ingest_upgrade->audit())) return 1;
#endif
  return result;
 }catch(...){std::fputs(kUnavailable,stderr);return 1;}
}
