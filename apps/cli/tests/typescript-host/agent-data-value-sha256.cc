// Synthetic native streaming hash only. No files, stores, keys or caller algorithms.
#include "agent-data-value-sha256.h"
#include <CommonCrypto/CommonDigest.h>
#include <limits>
#include <mutex>
#include <unordered_map>
#include <vector>
namespace healthmd_conformance {
struct NativeValueSha256Handle::State {
 CC_SHA256_CTX context{};
 std::uint64_t bytes=0;
 bool active=false;
 void reset() noexcept {context={};bytes=0;active=false;}
 ~State(){reset();} // Resource reset, not a secure-erasure guarantee.
};
struct NativeValueSha256Session::Impl {
 std::mutex mutex;
 std::shared_ptr<const void> owner=std::make_shared<const unsigned char>(0);
 std::unordered_map<const void*,std::shared_ptr<void>> live;
 NativeValueSha256Stats counts;
 bool closed=false;
};
NativeValueSha256Session::NativeValueSha256Session():impl_(std::make_unique<Impl>()){}
NativeValueSha256Session::~NativeValueSha256Session(){close();}
std::variant<ValueSha256Capability,NativeValueSha256Error> NativeValueSha256Session::create() noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||impl_->counts.creates==std::numeric_limits<std::uint64_t>::max()||impl_->counts.live==std::numeric_limits<std::uint64_t>::max())return NativeValueSha256Error::unavailable;
  auto state=std::make_shared<NativeValueSha256Handle::State>();
  if(!CC_SHA256_Init(&state->context))return NativeValueSha256Error::unavailable;
  state->active=true;
  ValueSha256Capability handle(new NativeValueSha256Handle(impl_->owner,state));
  if(!impl_->live.emplace(state.get(),state).second)return NativeValueSha256Error::unavailable;
  ++impl_->counts.creates;++impl_->counts.live;return handle;
 }catch(...){return NativeValueSha256Error::unavailable;}
}
bool NativeValueSha256Session::update(const ValueSha256Capability& handle,std::span<const std::uint8_t> bytes) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get())||bytes.size()>65536)return false;
  auto& state=*handle->state_;const auto maximum=std::numeric_limits<std::uint64_t>::max();
  if(state.bytes>maximum-bytes.size()||impl_->counts.updated_bytes>maximum-bytes.size()||impl_->counts.updates==maximum)return false;
  // The API retains no caller buffer; all validation/allocation precedes mutation.
  const std::vector<std::uint8_t> owned(bytes.begin(),bytes.end());
  auto next=state.context;
  if(!CC_SHA256_Update(&next,owned.data(),static_cast<CC_LONG>(owned.size()))){state.reset();impl_->live.erase(handle->state_.get());--impl_->counts.live;return false;}
  state.context=next;state.bytes+=owned.size();++impl_->counts.updates;impl_->counts.updated_bytes+=owned.size();return true;
 }catch(...){return false;}
}
std::variant<std::string,NativeValueSha256Error> NativeValueSha256Session::finish(const ValueSha256Capability& handle) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get())||impl_->counts.finishes==std::numeric_limits<std::uint64_t>::max())return NativeValueSha256Error::unavailable;
  auto next=handle->state_->context;unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  if(!CC_SHA256_Final(digest,&next)){handle->state_->reset();impl_->live.erase(handle->state_.get());--impl_->counts.live;return NativeValueSha256Error::unavailable;}
  std::string result;result.reserve(CC_SHA256_DIGEST_LENGTH*2);constexpr char hex[]="0123456789abcdef";
  for(unsigned char byte:digest){result.push_back(hex[byte>>4]);result.push_back(hex[byte&15]);}
  handle->state_->reset();impl_->live.erase(handle->state_.get());--impl_->counts.live;++impl_->counts.finishes;return result;
 }catch(...){return NativeValueSha256Error::unavailable;}
}
bool NativeValueSha256Session::discard(const ValueSha256Capability& handle) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get())||impl_->counts.discards==std::numeric_limits<std::uint64_t>::max())return false;
  handle->state_->reset();impl_->live.erase(handle->state_.get());--impl_->counts.live;++impl_->counts.discards;return true;
 }catch(...){return false;}
}
void NativeValueSha256Session::close() noexcept {
 try {
  std::lock_guard lock(impl_->mutex);if(impl_->closed)return;impl_->closed=true;
  for(auto& entry:impl_->live)std::static_pointer_cast<NativeValueSha256Handle::State>(entry.second)->reset();
  impl_->live.clear();impl_->counts.live=0;
 }catch(...){/* Fixed noexcept cleanup boundary; no OS or diagnostic fallback. */}
}
NativeValueSha256Stats NativeValueSha256Session::stats() const noexcept {try{std::lock_guard lock(impl_->mutex);return impl_->counts;}catch(...){return {};}}
}
