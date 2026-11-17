// Synthetic closed rollback-store reader; no production path discovery or writes.
#include "agent-data-sqlite.h"
#include <sqlite3.h>
#include <CommonCrypto/CommonDigest.h>
#include <limits>
#include <simdjson.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <array>
#include <cerrno>
#include <cstring>
#include <mutex>
#include <map>
#include <utility>
namespace healthmd_conformance {
namespace {
using Error=AgentDataStoreError;
constexpr std::size_t grantLimit=1048576;
struct Fd{int fd=-1;~Fd(){if(fd>=0)::close(fd);}};
bool nativePath(const std::string& p){return !p.empty()&&p[0]=='/'&&p.find('\0')==std::string::npos;}
int admit(const std::string& p){
 if(!nativePath(p))return -1;
 int fd;do{fd=::open(p.c_str(),O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);}while(fd<0&&errno==EINTR);
 if(fd<0)return -1;struct stat info{};
 if(::fstat(fd,&info)!=0||!S_ISREG(info.st_mode)){::close(fd);return -1;}return fd;
}
struct Statement{
 sqlite3_stmt* p=nullptr;
 Statement(sqlite3* db,const char* sql){if(sqlite3_prepare_v2(db,sql,-1,&p,nullptr)!=SQLITE_OK)throw Error::index_invalid;}
 ~Statement(){if(p)sqlite3_finalize(p);}
 bool row(){const int rc=sqlite3_step(p);if(rc==SQLITE_ROW)return true;if(rc==SQLITE_DONE)return false;throw Error::index_invalid;}
};
void type(sqlite3_stmt* p,int col,int expected){if(sqlite3_column_type(p,col)!=expected)throw Error::index_invalid;}
std::string text(sqlite3_stmt* p,int col){
 type(p,col,SQLITE_TEXT);const auto* value=sqlite3_column_text(p,col);const int size=sqlite3_column_bytes(p,col);
 if(!value)throw Error::index_invalid;
 if(!simdjson::validate_utf8(reinterpret_cast<const char*>(value),static_cast<std::size_t>(size)))throw Error::index_invalid;
 return {reinterpret_cast<const char*>(value),static_cast<std::size_t>(size)};
}
std::optional<std::string> nullableText(sqlite3_stmt* p,int col){if(sqlite3_column_type(p,col)==SQLITE_NULL)return std::nullopt;return text(p,col);}
void integer(sqlite3_stmt* p,int col,bool nullable=false){if(nullable&&sqlite3_column_type(p,col)==SQLITE_NULL)return;type(p,col,SQLITE_INTEGER);}
struct Authorization{bool payload=false;};
int authorize(void* context,int action,const char* first,const char* second,const char*,const char*){
 if(action==SQLITE_SELECT||action==SQLITE_TRANSACTION)return SQLITE_OK;
 if(action==SQLITE_FUNCTION&&second&&(!std::strcmp(second,"sum")||!std::strcmp(second,"coalesce")))return SQLITE_OK;
 if(action==SQLITE_PRAGMA&&first&&!second&&(!std::strcmp(first,"application_id")||!std::strcmp(first,"user_version")||!std::strcmp(first,"journal_mode")))return SQLITE_OK;
 if(action==SQLITE_READ&&first&&second){
  if(!std::strcmp(first,"artifacts"))return std::strcmp(second,"payload")||static_cast<Authorization*>(context)->payload?SQLITE_OK:SQLITE_DENY;
  if(!std::strcmp(first,"store_meta")||!std::strcmp(first,"artifact_schemas")||!std::strcmp(first,"artifact_detail_levels")||!std::strcmp(first,"records")||!std::strcmp(first,"imports"))return SQLITE_OK;
 }
 return SQLITE_DENY;
}
void exec(sqlite3* db,const char* sql){if(sqlite3_exec(db,sql,nullptr,nullptr,nullptr)!=SQLITE_OK)throw Error::index_invalid;}
std::int64_t pragma(sqlite3* db,const char* sql){Statement s(db,sql);if(!s.row())throw Error::database_unavailable;integer(s.p,0);return sqlite3_column_int64(s.p,0);}
void verify(sqlite3* db){
 const auto application=pragma(db,"PRAGMA application_id"),version=pragma(db,"PRAGMA user_version");
 if(application!=0x484d4441||version==0)throw Error::database_not_healthmd;
 if(version>2)throw Error::database_newer;
}
AgentDataRecordsSnapshot metadata(sqlite3* db){
 AgentDataRecordsSnapshot result;
 try{Statement s(db,"SELECT value FROM store_meta WHERE key = 'content_revision'");if(!s.row())throw Error::index_invalid;result.index_revision=text(s.p,0);}
 catch(Error){throw Error::store_metadata_invalid;}
 {Statement s(db,"SELECT artifact_id, byte_count, media_type, physical_format, capture_status, record_count FROM artifacts ORDER BY artifact_id");while(s.row()){
  AgentDataArtifactDescriptor artifact;artifact.artifact_id=text(s.p,0);integer(s.p,1);const auto count=sqlite3_column_int64(s.p,1);artifact.byte_count=count<0?0U:static_cast<std::uint64_t>(count);artifact.byte_count_raw=std::to_string(count);
  artifact.media_type=text(s.p,2);artifact.physical_format_raw=text(s.p,3);artifact.capture_status=text(s.p,4);integer(s.p,5);artifact.record_count_raw=std::to_string(sqlite3_column_int64(s.p,5));result.artifacts.push_back(std::move(artifact));
 }}
 std::map<std::string,std::vector<AgentDataArtifactDescriptor::SchemaRow>> schemas;
 {Statement s(db,"SELECT artifact_id, schema, schema_version FROM artifact_schemas ORDER BY artifact_id, position");while(s.row()){
  const auto id=text(s.p,0);AgentDataArtifactDescriptor::SchemaRow row;row.schema=text(s.p,1);integer(s.p,2,true);if(sqlite3_column_type(s.p,2)!=SQLITE_NULL)row.schema_version_raw=std::to_string(sqlite3_column_int64(s.p,2));schemas[id].push_back(std::move(row));
 }}
 std::map<std::string,std::vector<std::string>> details;
 {Statement s(db,"SELECT artifact_id, detail_level FROM artifact_detail_levels");while(s.row()){const auto id=text(s.p,0);details[id].push_back(text(s.p,1));}}
 // Preserve query row order and raw values; portable policy normalizes recognized levels.
 for(auto& artifact:result.artifacts){
  if(auto found=schemas.find(artifact.artifact_id);found!=schemas.end()){artifact.schemas_raw=std::move(found->second);schemas.erase(found);}
  if(auto found=details.find(artifact.artifact_id);found!=details.end()){artifact.detail_levels_raw=std::move(found->second);details.erase(found);}
 }
 {Statement s(db,"SELECT record_id, artifact_id, locator_type, locator_value, metric_ids, source_id, source_schema, source_schema_version, detail_level, owner_date, start_time, end_time, capture_status FROM records");
  while(s.row()){
   AgentDataIndexedRecord row;row.record_id=text(s.p,0);row.artifact_id=text(s.p,1);row.locator_type=text(s.p,2);row.locator_value=text(s.p,3);
   row.metric_ids_json=text(s.p,4);row.source_id=text(s.p,5);row.source_schema=text(s.p,6);integer(s.p,7,true);if(sqlite3_column_type(s.p,7)!=SQLITE_NULL)row.source_schema_version=std::to_string(sqlite3_column_int64(s.p,7));row.detail_level=text(s.p,8);
   row.owner_date=nullableText(s.p,9);row.start_time=nullableText(s.p,10);row.end_time=nullableText(s.p,11);row.capture_status=text(s.p,12);result.records.push_back(std::move(row));
  }
 }
 {Statement s(db,"SELECT COALESCE(SUM(ignored_count), 0), COALESCE(SUM(invalid_count), 0) FROM imports");if(!s.row())throw Error::index_invalid;for(int i=0;i<2;++i){integer(s.p,i);if(sqlite3_column_int64(s.p,i)<0)throw Error::index_invalid;}}
 return result;
}
}
struct AgentDataSqliteCatalog::Impl{
 std::string database_path,grant_path;Fd database;sqlite3* connection=nullptr;std::mutex mutex;AgentDataStoreStats counts;
 std::optional<std::variant<std::string,Error>> retainedGrant;
 Authorization authorization;
 std::shared_ptr<const void> owner=std::make_shared<const unsigned char>(0);
 std::uint64_t generation=0;
 Impl(std::string d,std::string g):database_path(std::move(d)),grant_path(std::move(g)){}
 ~Impl(){if(connection)sqlite3_close(connection);}
 void open(){
  if(connection)return;
  if(database.fd<0){
   // Mirrors Rust validated_database_path's initial symlink_metadata failure.
   // This observation is diagnostic ordering, not general path-race admission.
   struct stat observed{};
   if(::lstat(database_path.c_str(),&observed)!=0)throw Error::database_missing;
   database.fd=admit(database_path);
  }
  if(database.fd<0)throw Error::database_unavailable;
  ++counts.database_opens;const auto path="/dev/fd/"+std::to_string(database.fd);
  sqlite3* candidate=nullptr;
  if(sqlite3_open_v2(path.c_str(),&candidate,SQLITE_OPEN_READONLY|SQLITE_OPEN_NOMUTEX,nullptr)!=SQLITE_OK){if(candidate)sqlite3_close(candidate);throw Error::database_unavailable;}
  connection=candidate;
  if(sqlite3_busy_timeout(connection,5000)!=SQLITE_OK||sqlite3_set_authorizer(connection,authorize,&authorization)!=SQLITE_OK)throw Error::database_unavailable;
 }
};
AgentDataSqliteCatalog::AgentDataSqliteCatalog(std::string d,std::string g):impl_(std::make_unique<Impl>(std::move(d),std::move(g))){}
AgentDataSqliteCatalog::~AgentDataSqliteCatalog()=default;
std::variant<std::string,Error> AgentDataSqliteCatalog::loadGrant() noexcept {
 try{
  std::lock_guard lock(impl_->mutex);if(impl_->retainedGrant)return *impl_->retainedGrant;
  std::variant<std::string,Error> result=Error::grant_unavailable;
  try{
   Fd fd;fd.fd=admit(impl_->grant_path);if(fd.fd<0)throw Error::grant_unavailable;
   struct stat info{};if(::fstat(fd.fd,&info)!=0)throw Error::grant_unavailable;
   if(info.st_size>static_cast<off_t>(grantLimit))throw Error::grant_too_large;
   ++impl_->counts.grant_reads;std::string bytes;std::array<char,65536> buffer{};
   for(;;){const auto count=::read(fd.fd,buffer.data(),buffer.size());if(count<0){if(errno==EINTR)continue;throw Error::grant_unavailable;}if(count==0)break;if(bytes.size()+static_cast<std::size_t>(count)>grantLimit)throw Error::grant_too_large;bytes.append(buffer.data(),static_cast<std::size_t>(count));}
   if(!simdjson::validate_utf8(bytes.data(),bytes.size()))throw Error::grant_invalid_json;
   result=std::move(bytes);
  }catch(Error error){result=error;}
  impl_->retainedGrant=result;return result;
 }catch(...){return Error::grant_unavailable;}
}
std::variant<AgentDataCatalogSnapshot,Error> AgentDataSqliteCatalog::loadSnapshot() noexcept {
 try{
  std::lock_guard lock(impl_->mutex);++impl_->counts.snapshot_calls;impl_->open();
  exec(impl_->connection,"BEGIN");
  try{verify(impl_->connection);++impl_->counts.metadata_loads;auto rich=metadata(impl_->connection);AgentDataCatalogSnapshot result;result.index_revision=std::move(rich.index_revision);for(auto& row:rich.records)result.records.push_back(std::move(static_cast<AgentDataCatalogRow&>(row)));exec(impl_->connection,"COMMIT");return result;}
  catch(...){sqlite3_exec(impl_->connection,"ROLLBACK",nullptr,nullptr,nullptr);throw;}
 }catch(Error error){return error;}catch(...){return Error::index_invalid;}
}
std::variant<AgentDataRecordsSnapshot,Error> AgentDataSqliteCatalog::loadRecordsSnapshot() noexcept {
 try{
  std::lock_guard lock(impl_->mutex);++impl_->counts.snapshot_calls;
  if(impl_->generation==std::numeric_limits<std::uint64_t>::max())return Error::index_invalid;
  impl_->open();exec(impl_->connection,"BEGIN");
  try{
   verify(impl_->connection);++impl_->counts.metadata_loads;auto result=metadata(impl_->connection);
   const auto next=impl_->generation+1;
   for(auto& artifact:result.artifacts)artifact.capability=std::shared_ptr<const AgentDataArtifactCapability>(new AgentDataArtifactCapability(impl_->owner,next,artifact.artifact_id,artifact.byte_count));
   exec(impl_->connection,"COMMIT");impl_->generation=next;return result;
  }catch(...){sqlite3_exec(impl_->connection,"ROLLBACK",nullptr,nullptr,nullptr);throw;}
 }catch(Error error){return error;}catch(...){return Error::index_invalid;}
}
std::variant<std::vector<std::uint8_t>,AgentDataPayloadError> AgentDataSqliteCatalog::readVerifiedArtifact(const std::shared_ptr<const AgentDataArtifactCapability>& capability) noexcept {
 try{
  std::lock_guard lock(impl_->mutex);
  // Retained token lifetime prevents address reuse from admitting another store.
  if(!capability||capability->owner_.get()!=impl_->owner.get()||capability->generation_!=impl_->generation||!impl_->connection)return AgentDataPayloadError::index_invalid;
  ++impl_->counts.payload_read_attempts;
  struct PayloadScope{Authorization& auth;explicit PayloadScope(Authorization& a):auth(a){auth.payload=true;}~PayloadScope(){auth.payload=false;}} scope(impl_->authorization);
  Statement statement(impl_->connection,"SELECT payload, byte_count FROM artifacts WHERE artifact_id = ?1");
  if(capability->artifact_id_.size()>static_cast<std::size_t>(std::numeric_limits<int>::max())||sqlite3_bind_text(statement.p,1,capability->artifact_id_.data(),static_cast<int>(capability->artifact_id_.size()),SQLITE_TRANSIENT)!=SQLITE_OK||!statement.row())return AgentDataPayloadError::index_invalid;
  if(sqlite3_column_type(statement.p,0)!=SQLITE_BLOB||sqlite3_column_type(statement.p,1)!=SQLITE_INTEGER)return AgentDataPayloadError::index_invalid;
  const auto signedCount=sqlite3_column_int64(statement.p,1);const auto storedCount=signedCount<0?0U:static_cast<std::uint64_t>(signedCount);
  const auto size=sqlite3_column_bytes(statement.p,0);const auto* raw=static_cast<const std::uint8_t*>(sqlite3_column_blob(statement.p,0));
  if(size<0||(size>0&&!raw))return AgentDataPayloadError::index_invalid;
  if(storedCount!=capability->byte_count_||static_cast<std::uint64_t>(size)!=capability->byte_count_)return AgentDataPayloadError::store_corrupt;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  if(!CC_SHA256(raw,static_cast<CC_LONG>(size),digest))return AgentDataPayloadError::index_invalid;
  constexpr char hex[]="0123456789abcdef";std::string hash;hash.reserve(CC_SHA256_DIGEST_LENGTH*2);
  for(unsigned char byte:digest){hash.push_back(hex[byte>>4]);hash.push_back(hex[byte&15]);}
  if(hash!=capability->artifact_id_)return AgentDataPayloadError::store_corrupt;
  std::vector<std::uint8_t> bytes;if(size>0)bytes.assign(raw,raw+size);
  if(impl_->counts.verified_payload_bytes>std::numeric_limits<std::uint64_t>::max()-bytes.size())return AgentDataPayloadError::index_invalid;
  ++impl_->counts.verified_payload_reads;impl_->counts.verified_payload_bytes+=bytes.size();return bytes;
 }catch(...){return AgentDataPayloadError::index_invalid;}
}
AgentDataStoreStats AgentDataSqliteCatalog::stats() const noexcept {try{std::lock_guard lock(impl_->mutex);return impl_->counts;}catch(...){return {};}}
}
