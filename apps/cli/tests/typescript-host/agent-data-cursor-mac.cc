// Synthetic cursor-only native MAC. Normal keys come only from OS randomness.
#ifndef __STDC_WANT_LIB_EXT1__
#define __STDC_WANT_LIB_EXT1__ 1
#endif
#include "agent-data-cursor-mac.h"
#include <CommonCrypto/CommonHMAC.h>
#include <Security/SecRandom.h>
#include <string.h>
#include <limits>
#include <algorithm>
#include <mutex>
#include <unordered_map>
#include <vector>
namespace healthmd_conformance {
struct NativeCursorMacHandle::State {
 std::array<std::uint8_t,32> key{};
 bool active=false;
 bool reset() noexcept {
  active=false;
  // SDK27.2 exports memset_s, not explicit_bzero. Valid fixed-size arguments;
  // report unexpected failure to the caller, with no handwritten wipe fallback.
  return memset_s(key.data(),key.size(),0,key.size())==0;
 }
 ~State(){(void)reset();} // Standard API clear only, no stronger erase guarantee.
};
struct NativeCursorMacSession::Impl {
 std::mutex mutex;
 std::shared_ptr<const void> owner=std::make_shared<const unsigned char>(0);
 std::unordered_map<const void*,std::shared_ptr<void>> live;
 NativeCursorMacStats counts;
 bool closed=false;
};
NativeCursorMacSession::NativeCursorMacSession():impl_(std::make_unique<Impl>()){}
NativeCursorMacSession::~NativeCursorMacSession(){closeAll();}
std::variant<CursorMacCapability,NativeCursorMacError> NativeCursorMacSession::create() noexcept {
 try {
  std::lock_guard lock(impl_->mutex);const auto max=std::numeric_limits<std::uint64_t>::max();
  if(impl_->closed||impl_->counts.creates==max||impl_->counts.live==max)return NativeCursorMacError::unavailable;
  auto state=std::make_shared<NativeCursorMacHandle::State>();
#if defined(HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY) && HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY == 1
  state->key.fill(7); // Public compile-time fixture only; no runtime selector.
#else
  if(impl_->counts.random_fills==max)return NativeCursorMacError::unavailable;
  ++impl_->counts.random_fills;
  if(SecRandomCopyBytes(kSecRandomDefault,state->key.size(),state->key.data())!=0)return NativeCursorMacError::unavailable;
#endif
  state->active=true;
  CursorMacCapability handle(new NativeCursorMacHandle(impl_->owner,state));
  if(!impl_->live.emplace(state.get(),state).second)return NativeCursorMacError::unavailable;
  ++impl_->counts.creates;++impl_->counts.live;return handle;
 }catch(...){return NativeCursorMacError::unavailable;}
}
std::variant<std::array<std::uint8_t,32>,NativeCursorMacError> NativeCursorMacSession::sign(const CursorMacCapability& handle,std::span<const std::uint8_t> bytes) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);const auto max=std::numeric_limits<std::uint64_t>::max();
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get())||impl_->counts.signs==max||bytes.size()>max-impl_->counts.signed_bytes)return NativeCursorMacError::unavailable;
  std::vector<std::uint8_t> owned;if(!bytes.empty())owned.assign(bytes.begin(),bytes.end());
  std::array<std::uint8_t,32> mac{};
  CCHmac(kCCHmacAlgSHA256,handle->state_->key.data(),handle->state_->key.size(),owned.data(),owned.size(),mac.data());
  ++impl_->counts.signs;impl_->counts.signed_bytes+=owned.size();return mac;
 }catch(...){return NativeCursorMacError::unavailable;}
}
std::variant<bool,NativeCursorMacError> NativeCursorMacSession::verify(const CursorMacCapability& handle,std::span<const std::uint8_t> bytes,std::span<const std::uint8_t> signature) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get()))return NativeCursorMacError::unavailable;
  // Wrong-sized signatures never reach the MAC/comparison operation.
  if(signature.size()!=32)return false;
  const auto max=std::numeric_limits<std::uint64_t>::max();
  if(impl_->counts.verifies==max||bytes.size()>max-impl_->counts.verified_bytes)return NativeCursorMacError::unavailable;
  std::vector<std::uint8_t> owned;if(!bytes.empty())owned.assign(bytes.begin(),bytes.end());
  std::array<std::uint8_t,32> supplied{};std::copy(signature.begin(),signature.end(),supplied.begin());std::array<std::uint8_t,32> actual{};
  CCHmac(kCCHmacAlgSHA256,handle->state_->key.data(),handle->state_->key.size(),owned.data(),owned.size(),actual.data());
  const bool equal=timingsafe_bcmp(actual.data(),supplied.data(),actual.size())==0;
  ++impl_->counts.verifies;impl_->counts.verified_bytes+=owned.size();return equal;
 }catch(...){return NativeCursorMacError::unavailable;}
}
bool NativeCursorMacSession::close(const CursorMacCapability& handle) noexcept {
 try {
  std::lock_guard lock(impl_->mutex);
  if(impl_->closed||!handle||handle->owner_.get()!=impl_->owner.get()||!handle->state_||!handle->state_->active||!impl_->live.contains(handle->state_.get())||impl_->counts.closes==std::numeric_limits<std::uint64_t>::max())return false;
  const bool wiped=handle->state_->reset();impl_->live.erase(handle->state_.get());--impl_->counts.live;++impl_->counts.closes;return wiped;
 }catch(...){return false;}
}
void NativeCursorMacSession::closeAll() noexcept {
 try {
  std::lock_guard lock(impl_->mutex);if(impl_->closed)return;impl_->closed=true;
  for(auto& entry:impl_->live){(void)std::static_pointer_cast<NativeCursorMacHandle::State>(entry.second)->reset();
   // Each create admits at most one close; creates is checked, so this invariant
   // prevents overflow. Keep a defensive guard without wrapping diagnostics.
   if(impl_->counts.closes!=std::numeric_limits<std::uint64_t>::max())++impl_->counts.closes;
  }
  impl_->live.clear();impl_->counts.live=0;
 }catch(...){/* Noexcept cleanup: no key/log/store fallback. */}
}
NativeCursorMacStats NativeCursorMacSession::stats() const noexcept {try{std::lock_guard lock(impl_->mutex);return impl_->counts;}catch(...){return {};}}
}
