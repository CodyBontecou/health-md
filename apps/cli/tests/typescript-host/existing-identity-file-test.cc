// Kernel tests use only one freshly owned synthetic temporary directory.
#include "existing-identity-file.h"
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <filesystem>
#include <dirent.h>
#include <set>
#include <type_traits>
#include <utility>
#include <cerrno>
using namespace healthmd_conformance;
namespace {
unsigned checks=0;
void check(bool okay,const char* label){++checks;if(!okay)throw std::runtime_error(label);}
struct Fixture {
 std::string root;
 Fixture(){char name[]="/private/tmp/healthmd-identity-cap-XXXXXX";char* p=::mkdtemp(name);if(!p)throw std::runtime_error("private fixture creation");root=p;}
 ~Fixture(){std::error_code error;std::filesystem::remove_all(root,error);}
};
void firstRegularAndMissing(){
 Fixture fixture;
 auto opened=ExistingIdentityRoot::open(fixture.root);
 check(std::holds_alternative<ExistingIdentityRoot>(opened),"admit owned directory");
 auto& root=std::get<ExistingIdentityRoot>(opened);
 check(std::holds_alternative<std::monostate>(root.admitExisting()),"only missing identity returns missing");
 struct stat absent{};check(::lstat((fixture.root+"/identity.json").c_str(),&absent)<0&&errno==ENOENT,"missing creates nothing");
 const std::uint8_t expected[]={0,0xff,0x41,0x0a};
 int fd=::open((fixture.root+"/identity.json").c_str(),O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0640);
 check(fd>=0,"create synthetic bytes");
 const bool wrote=::write(fd,expected,sizeof(expected))==sizeof(expected);::close(fd);check(wrote,"write fixture");
 struct stat before{},after{};check(::stat((fixture.root+"/identity.json").c_str(),&before)==0,"capture initial metadata");
 auto admitted=root.admitExisting();check(std::holds_alternative<ExistingIdentityFile>(admitted),"admit regular file");
 const auto bytes=std::get<ExistingIdentityFile>(admitted).readAll();
 check(std::holds_alternative<std::vector<std::uint8_t>>(bytes)&&std::get<std::vector<std::uint8_t>>(bytes)==std::vector<std::uint8_t>(expected,expected+sizeof(expected)),"exact binary bytes");
 check(::stat((fixture.root+"/identity.json").c_str(),&after)==0,"capture final metadata");
 check(before.st_mode==after.st_mode&&before.st_size==after.st_size&&before.st_mtimespec.tv_sec==after.st_mtimespec.tv_sec&&before.st_mtimespec.tv_nsec==after.st_mtimespec.tv_nsec,"read preserves mode size mtime");
}
static_assert(!std::is_copy_constructible_v<ExistingIdentityRoot>);
static_assert(!std::is_copy_constructible_v<ExistingIdentityFile>);
static_assert(std::is_nothrow_move_constructible_v<ExistingIdentityRoot>);
static_assert(std::is_nothrow_move_constructible_v<ExistingIdentityFile>);
void writeFile(const std::string& path,const std::string& text){
 int fd=::open(path.c_str(),O_WRONLY|O_CREAT|O_TRUNC|O_CLOEXEC,0600);
 check(fd>=0,"open owned fixture file");const auto count=::write(fd,text.data(),text.size());::close(fd);
 check(count==static_cast<ssize_t>(text.size()),"write owned fixture file");
}
ExistingIdentityRoot rootAt(const std::string& path){
 auto result=ExistingIdentityRoot::open(path);check(std::holds_alternative<ExistingIdentityRoot>(result),"root admitted");
 return std::move(std::get<ExistingIdentityRoot>(result));
}
ExistingIdentityFile fileAt(const ExistingIdentityRoot& root,const ExistingIdentityHooks& hooks={}){
 auto result=root.admitExisting(hooks);check(std::holds_alternative<ExistingIdentityFile>(result),"file admitted");
 return std::move(std::get<ExistingIdentityFile>(result));
}
std::string read(const ExistingIdentityFile& file){
 auto result=file.readAll();check(std::holds_alternative<std::vector<std::uint8_t>>(result),"native read succeeds");
 const auto& bytes=std::get<std::vector<std::uint8_t>>(result);return {bytes.begin(),bytes.end()};
}
bool storage(const ExistingIdentityRoot::FileResult& result){return std::holds_alternative<Failure>(result)&&std::get<Failure>(result)==Failure::direct_storage_unavailable;}
std::set<int> descriptors(){
 DIR* directory=::opendir("/dev/fd");check(directory!=nullptr,"enumerate own descriptor table");const int own=::dirfd(directory);
 std::set<int> result;
 while(auto* entry=::readdir(directory)){
  char* end=nullptr;const long fd=std::strtol(entry->d_name,&end,10);
  if(*entry->d_name&&!*end&&fd>=0&&fd!=own&&::fcntl(static_cast<int>(fd),F_GETFD)>=0)result.insert(static_cast<int>(fd));
 }
 ::closedir(directory);return result;
}
void nativePathsAndTypes(){
 Fixture f;writeFile(f.root+"/identity.json","original");
 check(std::holds_alternative<Failure>(ExistingIdentityRoot::open(f.root+"/absent")),"missing root is storage failure");
 check(std::holds_alternative<Failure>(ExistingIdentityRoot::open(f.root+"/identity.json")),"regular file cannot be root");
 auto root=rootAt(f.root+"////");check(read(fileAt(root))=="original","ordinary root trailing separators");
 auto relative=std::filesystem::path(f.root).lexically_relative(std::filesystem::current_path()).native();
 check(!relative.empty()&&relative[0]!='/',"native relative path fixture");
 check(read(fileAt(rootAt(relative)))=="original","relative native root supported");
 std::string binary=f.root+"/native-";binary.push_back(static_cast<char>(0xff));
 const bool binaryCreated=::mkdir(binary.c_str(),0700)==0;
 if(binaryCreated){
  writeFile(binary+"/identity.json","native bytes");
  check(read(fileAt(rootAt(binary)))=="native bytes","kernel-supported nonUTF8 root preserved");
 }else{
  const int rejected=errno;
  check(rejected==EPERM||rejected==EILSEQ||rejected==EINVAL,"kernel rejects invalid UTF8 filename before adapter");
  check(std::holds_alternative<Failure>(ExistingIdentityRoot::open(binary)),"native nonUTF8 kernel rejection is fixed storage failure");
  std::printf("nonUTF8 filename creation unavailable on this filesystem: errno=%d; UNRUN positive existing nonUTF8 root gate (filesystem unsupported)\n",rejected);
 }
 const auto ordinary=f.root+"/ordinary";check(::mkdir(ordinary.c_str(),0700)==0,"create ordinary descendant");writeFile(ordinary+"/identity.json","native bytes");
 check(std::holds_alternative<Failure>(ExistingIdentityRoot::open("")),"empty root rejected");
 check(std::holds_alternative<Failure>(ExistingIdentityRoot::open(std::string("root\0suffix",11))),"NUL root rejected");
 check(::symlink(f.root.c_str(),(f.root+"/link").c_str())==0,"create final root symlink");
 check(std::holds_alternative<Failure>(ExistingIdentityRoot::open(f.root+"/link////")),"final root symlink trailing separators rejected");
 check(read(fileAt(rootAt(f.root+"/link/ordinary")))=="native bytes","ancestor symlink remains supported");
 check(::unlink((f.root+"/identity.json").c_str())==0,"remove regular fixture");
 check(::symlink("native-absent",(f.root+"/identity.json").c_str())==0,"create dangling identity symlink");
 check(storage(root.admitExisting()),"dangling symlink is failure not missing");
 check(::unlink((f.root+"/identity.json").c_str())==0,"remove dangling symlink");
 check(::symlink((ordinary+"/identity.json").c_str(),(f.root+"/identity.json").c_str())==0,"create regular target symlink");
 check(storage(root.admitExisting()),"identity symlink rejected");
 check(::unlink((f.root+"/identity.json").c_str())==0,"remove identity symlink");
 check(::mkdir((f.root+"/identity.json").c_str(),0700)==0,"create directory identity");check(storage(root.admitExisting()),"directory identity rejected");
 check(::rmdir((f.root+"/identity.json").c_str())==0,"remove directory identity");
 check(::mkfifo((f.root+"/identity.json").c_str(),0600)==0,"create FIFO identity");check(storage(root.admitExisting()),"FIFO rejected without reader blocking");
 // No mode/owner restriction beyond opening: existing readable file mode is preserved.
 check(::unlink((f.root+"/identity.json").c_str())==0,"remove FIFO");writeFile(f.root+"/identity.json","mode");
 check(::chmod((f.root+"/identity.json").c_str(),0444)==0&&::chmod(ordinary.c_str(),0755)==0,"set nonprivate existing modes");
 check(read(fileAt(root))=="mode"&&read(fileAt(rootAt(ordinary)))=="native bytes","no invented mode restriction");
}
void deterministicSwaps(){
 Fixture f;const auto lexical=f.root+"/selected",old=f.root+"/held";
 check(::mkdir(lexical.c_str(),0700)==0,"create selected root");writeFile(lexical+"/identity.json","held root");
 auto root=rootAt(lexical);
 ExistingIdentityHooks rootSwap;rootSwap.after_root_verified=[&]{
  check(::rename(lexical.c_str(),old.c_str())==0,"rename verified root");check(::mkdir(lexical.c_str(),0700)==0,"rebind lexical root");writeFile(lexical+"/identity.json","replacement root");
 };
 check(read(fileAt(root,rootSwap))=="held root","post-verification swap uses actual held root");
 check(storage(root.admitExisting()),"later lexical identity mismatch fails closed");
 auto replacement=rootAt(lexical);
 ExistingIdentityHooks fileSwap;fileSwap.after_file_opened=[&]{check(::rename((lexical+"/identity.json").c_str(),(lexical+"/prior.json").c_str())==0,"rename admitted file");writeFile(lexical+"/identity.json","new entry");};
 auto held=fileAt(replacement,fileSwap);check(read(held)=="replacement root","post-open entry swap preserves admitted file");
 check(read(fileAt(replacement))=="new entry","later admission uses new entry in same held root");
 writeFile(lexical+"/prior.json","in-place bytes");check(read(held)=="in-place bytes","held inode does not freeze in-place writer content");
 ExistingIdentityHooks throwRoot;throwRoot.after_root_verified=[]{throw std::runtime_error("fixed hook failure");};
 ExistingIdentityHooks throwFile;throwFile.after_file_opened=[]{throw std::runtime_error("fixed hook failure");};
 const auto before=descriptors();for(unsigned i=0;i<32;++i){check(storage(replacement.admitExisting(throwRoot)),"root hook fails closed");check(storage(replacement.admitExisting(throwFile)),"file hook fails closed");}
 check(descriptors()==before,"early hook failures leak no descriptors");
 check(::rename(lexical.c_str(),(f.root+"/replacement-held").c_str())==0,"rename before verification");
 check(::symlink(old.c_str(),lexical.c_str())==0,"replace lexical root with symlink");check(storage(replacement.admitExisting()),"lexical symlink rebind rejected");
}
void moveAndCloseOnExec(){
 Fixture f;writeFile(f.root+"/identity.json","move bytes");const auto baseline=descriptors();
 {
  auto root=rootAt(f.root);const auto rootFds=descriptors();
  check(rootFds.size()==baseline.size()+1,"one retained root descriptor");
  for(int fd:rootFds)if(!baseline.contains(fd))check((::fcntl(fd,F_GETFD)&FD_CLOEXEC)!=0,"root CLOEXEC");
  auto file=fileAt(root);const auto fileFds=descriptors();check(fileFds.size()==rootFds.size()+1,"one retained file descriptor");
  for(int fd:fileFds)if(!rootFds.contains(fd))check((::fcntl(fd,F_GETFD)&FD_CLOEXEC)!=0,"file CLOEXEC");
  auto movedRoot=std::move(root);check(storage(root.admitExisting()),"moved-from root fails closed");
  auto movedFile=std::move(file);check(std::holds_alternative<Failure>(file.readAll()),"moved-from file fails closed");check(read(movedFile)=="move bytes","moved file keeps bytes");
  auto otherRoot=rootAt(f.root);otherRoot=std::move(movedRoot);check(storage(movedRoot.admitExisting()),"move assignment clears source root");
  auto otherFile=fileAt(otherRoot);otherFile=std::move(movedFile);check(read(otherFile)=="move bytes","move assignment owns file exactly once");
  auto independent=fileAt(otherRoot);check(read(independent)==read(otherFile),"separate native admissions independent");
 }
 check(descriptors()==baseline,"all moved capabilities close exactly once");
}

}
int main(){try{firstRegularAndMissing();nativePathsAndTypes();deterministicSwaps();moveAndCloseOnExec();std::printf("existing-identity-file: %u checks passed; native path/type, deterministic race, move and descriptor gates\n",checks);return 0;}catch(const std::exception& e){std::fprintf(stderr,"identity capability test failed: %s\n",e.what());return 1;}}
