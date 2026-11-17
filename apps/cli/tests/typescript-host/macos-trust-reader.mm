#include "macos-trust-reader.h"
#include <mutex>
#include <utility>

namespace healthmd_conformance {
namespace {
constexpr char kService[] = "com.codybontecou.obsidianhealth.direct-cli-trust";
constexpr char kAccount[] = "trust-state-v1";
std::mutex interaction_mutex;

template <typename T> struct Reference {
  const MacosTrustApi& api;
  T value = nullptr;
  ~Reference() { if (value) try { api.release(value); } catch (...) {} }
};
struct Password {
  const MacosTrustApi& api;
  void* bytes = nullptr;
  bool owned = false;
  ~Password() { if (owned || bytes) try { api.freeContent(nullptr, bytes); } catch (...) {} }
};
struct Interaction {
  const MacosTrustApi& api;
  bool restore = false;
  // security-framework KeychainUserInteractionLock::drop ignores restoration status.
  ~Interaction() { if (restore) try { api.setInteraction(1); } catch (...) {} }
};
MacosTrustReadResult unavailable() { return Failure::direct_storage_unavailable; }
}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
MacosTrustApi systemMacosTrustApi() {
  return {
    [](Boolean* value) { return SecKeychainGetUserInteractionAllowed(value); },
    [](Boolean value) { return SecKeychainSetUserInteractionAllowed(value); },
    [](SecPreferencesDomain domain, SecKeychainRef* value) { return SecKeychainCopyDomainDefault(domain, value); },
    [](CFAllocatorRef allocator, const void** values, CFIndex count, const CFArrayCallBacks* callbacks) {
      return CFArrayCreate(allocator, values, count, callbacks);
    },
    [](CFTypeRef scope, UInt32 serviceLength, const char* service, UInt32 accountLength, const char* account,
       UInt32* length, void** bytes, SecKeychainItemRef* item) {
      return SecKeychainFindGenericPassword(scope, serviceLength, service, accountLength, account, length, bytes, item);
    },
    [](SecKeychainAttributeList* attributes, void* bytes) { return SecKeychainItemFreeContent(attributes, bytes); },
    [](CFTypeRef value) { CFRelease(value); },
  };
}
#pragma clang diagnostic pop

MacosTrustReader::MacosTrustReader(MacosTrustApi api) : api_(std::move(api)) {}
MacosTrustReadResult MacosTrustReader::get() const noexcept {
  try {
    if (!api_.getInteraction || !api_.setInteraction || !api_.copyDefault || !api_.createArray ||
        !api_.find || !api_.freeContent || !api_.release) return unavailable();
    const std::lock_guard<std::mutex> serial(interaction_mutex);
    Boolean allowed = 0;
    if (api_.getInteraction(&allowed) != errSecSuccess) return unavailable();
    Interaction interaction{api_};
    if (allowed) {
      if (api_.setInteraction(0) != errSecSuccess) return unavailable();
      interaction.restore = true;
    }
    Reference<SecKeychainRef> selected{api_};
    const OSStatus copied = api_.copyDefault(kSecPreferencesDomainUser, &selected.value);
    if (copied == errSecItemNotFound) return std::monostate{};
    if (copied != errSecSuccess || selected.value == nullptr) return unavailable();
    const void* keys[] = {selected.value};
    Reference<CFArrayRef> scope{api_, api_.createArray(kCFAllocatorDefault, keys, 1, &kCFTypeArrayCallBacks)};
    if (scope.value == nullptr) return unavailable();
    UInt32 length = 0;
    Password password{api_};
    Reference<SecKeychainItemRef> found{api_};
    const OSStatus status = api_.find(scope.value, sizeof(kService) - 1, kService, sizeof(kAccount) - 1, kAccount,
                                    &length, &password.bytes, &found.value);
    password.owned = status == errSecSuccess;
    if (status == errSecItemNotFound) return std::monostate{};
    if (status != errSecSuccess || (length != 0 && password.bytes == nullptr)) return unavailable();
    std::vector<std::uint8_t> result;
    if (length != 0) {
      const auto* begin = static_cast<const std::uint8_t*>(password.bytes);
      result.assign(begin, begin + length);
    }
    // No UTF8 interpretation or invented size limit: helper-frame escaping is a later owner.
    return result;
  } catch (...) {
    return unavailable();
  }
}
}  // namespace healthmd_conformance
