#pragma once
// GET-only conformance adapter, disabled outside the explicit synthetic target.
// Raw native bytes only: not a persisted parser, supervisor or qualified OS principal.
#if !defined(HEALTHMD_SYNTHETIC_HOST_CONFORMANCE) || HEALTHMD_SYNTHETIC_HOST_CONFORMANCE != 1
#error "Enable only the explicit synthetic host conformance target."
#endif
#if !defined(__APPLE__)
#error "The legacy Keychain conformance adapter requires the macOS SDK."
#endif
#include "retained-context.h"
#include <Security/Security.h>
#include <functional>
#include <variant>
#include <vector>

namespace healthmd_conformance {
struct MacosTrustApi {
  std::function<OSStatus(Boolean*)> getInteraction;
  std::function<OSStatus(Boolean)> setInteraction;
  std::function<OSStatus(SecPreferencesDomain, SecKeychainRef*)> copyDefault;
  std::function<CFArrayRef(CFAllocatorRef, const void**, CFIndex, const CFArrayCallBacks*)> createArray;
  std::function<OSStatus(CFTypeRef, UInt32, const char*, UInt32, const char*, UInt32*, void**, SecKeychainItemRef*)> find;
  std::function<OSStatus(SecKeychainAttributeList*, void*)> freeContent;
  std::function<void(CFTypeRef)> release;
};
// Constructs wrappers only. No Security/CoreFoundation function is invoked here.
MacosTrustApi systemMacosTrustApi();
using MacosTrustReadResult = std::variant<std::monostate, std::vector<std::uint8_t>, Failure>;
class MacosTrustReader final {
 public:
  explicit MacosTrustReader(MacosTrustApi api);
  MacosTrustReadResult get() const noexcept;
 private:
  const MacosTrustApi api_;
};
}  // namespace healthmd_conformance
