// Raw metadata only; exact expected values originate in the frozen Rust snapshot.
#include "agent-data-sqlite.h"
#include <simdjson.h>
#include <cstdio>
#include <cstdlib>
#include <dirent.h>
#include <fcntl.h>
#include <set>
#include <stdexcept>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool value){++checks;if(!value)throw std::runtime_error("fixed artifact metadata mismatch");}
std::set<int> fds(){DIR* d=opendir("/dev/fd");check(d);const int own=dirfd(d);std::set<int> result;while(auto* entry=readdir(d)){char* end=nullptr;const long fd=strtol(entry->d_name,&end,10);if(*entry->d_name&&!*end&&fd>=0&&fd!=own&&fcntl(static_cast<int>(fd),F_GETFD)>=0)result.insert(static_cast<int>(fd));}closedir(d);return result;}
std::string str(simdjson::dom::element v){return std::string(v.get_string().value());}
std::optional<std::string> number(simdjson::dom::element v){return v.is_null()?std::nullopt:std::optional<std::string>(std::to_string(v.get_int64().value()));}
void exact(const AgentDataRecordsSnapshot& snapshot,simdjson::dom::element expected){
 std::size_t at=0,schemas=0,details=0;
 for(auto row:expected["tables"]["artifacts"]["rows"].get_array()){
  check(at<snapshot.artifacts.size());const auto& artifact=snapshot.artifacts[at++];
  check(artifact.artifact_id==str(row.at(0)));check(artifact.byte_count_raw==number(row.at(1)));check(artifact.byte_count==row.at(1).get_uint64().value());check(artifact.capability!=nullptr);
  check(artifact.media_type==str(row.at(2))&&artifact.physical_format_raw==str(row.at(3))&&artifact.capture_status==str(row.at(4))&&artifact.record_count_raw==number(row.at(5)));
  std::vector<AgentDataArtifactDescriptor::SchemaRow> wantedSchemas;
  for(auto schema:expected["tables"]["artifact_schemas"]["rows"].get_array())if(str(schema.at(0))==artifact.artifact_id)wantedSchemas.push_back({str(schema.at(2)),number(schema.at(3))});
  check(artifact.schemas_raw.size()==wantedSchemas.size());for(std::size_t i=0;i<wantedSchemas.size();++i)check(artifact.schemas_raw[i].schema==wantedSchemas[i].schema&&artifact.schemas_raw[i].schema_version_raw==wantedSchemas[i].schema_version_raw);
  std::vector<std::string> wantedDetails;for(auto detail:expected["tables"]["artifact_detail_levels"]["rows"].get_array())if(str(detail.at(0))==artifact.artifact_id)wantedDetails.push_back(str(detail.at(1)));
  check(artifact.detail_levels_raw==wantedDetails);schemas+=artifact.schemas_raw.size();details+=artifact.detail_levels_raw.size();
 }
 check(at==5&&snapshot.artifacts.size()==5&&schemas==7&&details==6&&snapshot.records.size()==8);
 std::string revision;for(auto pair:expected["tables"]["store_meta"]["rows"].get_array())if(str(pair.at(0))=="content_revision")revision=str(pair.at(1));check(snapshot.index_revision==revision);
}
}
int main(int argc,char**argv){try{
 check(argc==4);simdjson::dom::parser parser;simdjson::padded_string raw=simdjson::padded_string::load(argv[1]);simdjson::dom::element expected=parser.parse(raw);const auto before=fds();
 {AgentDataSqliteCatalog store(argv[2],argv[3]);check(std::holds_alternative<std::string>(store.loadGrant()));for(unsigned i=0;i<2;++i){const auto result=store.loadRecordsSnapshot();check(std::holds_alternative<AgentDataRecordsSnapshot>(result));exact(std::get<AgentDataRecordsSnapshot>(result),expected);}const auto stats=store.stats();check(stats.grant_reads==1&&stats.database_opens==1&&stats.snapshot_calls==2&&stats.metadata_loads==2&&stats.payload_read_attempts==0&&stats.verified_payload_reads==0&&stats.verified_payload_bytes==0);}
 check(fds()==before);std::printf("agent-data-artifacts: %u checks passed; exact5headers/7schemas/6details twice metadata2 payload0\n",checks);return 0;
}catch(...){std::fprintf(stderr,"native artifact metadata conformance failure\n");return 1;}}
