// Source-adapted transaction from Health.md ingest.rs promote(), pinned in provenance.json.
// Private synthetic complete replay only. No filesystem admission, DDL, migration, new payload,
// partial uploads, arbitrary writers, credentials, or crash-durability qualification.
#include "agent-data-ingest-replay.h"
#include <CommonCrypto/CommonDigest.h>
#include <algorithm>
#include <array>
#include <bit>
#include <cstdio>
#include <ctime>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <string_view>
#include <type_traits>
#include <utility>
namespace healthmd_conformance {
namespace {
using Failure=IngestReplayFailure;
static_assert(std::is_nothrow_move_constructible_v<IngestReplayPartition>);
static_assert(std::is_nothrow_constructible_v<std::variant<IngestReplayPartition,Failure>,IngestReplayPartition&&>);
struct Rejected {};
void require(bool b){if(!b)throw Rejected{};}
struct Statement {
 sqlite3_stmt* p=nullptr;
 Statement(sqlite3* db,const char* sql){if(sqlite3_prepare_v2(db,sql,-1,&p,nullptr)!=SQLITE_OK){sqlite3_finalize(p);p=nullptr;throw Rejected{};}}
 ~Statement(){sqlite3_finalize(p);}
 Statement(const Statement&)=delete;
 void text(int at,std::string_view v){require(v.size()<=static_cast<std::size_t>(std::numeric_limits<int>::max()));require(sqlite3_bind_text(p,at,v.data(),static_cast<int>(v.size()),SQLITE_TRANSIENT)==SQLITE_OK);}
 bool row(){const int s=sqlite3_step(p);require(s==SQLITE_ROW||s==SQLITE_DONE);return s==SQLITE_ROW;}
 std::string textAt(int at){require(sqlite3_column_type(p,at)==SQLITE_TEXT);const int n=sqlite3_column_bytes(p,at);const auto* v=sqlite3_column_text(p,at);require(n>=0&&(n==0||v));return std::string(v?reinterpret_cast<const char*>(v):"",static_cast<std::size_t>(n));}
 sqlite3_int64 integer(int at){require(sqlite3_column_type(p,at)==SQLITE_INTEGER);return sqlite3_column_int64(p,at);}
};
void exec(sqlite3* db,const char* sql){require(sqlite3_exec(db,sql,nullptr,nullptr,nullptr)==SQLITE_OK);}
sqlite3_int64 integer(sqlite3* db,const char* sql){Statement q(db,sql);require(q.row());auto v=q.integer(0);require(!q.row());return v;}
std::string text(sqlite3* db,const char* sql){Statement q(db,sql);require(q.row());auto v=q.textAt(0);require(!q.row());return v;}
std::string quote(std::string_view name){std::string out="\"";for(char c:name){out+=c;if(c=='\"')out+=c;}return out+'\"';}
struct Digest {
 CC_SHA256_CTX ctx{};std::size_t consumed=0;
 Digest(){require(CC_SHA256_Init(&ctx)==1);}
 void bytes(const void* p,std::size_t n){require(n<=1048576-consumed);consumed+=n;if(n)require(CC_SHA256_Update(&ctx,p,static_cast<CC_LONG>(n))==1);}
 void number(std::uint64_t n){std::array<unsigned char,8>b{};for(unsigned i=0;i<8;++i)b[7-i]=static_cast<unsigned char>(n>>(8*i));bytes(b.data(),b.size());}
 void frame(const void* p,std::size_t n){number(n);bytes(p,n);}
 void frame(std::string_view s){frame(s.data(),s.size());}
 std::string finish(){std::array<unsigned char,CC_SHA256_DIGEST_LENGTH>b{};require(CC_SHA256_Final(b.data(),&ctx)==1);constexpr char hex[]="0123456789abcdef";std::string out;out.reserve(64);for(auto c:b){out+=hex[c>>4];out+=hex[c&15];}return out;}
};
std::string payloadDigest(const std::vector<std::uint8_t>& bytes){Digest h;h.bytes(bytes.data(),bytes.size());return h.finish();}
std::string fingerprint(sqlite3* db){
 // Schema + every typed non-sequence cell. sqlite_sequence is checked separately, exact1->2.
 Digest h;Statement schema(db,"SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_master ORDER BY type,name");
 std::vector<std::string> tables;
 while(schema.row()){
  const auto type=schema.textAt(0),name=schema.textAt(1);require(type!="trigger"&&type!="view");
  for(int n=0;n<4;++n)h.frame(schema.textAt(n));
  if(type=="table"&&name!="sqlite_sequence")tables.push_back(name);
 }
 const std::vector<std::string> allowed={"artifact_detail_levels","artifact_schemas","artifact_sources","artifacts","imports","ingested_partitions","records","store_meta","supersessions"};
 require(tables==allowed);
 for(const auto& name:tables){
  h.frame(name);const auto quoted=quote(name);Statement columns(db,("PRAGMA table_info("+quoted+")").c_str());int count=0;while(columns.row())++count;require(count>0&&count<=32);
  std::string sql="SELECT * FROM "+quoted+" ORDER BY ";for(int n=1;n<=count;++n){if(n!=1)sql+=',';sql+=std::to_string(n);}Statement rows(db,sql.c_str());
  while(rows.row()){
   h.number(static_cast<std::uint64_t>(count));
   for(int n=0;n<count;++n){const int type=sqlite3_column_type(rows.p,n);h.number(static_cast<std::uint64_t>(type));
    if(type==SQLITE_NULL)continue;
    if(type==SQLITE_INTEGER){h.number(static_cast<std::uint64_t>(sqlite3_column_int64(rows.p,n)));continue;}
    if(type==SQLITE_FLOAT){h.number(std::bit_cast<std::uint64_t>(sqlite3_column_double(rows.p,n)));continue;}
    require(type==SQLITE_TEXT||type==SQLITE_BLOB);const int size=sqlite3_column_bytes(rows.p,n);require(size>=0&&size<=1048576);
    const void* p=type==SQLITE_TEXT?static_cast<const void*>(sqlite3_column_text(rows.p,n)):sqlite3_column_blob(rows.p,n);require(size==0||p);h.frame(p,static_cast<std::size_t>(size));
   }
  }
 }
 return h.finish();
}
void sequence(sqlite3* db,sqlite3_int64 expected){Statement s(db,"SELECT name,seq FROM sqlite_sequence ORDER BY name");require(s.row()&&s.textAt(0)=="ingested_partitions"&&s.integer(1)==expected&&!s.row());}
std::string utcNow(){
 timespec ts{};require(clock_gettime(CLOCK_REALTIME,&ts)==0&&ts.tv_nsec>=0&&ts.tv_nsec<1000000000);tm time{};require(gmtime_r(&ts.tv_sec,&time));
 const int year=time.tm_year+1900;require(year>=0&&year<=9999);char base[32];const int n=std::snprintf(base,sizeof base,"%04d-%02d-%02dT%02d:%02d:%02d",year,time.tm_mon+1,time.tm_mday,time.tm_hour,time.tm_min,time.tm_sec);require(n==19);
 std::string out(base,19);char frac[16];
 if(ts.tv_nsec){int digits=ts.tv_nsec%1000000==0?3:ts.tv_nsec%1000==0?6:9;long value=digits==3?ts.tv_nsec/1000000:digits==6?ts.tv_nsec/1000:ts.tv_nsec;const int m=std::snprintf(frac,sizeof frac,".%0*ld",digits,value);require(m==digits+1);out.append(frac,static_cast<std::size_t>(m));}
 return out+"+00:00";
}
// Literal owning SQL, with Rust string continuation whitespace removed ONLY.
constexpr char kPartitionStatement[]=
 "INSERT INTO ingested_partitions "
 "(revision_id, owner_date, completeness, covered_owner_dates, byte_count, accepted_at) "
 "VALUES (?1, ?2, ?3, ?4, ?5, ?6) "
 "ON CONFLICT(revision_id) DO UPDATE SET "
 "completeness = CASE WHEN excluded.completeness = 'complete' "
 "THEN 'complete' ELSE ingested_partitions.completeness END, "
 "covered_owner_dates = CASE WHEN excluded.completeness = 'partial' "
 "AND ingested_partitions.completeness = 'partial' "
 "THEN excluded.covered_owner_dates "
 "ELSE ingested_partitions.covered_owner_dates END";
}
struct NativeIngestReplay::Impl {
 std::mutex mutex;sqlite3* db;std::vector<std::uint8_t> bytes;
 std::shared_ptr<const void> owner=std::make_shared<const unsigned char>(0);
 std::string state,date,digest,count;bool closed=false,used=false;
 explicit Impl(sqlite3* d,std::vector<std::uint8_t> b):db(d),bytes(std::move(b)){}
 ~Impl(){if(db)sqlite3_close_v2(db);}
 void verify(sqlite3_int64 seq,bool inside_transaction=false){
  require(db&&!closed&&sqlite3_get_autocommit(db)==(inside_transaction?0:1));
  require(sqlite3_db_readonly(db,"main")==0&&integer(db,"PRAGMA user_version")==2);
  require(integer(db,"SELECT count(*) FROM pragma_database_list WHERE name NOT IN ('main','temp')")==0);
  require(integer(db,"SELECT count(*) FROM pragma_database_list WHERE name='main'")==1);
  require(integer(db,"SELECT count(*) FROM sqlite_temp_master")==0);
  require(integer(db,"SELECT count(*) FROM artifacts")==1&&integer(db,"SELECT count(*) FROM ingested_partitions")==1);
  sequence(db,seq);
  Statement a(db,"SELECT artifact_id,byte_count,media_type,physical_format,capture_status,payload FROM artifacts");require(a.row());
  require(a.textAt(0)==digest&&a.integer(1)==static_cast<sqlite3_int64>(bytes.size())&&a.textAt(2)=="application/json"&&a.textAt(3)=="json"&&a.textAt(4)=="complete");
  require(sqlite3_column_type(a.p,5)==SQLITE_BLOB&&sqlite3_column_bytes(a.p,5)==static_cast<int>(bytes.size()));const auto* raw=static_cast<const std::uint8_t*>(sqlite3_column_blob(a.p,5));require(raw&&std::equal(bytes.begin(),bytes.end(),raw));require(!a.row());
  Statement p(db,"SELECT revision_id,owner_date,completeness,covered_owner_dates,byte_count FROM ingested_partitions");require(p.row());require(p.textAt(0)==digest&&p.textAt(1)==date&&p.textAt(2)=="complete"&&sqlite3_column_type(p.p,3)==SQLITE_NULL&&p.integer(4)==static_cast<sqlite3_int64>(bytes.size())&&!p.row());
  Statement schema(db,"SELECT artifact_id,position,schema,schema_version FROM artifact_schemas");require(schema.row()&&schema.textAt(0)==digest&&schema.integer(1)==0&&schema.textAt(2)=="healthmd.health_data"&&schema.integer(3)==8&&!schema.row());
  Statement authority(db,"SELECT revision_id,completeness,covered_owner_dates FROM ingested_partitions WHERE owner_date=?1 ORDER BY CASE completeness WHEN 'complete' THEN 0 ELSE 1 END, ingest_sequence DESC LIMIT 1");authority.text(1,date);require(authority.row()&&authority.textAt(0)==digest&&authority.textAt(1)=="complete"&&sqlite3_column_type(authority.p,2)==SQLITE_NULL&&!authority.row());
 }
};
NativeIngestReplaySnapshot::NativeIngestReplaySnapshot(std::shared_ptr<const void> o,std::string s,std::string d,std::string c,std::string h):owner_(std::move(o)),state_(std::move(s)),owner_date_(std::move(d)),byte_count_(std::move(c)),digest_(std::move(h)){}
NativeIngestReplay::NativeIngestReplay(std::unique_ptr<Impl> p):impl_(std::move(p)){}
NativeIngestReplay::~NativeIngestReplay()=default;
std::variant<std::unique_ptr<NativeIngestReplay>,Failure> NativeIngestReplay::adopt(sqlite3* db,std::vector<std::uint8_t> bytes) noexcept {
 // Ownership is transferred immediately, even if allocation/admission fails.
 struct Close{void operator()(sqlite3* p)const noexcept{if(p)sqlite3_close_v2(p);}};std::unique_ptr<sqlite3,Close> incoming(db);
 try{
  require(db&&!bytes.empty()&&bytes.size()==186&&sqlite3_get_autocommit(db)!=0&&sqlite3_next_stmt(db,nullptr)==nullptr);
  auto p=std::make_unique<Impl>(db,std::move(bytes));incoming.release();p->digest=payloadDigest(p->bytes);p->count=std::to_string(p->bytes.size());
  p->date=text(db,"SELECT owner_date FROM ingested_partitions");require(p->date=="2026-03-15");
  p->verify(1);p->state=fingerprint(db);
  return std::unique_ptr<NativeIngestReplay>(new NativeIngestReplay(std::move(p)));
 }catch(const Rejected&){return Failure::outside_scope;}catch(...){return Failure::unavailable;}
}
std::variant<IngestReplaySnapshot,Failure> NativeIngestReplay::snapshot() noexcept {
 try{std::lock_guard lock(impl_->mutex);require(!impl_->closed&&!impl_->used);impl_->verify(1);require(fingerprint(impl_->db)==impl_->state);
  return IngestReplaySnapshot(new NativeIngestReplaySnapshot(impl_->owner,impl_->state,impl_->date,impl_->count,impl_->digest));
 }catch(...){return Failure::outside_scope;}
}
std::variant<std::vector<std::uint8_t>,Failure> NativeIngestReplay::readUpload(const IngestReplaySnapshot& s) noexcept {
 try{std::lock_guard lock(impl_->mutex);require(!impl_->closed&&!impl_->used&&s&&s->owner_.get()==impl_->owner.get()&&s->state_==impl_->state);return impl_->bytes;}
 catch(...){return Failure::outside_scope;}
}
std::variant<IngestReplayPartition,Failure> NativeIngestReplay::replay(const IngestReplaySnapshot& s,const std::string& date,const std::string& count,const std::string& digest) noexcept {
 std::unique_lock<std::mutex> lock;bool transaction=false;
 try{
  lock=std::unique_lock<std::mutex>(impl_->mutex);
  if(impl_->closed||impl_->used||!s||s->owner_.get()!=impl_->owner.get()||s->state_!=impl_->state||date!=impl_->date||count!=impl_->count||digest!=impl_->digest)return Failure::outside_scope;
  impl_->verify(1);
  // All result allocation precedes the transaction; success conversion is statically noexcept.
  IngestReplayPartition result{impl_->date,impl_->digest,impl_->count,true,false};
  exec(impl_->db,"BEGIN");transaction=true;
  // Locking read inside the exact transaction verifies no intervening owner mutation.
  impl_->verify(1,true);require(fingerprint(impl_->db)==impl_->state);require(payloadDigest(impl_->bytes)==digest);
  Statement insert(impl_->db,kPartitionStatement);insert.text(1,digest);insert.text(2,date);insert.text(3,"complete");require(sqlite3_bind_null(insert.p,4)==SQLITE_OK);require(sqlite3_bind_int64(insert.p,5,static_cast<sqlite3_int64>(impl_->bytes.size()))==SQLITE_OK);insert.text(6,utcNow());require(!insert.row());
  impl_->verify(2,true);require(fingerprint(impl_->db)==impl_->state);
  const int committed=sqlite3_exec(impl_->db,"COMMIT",nullptr,nullptr,nullptr);
  if(committed!=SQLITE_OK){
   if(sqlite3_get_autocommit(impl_->db)!=0){transaction=false;impl_->used=true;return Failure::commit_unknown;}
   throw Rejected{};
  }
  transaction=false;impl_->used=true;
  return std::move(result);
 }catch(...){
  if(transaction&&sqlite3_exec(impl_->db,"ROLLBACK",nullptr,nullptr,nullptr)!=SQLITE_OK){impl_->used=true;return Failure::commit_unknown;}
  return Failure::unavailable;
 }
}
void NativeIngestReplay::close() noexcept {
 try{std::lock_guard lock(impl_->mutex);if(!impl_->closed){impl_->closed=true;impl_->bytes.clear();if(impl_->db){sqlite3_close_v2(impl_->db);impl_->db=nullptr;}}}catch(...){}
}
}
