#include "raw-fixture-port.h"
#include "macos-trust-reader.h"
#include "codec/native-trust.h"
#include "proof-assets.h"
#include <cstdlib>
#include <cstring>
#include <limits>
#include <utility>

namespace healthmd_conformance {
namespace {
constexpr char kService[] = "com.codybontecou.obsidianhealth.direct-cli-trust";
constexpr char kAccount[] = "trust-state-v1";
struct MemoryRead {
  Boolean interaction = 1;
  int keychain_token = 0, array_token = 0, item_token = 0;
  unsigned keychain_releases = 0, array_releases = 0, item_releases = 0, frees = 0;
  bool returned_bytes = false, invalid_release = false;
  void* allocated = nullptr;
  ~MemoryRead() { if (allocated) std::free(allocated); } // fault cleanup only, never an SDK release
  SecKeychainRef keychain() { return reinterpret_cast<SecKeychainRef>(&keychain_token); }
  CFArrayRef array() { return reinterpret_cast<CFArrayRef>(&array_token); }
  SecKeychainItemRef item() { return reinterpret_cast<SecKeychainItemRef>(&item_token); }
};
}
MacosTrustReadResult readRawFixtureCredential(std::uint64_t& read_counter) noexcept {
  try {
    MemoryRead memory;
    MacosTrustApi api{
      [&](Boolean* allowed) { *allowed=memory.interaction; return static_cast<OSStatus>(errSecSuccess); },
      [&](Boolean allowed) { memory.interaction=allowed; return static_cast<OSStatus>(errSecSuccess); },
      [&](SecPreferencesDomain domain, SecKeychainRef* selected) {
        if(domain!=kSecPreferencesDomainUser)return static_cast<OSStatus>(errSecParam);
        *selected=memory.keychain(); return static_cast<OSStatus>(errSecSuccess);
      },
      [&](CFAllocatorRef allocator,const void** values,CFIndex count,const CFArrayCallBacks* callbacks)->CFArrayRef {
        if(allocator!=kCFAllocatorDefault || count!=1 || values[0]!=memory.keychain() || callbacks!=&kCFTypeArrayCallBacks)return nullptr;
        return memory.array();
      },
      [&](CFTypeRef scope,UInt32 service_length,const char* service,UInt32 account_length,const char* account,
          UInt32* length,void** bytes,SecKeychainItemRef* item) {
        if(read_counter==std::numeric_limits<std::uint64_t>::max())return static_cast<OSStatus>(errSecParam);
        ++read_counter;
        if(scope!=memory.array() || memory.interaction!=0 || service_length!=sizeof(kService)-1 ||
           account_length!=sizeof(kAccount)-1 || std::memcmp(service,kService,sizeof(kService)-1)!=0 ||
           std::memcmp(account,kAccount,sizeof(kAccount)-1)!=0)return static_cast<OSStatus>(errSecParam);
        if(healthmd_proof::fixedRawGetFails())return static_cast<OSStatus>(errSecAuthFailed);
        // This compile-time function is the only credential-byte source. No path/env/argv or SDK call.
        auto record=healthmd_proof::fixedRawRecord();
        if(!record)return static_cast<OSStatus>(errSecItemNotFound);
        if(record->size()>std::numeric_limits<UInt32>::max())return static_cast<OSStatus>(errSecParam);
        memory.allocated=std::malloc(record->empty()?1:record->size());
        if(!memory.allocated)return static_cast<OSStatus>(errSecAllocate);
        if(!record->empty())std::memcpy(memory.allocated,record->data(),record->size());
        memory.returned_bytes=true;
        *length=static_cast<UInt32>(record->size());*bytes=memory.allocated;*item=memory.item();
        return static_cast<OSStatus>(errSecSuccess);
      },
      [&](SecKeychainAttributeList* attributes,void* bytes) {
        ++memory.frees;
        if(attributes!=nullptr || bytes!=memory.allocated || memory.allocated==nullptr) {
          memory.invalid_release=true;return static_cast<OSStatus>(errSecParam);
        }
        std::free(memory.allocated);memory.allocated=nullptr;return static_cast<OSStatus>(errSecSuccess);
      },
      [&](CFTypeRef reference) {
        if(reference==memory.keychain())++memory.keychain_releases;
        else if(reference==memory.array())++memory.array_releases;
        else if(reference==memory.item())++memory.item_releases;
        else memory.invalid_release=true;
      }
    };
    // The actual SDK-compatible reader dispatches ONLY these injected memory functions.
    auto raw=MacosTrustReader(std::move(api)).get();
    if(memory.invalid_release || memory.allocated || memory.keychain_releases!=1 || memory.array_releases!=1 ||
       memory.item_releases!=(memory.returned_bytes?1u:0u) || memory.frees!=(memory.returned_bytes?1u:0u) || memory.interaction!=1)
      return Failure::direct_storage_unavailable;
    return raw;
  } catch(...) { return Failure::direct_storage_unavailable; }
}
TrustResult decodeRawFixtureTrust(const MacosTrustReadResult& raw, const Uuid& owner) noexcept {
  try {
    if(const auto* failure=std::get_if<Failure>(&raw))return *failure;
    if(std::holds_alternative<std::monostate>(raw))return std::monostate{};
    const auto& bytes=std::get<std::vector<std::uint8_t>>(raw);
    const auto view=bytes.empty()?std::string_view{}:std::string_view(reinterpret_cast<const char*>(bytes.data()),bytes.size());
    auto decoded=healthmd_native_prototype::decodeNativeTrust(view,owner);
    if(const auto* failure=std::get_if<Failure>(&decoded))return *failure;
    // Preserve persisted input order; the explicit unordered-source port applies
    // the portable, pinned Rust lowercase/stable UTF8 ordering after redaction.
    return std::move(std::get<healthmd_native_prototype::DecodedTrust>(decoded).trust);
  } catch(...) { return Failure::direct_storage_unavailable; }
}
TrustResult loadRawFixtureTrust(const Uuid& owner, std::uint64_t& read_counter) noexcept {
  return decodeRawFixtureTrust(readRawFixtureCredential(read_counter), owner);
}
} // namespace healthmd_conformance
