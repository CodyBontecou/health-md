// Synthetic closed rollback-store reader; no production path discovery or writes.
#include "agent-data-sqlite.h"
#include <sqlite3.h>
#include <simdjson.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <array>
#include <cerrno>
#include <cstring>
#include <mutex>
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
int authorize(void*,int action,const char* first,const char* second,const char*,const char*){
 if(action==SQLITE_SELECT||action==SQLITE_TRANSACTION)return SQLITE_OK;
 if(action==SQLITE_FUNCTION&&second&&(!std::strcmp(second,"sum")||!std::strcmp(second,"coalesce")))return SQLITE_OK;
 if(action==SQLITE_PRAGMA&&first&&!second&&(!std::strcmp(first,"application_id")||!std::strcmp(first,"user_version")||!std::strcmp(first,"journal_mode")))return SQLITE_OK;
 if(action==SQLITE_READ&&first&&second){
  if(!std::strcmp(first,"artifacts"))return std::strcmp(second,"payload")?SQLITE_OK:SQLITE_DENY;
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
AgentDataCatalogSnapshot metadata(sqlite3* db){
 AgentDataCatalogSnapshot result;
 try{Statement s(db,"SELECT value FROM store_meta WHERE key = 'content_revision'");if(!s.row())throw Error::index_invalid;result.index_revision=text(s.p,0);}
 catch(Error){throw Error::store_metadata_invalid;}
 {Statement s(db,"SELECT artifact_id, byte_count, media_type, physical_format, capture_status, record_count FROM artifacts ORDER BY artifact_id");while(s.row()){(void)text(s.p,0);integer(s.p,1);for(int i=2;i<=4;++i)(void)text(s.p,i);integer(s.p,5);}}
 {Statement s(db,"SELECT artifact_id, schema, schema_version FROM artifact_schemas ORDER BY artifact_id, position");while(s.row()){(void)text(s.p,0);(void)text(s.p,1);integer(s.p,2,true);}}
 {Statement s(db,"SELECT artifact_id, detail_level FROM artifact_detail_levels");while(s.row()){(void)text(s.p,0);(void)text(s.p,1);}}
 {Statement s(db,"SELECT record_id, artifact_id, locator_type, locator_value, metric_ids, source_id, source_schema, source_schema_version, detail_level, owner_date, start_time, end_time, capture_status FROM records");
  while(s.row()){
   for(int i=0;i<=3;++i)(void)text(s.p,i);
   AgentDataCatalogRow row;row.metric_ids_json=text(s.p,4);row.source_id=text(s.p,5);(void)text(s.p,6);integer(s.p,7,true);row.detail_level=text(s.p,8);
   row.owner_date=nullableText(s.p,9);row.start_time=nullableText(s.p,10);row.end_time=nullableText(s.p,11);(void)text(s.p,12);result.records.push_back(std::move(row));
  }
 }
 {Statement s(db,"SELECT COALESCE(SUM(ignored_count), 0), COALESCE(SUM(invalid_count), 0) FROM imports");if(!s.row())throw Error::index_invalid;for(int i=0;i<2;++i){integer(s.p,i);if(sqlite3_column_int64(s.p,i)<0)throw Error::index_invalid;}}
 return result;
}
}
struct AgentDataSqliteCatalog::Impl{
 std::string database_path,grant_path;Fd database;sqlite3* connection=nullptr;std::mutex mutex;AgentDataStoreStats counts;
 std::optional<std::variant<std::string,Error>> retainedGrant;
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
  if(sqlite3_busy_timeout(connection,5000)!=SQLITE_OK||sqlite3_set_authorizer(connection,authorize,nullptr)!=SQLITE_OK)throw Error::database_unavailable;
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
  try{verify(impl_->connection);++impl_->counts.metadata_loads;auto result=metadata(impl_->connection);exec(impl_->connection,"COMMIT");return result;}
  catch(...){sqlite3_exec(impl_->connection,"ROLLBACK",nullptr,nullptr,nullptr);throw;}
 }catch(Error error){return error;}catch(...){return Error::index_invalid;}
}
AgentDataStoreStats AgentDataSqliteCatalog::stats() const noexcept {try{std::lock_guard lock(impl_->mutex);return impl_->counts;}catch(...){return {};}}
}
