// Existing-only synthetic native capability. No discovery, decoding or mutation.
#include "existing-identity-file.h"
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <array>
#include <cerrno>
#include <limits>
#include <utility>
namespace healthmd_conformance {
namespace {
constexpr Failure unavailable=Failure::direct_storage_unavailable;
struct Fd {
 int value=-1;
 explicit Fd(int fd):value(fd){}
 ~Fd(){if(value>=0)::close(value);}
 int release(){return std::exchange(value,-1);}
};
int openRoot(const std::string& path) {
 int result;
 do {result=::open(path.c_str(),O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);}while(result<0&&errno==EINTR);
 return result;
}
}
struct ExistingIdentityRoot::Impl {
 Fd root;
 std::string path;
 dev_t device;
 ino_t inode;
#if defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION)
 std::shared_ptr<std::mutex> publication_gate=std::make_shared<std::mutex>();
#endif
 Impl(int fd,std::string p,const struct stat& info):root(fd),path(std::move(p)),device(info.st_dev),inode(info.st_ino){}
};
ExistingIdentityRoot::ExistingIdentityRoot(std::unique_ptr<Impl> p) noexcept:impl_(std::move(p)){}
ExistingIdentityRoot::~ExistingIdentityRoot()=default;
ExistingIdentityRoot::ExistingIdentityRoot(ExistingIdentityRoot&&) noexcept=default;
ExistingIdentityRoot& ExistingIdentityRoot::operator=(ExistingIdentityRoot&&) noexcept=default;
ExistingIdentityRoot::OpenResult ExistingIdentityRoot::open(std::string path) noexcept {
 try {
  if(path.empty()||path.find('\0')!=std::string::npos)return unavailable;
  while(path.size()>1&&path.back()=='/')path.pop_back();
  Fd fd(openRoot(path));struct stat info{};
  if(fd.value<0||::fstat(fd.value,&info)!=0||!S_ISDIR(info.st_mode))return unavailable;
  // Construct before transferring descriptor ownership so allocation failure closes it.
  auto p=std::make_unique<Impl>(-1,std::move(path),info);
  p->root.value=fd.release();
  return ExistingIdentityRoot(std::move(p));
 }catch(...){return unavailable;}
}
ExistingIdentityRoot::FileResult ExistingIdentityRoot::admitExisting(const ExistingIdentityHooks& hooks) const noexcept {
 try {
  if(!impl_)return unavailable;
  Fd observed(openRoot(impl_->path));struct stat info{};
  if(observed.value<0||::fstat(observed.value,&info)!=0||!S_ISDIR(info.st_mode)||
     info.st_dev!=impl_->device||info.st_ino!=impl_->inode)return unavailable;
  if(hooks.after_root_verified)hooks.after_root_verified();
  int opened;
  do {opened=::openat(impl_->root.value,"identity.json",O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC);}while(opened<0&&errno==EINTR);
  Fd file(opened);
  if(file.value<0){if(errno==ENOENT)return std::monostate{};return unavailable;}
  if(::fstat(file.value,&info)!=0||!S_ISREG(info.st_mode))return unavailable;
  if(hooks.after_file_opened)hooks.after_file_opened();
  return ExistingIdentityFile(file.release());
 }catch(...){return unavailable;}
}
#if defined(HEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION)
int ExistingIdentityRoot::publicationDescriptor(
    const std::function<void()>& verified) const noexcept {
  try {
    if (!impl_) return -1;
    Fd observed(openRoot(impl_->path));
    struct stat info{}, held{};
    if (observed.value < 0 || ::fstat(observed.value, &info) != 0 ||
        info.st_dev != impl_->device || info.st_ino != impl_->inode ||
        ::fstat(impl_->root.value, &held) != 0 || !S_ISDIR(held.st_mode) ||
        held.st_uid != ::geteuid() || (held.st_mode & 0777) != 0700)
      return -1;
    if (verified) verified();
    return impl_->root.value;
  } catch (...) {
    return -1;
  }
}
std::shared_ptr<std::mutex> ExistingIdentityRoot::publicationGate()
    const noexcept {
  return impl_ ? impl_->publication_gate : nullptr;
}
#endif
ExistingIdentityFile::ExistingIdentityFile(int fd) noexcept:descriptor_(fd){}
ExistingIdentityFile::~ExistingIdentityFile(){if(descriptor_>=0)::close(descriptor_);}
ExistingIdentityFile::ExistingIdentityFile(ExistingIdentityFile&& other) noexcept:descriptor_(std::exchange(other.descriptor_,-1)){}
ExistingIdentityFile& ExistingIdentityFile::operator=(ExistingIdentityFile&& other) noexcept {
 if(this!=&other){if(descriptor_>=0)::close(descriptor_);descriptor_=std::exchange(other.descriptor_,-1);}return *this;
}
IdentityFileBytes ExistingIdentityFile::readAll() const noexcept {
 try {
  if(descriptor_<0)return unavailable;
  std::vector<std::uint8_t> bytes;std::array<std::uint8_t,65536> buffer{};off_t offset=0;
  for(;;){
   const auto count=::pread(descriptor_,buffer.data(),buffer.size(),offset);
   if(count<0){if(errno==EINTR)continue;return unavailable;}
   if(count==0)return bytes;
   if(offset>std::numeric_limits<off_t>::max()-count)return unavailable;
   bytes.insert(bytes.end(),buffer.begin(),buffer.begin()+count);offset+=count;
  }
 }catch(...){return unavailable;}
}
}
