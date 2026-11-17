// Actual frozen production-imported synthetic SQLite + three retained grants.
#include "agent-data-sqlite.h"
#include <simdjson.h>
#include <dirent.h>
#include <unistd.h>
#include <fcntl.h>
#include <algorithm>
#include <array>
#include <cstdio>
#include <set>
#include <stdexcept>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool v){++checks;if(!v)throw std::runtime_error("fixed native SQLite corpus mismatch");}
std::set<int> fds(){DIR* d=opendir("/dev/fd");check(d);std::set<int> result;const int own=dirfd(d);while(auto* e=readdir(d)){char* end=nullptr;const long fd=strtol(e->d_name,&end,10);if(*e->d_name&&!*end&&fd>=0&&fd!=own&&fcntl(static_cast<int>(fd),F_GETFD)>=0)result.insert(static_cast<int>(fd));}closedir(d);return result;}
using RawRow=std::array<std::optional<std::string>,6>;
std::vector<RawRow> rows(const AgentDataCatalogSnapshot& s){std::vector<RawRow> result;for(const auto& r:s.records)result.push_back({r.metric_ids_json,r.source_id,r.detail_level,r.owner_date,r.start_time,r.end_time});std::sort(result.begin(),result.end());return result;}
std::optional<std::string> text(simdjson::dom::element e){if(e.is_null())return std::nullopt;return std::string(e.get_string().value());}
}
int main(int argc,char**argv){
 try{
  check(argc==4||argc==5);simdjson::dom::parser parser;simdjson::padded_string raw=simdjson::padded_string::load(argv[1]);simdjson::dom::element expected=parser.parse(raw);
  std::string revision;for(auto row:expected["tables"]["store_meta"]["rows"].get_array())if(row.at(0).get_string().value()=="content_revision")revision=std::string(row.at(1).get_string().value());
  std::vector<RawRow> wanted;for(auto row:expected["tables"]["records"]["rows"].get_array())wanted.push_back({text(row.at(4)),text(row.at(5)),text(row.at(8)),text(row.at(9)),text(row.at(10)),text(row.at(11))});std::sort(wanted.begin(),wanted.end());check(wanted.size()==8);
  const auto before=fds();
  for(const char* name:{"empty.json","steps-only.json","full.json"}){
   {
    AgentDataSqliteCatalog store(argv[2],std::string(argv[3])+"/"+name);
    auto initial=store.stats();check(initial.grant_reads==0&&initial.database_opens==0&&initial.snapshot_calls==0&&initial.metadata_loads==0);
    const auto grant=store.loadGrant();check(std::holds_alternative<std::string>(grant));check(std::get<std::string>(grant)==expected["grant_bytes"][name].get_string().value());
    check(store.loadGrant()==grant);check(store.stats().grant_reads==1&&store.stats().database_opens==0);
    const auto first=store.loadSnapshot();check(std::holds_alternative<AgentDataCatalogSnapshot>(first));
    const auto& snap=std::get<AgentDataCatalogSnapshot>(first);check(snap.index_revision==revision&&rows(snap)==wanted);
    const auto second=store.loadSnapshot();check(std::holds_alternative<AgentDataCatalogSnapshot>(second));check(rows(std::get<AgentDataCatalogSnapshot>(second))==wanted&&std::get<AgentDataCatalogSnapshot>(second).index_revision==revision);
    const auto counts=store.stats();check(counts.grant_reads==1&&counts.database_opens==1&&counts.snapshot_calls==2&&counts.metadata_loads==2);
   }
   check(fds()==before);std::printf("native SQLite corpus: %s unfiltered8 grantReads1 dbOpens1 snapshots2 metadataLoads2\n",name);
  }
  std::printf("agent-data-sqlite: original %u corpus checks passed\n",checks);
  if(argc==5){
   const std::string failureRoot=argv[4];
   for(const auto& entry:std::array<std::pair<const char*,AgentDataStoreError>,2>{{{"database-missing",AgentDataStoreError::database_missing},{"content-revision-missing",AgentDataStoreError::store_metadata_invalid}}}){
    const auto beforeControl=fds();
    {
     const auto path=failureRoot+"/"+entry.first+"/fixture";
     AgentDataSqliteCatalog store(path+"/store.sqlite",path+"/grant.json");
     check(std::holds_alternative<std::string>(store.loadGrant()));
     const auto result=store.loadSnapshot();check(std::holds_alternative<AgentDataStoreError>(result)&&std::get<AgentDataStoreError>(result)==entry.second);
     const auto stats=store.stats();check(stats.grant_reads==1&&stats.snapshot_calls==1);
     check(stats.database_opens==(entry.second==AgentDataStoreError::database_missing?0U:1U));
    }
    check(fds()==beforeControl);std::printf("native SQLite startup control: %s exact fixed reason, noFDleak\n",entry.first);
   }
  }
  std::printf("agent-data-sqlite: %u total checks passed\n",checks);return 0;
 }catch(...){std::fprintf(stderr,"native SQLite conformance failure\n");return 1;}
}
