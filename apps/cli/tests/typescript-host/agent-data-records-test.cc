// Native-only synthetic retained-capability and verified-payload tests.
#include "agent-data-sqlite.h"
#include <simdjson.h>
#include <algorithm>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <dirent.h>
#include <fcntl.h>
#include <fstream>
#include <iterator>
#include <set>
#include <stdexcept>
#include <type_traits>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool v){++checks;if(!v)throw std::runtime_error("fixed records boundary mismatch");}
std::set<int> fds(){DIR* d=opendir("/dev/fd");check(d);std::set<int> result;const int own=dirfd(d);while(auto* e=readdir(d)){char* end=nullptr;long fd=strtol(e->d_name,&end,10);if(*e->d_name&&!*end&&fd>=0&&fd!=own&&fcntl(static_cast<int>(fd),F_GETFD)>=0)result.insert(static_cast<int>(fd));}closedir(d);return result;}
using Row=std::array<std::optional<std::string>,13>;
std::optional<std::string> text(simdjson::dom::element e){return e.is_null()?std::nullopt:std::optional<std::string>(std::string(e.get_string().value()));}
std::vector<Row> rows(const AgentDataRecordsSnapshot& snapshot){std::vector<Row> result;for(const auto& r:snapshot.records)result.push_back({r.record_id,r.artifact_id,r.locator_type,r.locator_value,r.metric_ids_json,r.source_id,r.source_schema,r.source_schema_version,r.detail_level,r.owner_date,r.start_time,r.end_time,r.capture_status});std::sort(result.begin(),result.end());return result;}
AgentDataRecordsSnapshot snapshot(AgentDataSqliteCatalog& store){auto result=store.loadRecordsSnapshot();check(std::holds_alternative<AgentDataRecordsSnapshot>(result));return std::move(std::get<AgentDataRecordsSnapshot>(result));}
std::shared_ptr<const AgentDataArtifactCapability> selected(const AgentDataRecordsSnapshot& value){for(const auto& a:value.artifacts)if(a.artifact_id=="308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9"){check(a.byte_count==163&&a.capability!=nullptr);return a.capability;}throw std::runtime_error("fixed selected descriptor absent");}
bool rejected(const std::variant<std::vector<std::uint8_t>,AgentDataPayloadError>& value,AgentDataPayloadError reason){return std::holds_alternative<AgentDataPayloadError>(value)&&std::get<AgentDataPayloadError>(value)==reason;}
static_assert(!std::is_default_constructible_v<AgentDataArtifactCapability>);
}
int main(int argc,char**argv){try{
 check(argc==6);simdjson::dom::parser parser;simdjson::padded_string input=simdjson::padded_string::load(argv[1]);simdjson::dom::element expected=parser.parse(input);
 std::vector<Row> wanted;for(auto record:expected["tables"]["records"]["rows"].get_array()){
  Row row;for(unsigned i=0;i<13;++i){auto cell=record.at(i).value();if(i==7&&!cell.is_null())row[i]=std::to_string(cell.get_int64().value());else row[i]=text(cell);}wanted.push_back(std::move(row));
 }std::sort(wanted.begin(),wanted.end());
 std::ifstream fixture(argv[5],std::ios::binary);check(fixture.good());const std::vector<std::uint8_t> bytes((std::istreambuf_iterator<char>(fixture)),{});fixture.close();check(bytes.size()==163);
 const auto before=fds();
 std::shared_ptr<const AgentDataArtifactCapability> retained;
 {
  AgentDataSqliteCatalog store(argv[2],argv[3]);auto first=snapshot(store);check(rows(first)==wanted&&first.records.size()==8&&first.artifacts.size()==5);retained=selected(first);
  check(store.stats().payload_read_attempts==0&&store.stats().verified_payload_reads==0);
  check(rejected(store.readVerifiedArtifact(nullptr),AgentDataPayloadError::index_invalid));check(store.stats().payload_read_attempts==0);
  AgentDataSqliteCatalog foreign(argv[2],argv[3]);(void)snapshot(foreign);
  check(rejected(foreign.readVerifiedArtifact(retained),AgentDataPayloadError::index_invalid));check(foreign.stats().payload_read_attempts==0);
  const auto current=snapshot(store);const auto cap=selected(current);
  check(rejected(store.readVerifiedArtifact(retained),AgentDataPayloadError::index_invalid));check(store.stats().payload_read_attempts==0);
  // Catalog refresh cannot invalidate the independently minted record generation.
  check(std::holds_alternative<AgentDataCatalogSnapshot>(store.loadSnapshot()));
  auto read=store.readVerifiedArtifact(cap);check(std::holds_alternative<std::vector<std::uint8_t>>(read)&&std::get<std::vector<std::uint8_t>>(read)==bytes);
  const auto stats=store.stats();check(stats.payload_read_attempts==1&&stats.verified_payload_reads==1&&stats.verified_payload_bytes==163);
  auto again=store.readVerifiedArtifact(cap);check(std::holds_alternative<std::vector<std::uint8_t>>(again)&&std::get<std::vector<std::uint8_t>>(again)==bytes);check(store.stats().verified_payload_bytes==326);
 }
 check(fds()==before);
 {
  // The old capability retains its old owner token across owner destruction.
  AgentDataSqliteCatalog later(argv[2],argv[3]);(void)snapshot(later);check(rejected(later.readVerifiedArtifact(retained),AgentDataPayloadError::index_invalid));check(later.stats().payload_read_attempts==0);
 }
 {
  AgentDataSqliteCatalog corrupt(argv[4],argv[3]);const auto value=snapshot(corrupt);check(corrupt.stats().payload_read_attempts==0);
  const auto rejectedBytes=corrupt.readVerifiedArtifact(selected(value));check(rejected(rejectedBytes,AgentDataPayloadError::store_corrupt));
  const auto stats=corrupt.stats();check(stats.payload_read_attempts==1&&stats.verified_payload_reads==0&&stats.verified_payload_bytes==0);
 }
 check(fds()==before);std::printf("agent-data-records: %u checks passed; rich8, verified163, null/foreign/stale/retired/corrupt rejection\n",checks);return 0;
}catch(...){std::fprintf(stderr,"native records conformance failure\n");return 1;}}
