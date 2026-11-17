// Standalone private commit-abort control. Root admits/copies the actual first-state
// synthetic DB and verifies its full cold state after this process exits.
// No Node, paths/SQL from argv, stores, credentials, devices or production hooks.
#include "agent-data-ingest-replay.h"
#include "agent-data-ingest-replay-config.h"
#include <sys/stat.h>
#include <cstdio>
#include <cstring>
#include <iterator>
#include <memory>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>
namespace {
using namespace healthmd_conformance;
static_assert(sizeof(healthmd_ingest_replay_upload)==186);
static_assert(sizeof(healthmd_ingest_replay_database_path)>1&&sizeof(healthmd_ingest_replay_database_path)<=4097);
struct CloseDatabase {
 void operator()(sqlite3* db) const noexcept {if(db)sqlite3_close_v2(db);}
};
struct AbortState {unsigned calls=0;};
int AbortCommitExactlyOnce(void* private_data) noexcept {
 auto* state=static_cast<AbortState*>(private_data);
 ++state->calls;
 // The owning writer must attempt precisely one COMMIT. The final count also
 // rejects any unexpected retry; no SQL is executed recursively from this hook.
 return state->calls==1?1:0;
}
int run(){
 const char* path=healthmd_ingest_replay_database_path;
 if(path[0]!='/'||path[sizeof(healthmd_ingest_replay_database_path)-1]!='\0'||
    std::strlen(path)!=sizeof(healthmd_ingest_replay_database_path)-1||
    std::string_view(path).find("/.pi/rn-migration/desktop-agent-data-ingest/")==std::string_view::npos)return 1;
 struct stat before{},after{};
 if(lstat(path,&before)!=0||!S_ISREG(before.st_mode))return 1;
 AbortState abort; // Declared before every connection owner; survives all cleanup paths.
 sqlite3* raw=nullptr;
 const int opened=sqlite3_open_v2(path,&raw,SQLITE_OPEN_READWRITE|SQLITE_OPEN_FULLMUTEX|SQLITE_OPEN_NOFOLLOW,nullptr);
 std::unique_ptr<sqlite3,CloseDatabase> database(raw);
 if(opened!=SQLITE_OK||!database||lstat(path,&after)!=0||!S_ISREG(after.st_mode)||
    before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||sqlite3_busy_timeout(database.get(),5000)!=SQLITE_OK)return 1;
 sqlite3_commit_hook(database.get(),AbortCommitExactlyOnce,&abort);
 std::vector<std::uint8_t> upload(std::begin(healthmd_ingest_replay_upload),std::end(healthmd_ingest_replay_upload));
 auto adopted=NativeIngestReplay::adopt(database.release(),std::move(upload));
 auto* owner=std::get_if<std::unique_ptr<NativeIngestReplay>>(&adopted);
 if(!owner||!*owner||abort.calls!=0)return 1;
 auto snapshot=(*owner)->snapshot();auto* capability=std::get_if<IngestReplaySnapshot>(&snapshot);
 if(!capability||!*capability||abort.calls!=0)return 1;
 const auto& cap=*capability;
 auto result=(*owner)->replay(cap,cap->ownerDate(),cap->byteCountDecimal(),cap->sha256());
 const auto* outcome=std::get_if<IngestReplayFailure>(&result);
 // SQLite's hook rolls back this attempt. The writer intentionally registers
 // failed COMMIT + autocommit as private commit_unknown, never as public success.
 const bool observed=abort.calls==1&&outcome&&*outcome==IngestReplayFailure::commit_unknown;
 (*owner)->close(); // Cold inspection must happen AFTER native connection retirement.
 if(!observed)return 1;
 constexpr char proof[]=
  "{\"status\":\"passed_native_commit_abort_control\",\"commit_hook_calls\":1,"
  "\"native_outcome\":\"commit_unknown\",\"success\":false,"
  "\"cold_state\":\"pending_root_snapshot_verification\"}\n";
 if(std::fputs(proof,stdout)==EOF||std::fflush(stdout)!=0)return 1;
 return 0;
}
}
int main(int argc,char**){
 if(argc!=1)return 64;
 try {const int result=run();if(result!=0)std::fputs("native replay commit-abort control failed\n",stderr);return result;}
 catch(...){std::fputs("native replay commit-abort control failed\n",stderr);return 1;}
}
