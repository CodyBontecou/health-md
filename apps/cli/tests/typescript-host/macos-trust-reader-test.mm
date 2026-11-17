#include "macos-trust-reader.h"
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <thread>

using namespace healthmd_conformance;
namespace {
int checks = 0;
void check(bool value, const char* label) {
  ++checks;
  if (!value) { std::fprintf(stderr, "macOS GET conformance failed: %s\n", label); std::exit(1); }
}
void unavailable(const MacosTrustReadResult& result) {
  check(std::holds_alternative<Failure>(result) && std::get<Failure>(result) == Failure::direct_storage_unavailable,
        "fixed unavailable only");
}
struct Fake {
  Boolean allowed = 1;
  OSStatus interactionStatus = errSecSuccess, disableStatus = errSecSuccess, restoreStatus = errSecSuccess;
  OSStatus defaultStatus = errSecSuccess, findStatus = errSecSuccess, freeStatus = errSecSuccess;
  bool nullDefault = false, nullArray = false, nullBytes = false, throwFind = false;
  int gets = 0, defaults = 0, arrays = 0, finds = 0, frees = 0;
  int releasedKeychain = 0, releasedArray = 0, releasedItem = 0;
  std::vector<Boolean> toggles;
  std::vector<std::uint8_t> bytes{0, 255, 0xc0, 0x80, 10, 0}; // intentionally not UTF8
  int keychainToken = 0, arrayToken = 0, itemToken = 0;
  SecKeychainRef keychain() { return reinterpret_cast<SecKeychainRef>(&keychainToken); }
  CFArrayRef array() { return reinterpret_cast<CFArrayRef>(&arrayToken); }
  SecKeychainItemRef item() { return reinterpret_cast<SecKeychainItemRef>(&itemToken); }
  MacosTrustApi api() {
    return {
      [this](Boolean* result) { gets++; *result = allowed; return interactionStatus; },
      [this](Boolean value) {
        toggles.push_back(value);
        const auto status = value ? restoreStatus : disableStatus;
        if (status == errSecSuccess) allowed = value;
        return status;
      },
      [this](SecPreferencesDomain domain, SecKeychainRef* result) {
        defaults++; check(domain == kSecPreferencesDomainUser, "exact user domain");
        *result = nullDefault || defaultStatus != errSecSuccess ? nullptr : keychain();
        return defaultStatus;
      },
      [this](CFAllocatorRef allocator, const void** values, CFIndex count, const CFArrayCallBacks* callbacks) -> CFArrayRef {
        arrays++; check(allocator == kCFAllocatorDefault && count == 1 && values[0] == keychain() &&
                       callbacks == &kCFTypeArrayCallBacks, "one explicit default keychain array");
        return nullArray ? nullptr : array();
      },
      [this](CFTypeRef scope, UInt32 serviceLength, const char* service, UInt32 accountLength, const char* account,
             UInt32* length, void** buffer, SecKeychainItemRef* reference) {
        finds++; check(scope == array(), "no ambient keychain search");
        constexpr char expectedService[] = "com.codybontecou.obsidianhealth.direct-cli-trust";
        constexpr char expectedAccount[] = "trust-state-v1";
        check(serviceLength == sizeof(expectedService)-1 && std::memcmp(service, expectedService, serviceLength) == 0 &&
              accountLength == sizeof(expectedAccount)-1 && std::memcmp(account, expectedAccount, accountLength) == 0,
              "exact deployed service account and byte lengths");
        check(allowed == 0, "search noninteractive");
        *length = static_cast<UInt32>(bytes.size());
        *buffer = nullBytes ? nullptr : (bytes.empty() ? static_cast<void*>(&arrayToken) : bytes.data());
        *reference = item();
        if (throwFind) throw std::runtime_error("synthetic private native diagnostic");
        return findStatus;
      },
      [this](SecKeychainAttributeList* attributes, void* buffer) {
        frees++; check(attributes == nullptr && (buffer == nullptr || buffer == bytes.data() || buffer == &arrayToken),
                        "only owned password buffer freed"); return freeStatus;
      },
      [this](CFTypeRef reference) {
        if (reference == keychain()) releasedKeychain++;
        else if (reference == array()) releasedArray++;
        else if (reference == item()) releasedItem++;
        else check(false, "only owned CF references released");
      },
    };
  }
};
void happyAndBinaryBytes() {
  Fake fake; MacosTrustReader reader(fake.api()); const auto result = reader.get();
  check(std::get<std::vector<std::uint8_t>>(result) == fake.bytes, "native bytes NUL and invalid UTF8 preserved");
  check(fake.toggles == std::vector<Boolean>({0,1}) && fake.allowed == 1, "disable then restore");
  check(fake.frees == 1 && fake.releasedKeychain == 1 && fake.releasedArray == 1 && fake.releasedItem == 1,
        "all native resources released once");
  check(fake.gets == 1 && fake.defaults == 1 && fake.arrays == 1 && fake.finds == 1, "one get lookup");
  Fake already; already.allowed = 0; const auto disabled = MacosTrustReader(already.api()).get();
  check(std::holds_alternative<std::vector<std::uint8_t>>(disabled) && already.toggles.empty(), "already disabled not toggled");
  Fake zero; zero.bytes.clear(); const auto empty = MacosTrustReader(zero.api()).get();
  check(std::get<std::vector<std::uint8_t>>(empty).empty() && zero.frees == 1, "empty is present bytes not missing");
  Fake nullZero; nullZero.bytes.clear(); nullZero.nullBytes = true;
  check(std::get<std::vector<std::uint8_t>>(MacosTrustReader(nullZero.api()).get()).empty() && nullZero.frees == 1,
        "zero length null accepted and release once");
  Fake longValue; longValue.bytes.assign(1048577, 0xff);
  check(std::get<std::vector<std::uint8_t>>(MacosTrustReader(longValue.api()).get()).size() == 1048577,
        "reader does not invent helper frame byte bound");
}
void failuresAndRestoration() {
  for (int stage = 0; stage < 9; ++stage) {
    Fake fake;
    switch (stage) {
      case 0: fake.interactionStatus = errSecNotAvailable; break;
      case 1: fake.disableStatus = errSecInteractionNotAllowed; break;
      case 2: fake.defaultStatus = errSecNotAvailable; break;
      case 3: fake.nullDefault = true; break;
      case 4: fake.nullArray = true; break;
      case 5: fake.findStatus = errSecAuthFailed; break;
      case 6: fake.findStatus = errSecInteractionNotAllowed; break;
      case 7: fake.nullBytes = true; break;
      case 8: fake.throwFind = true; break;
    }
    unavailable(MacosTrustReader(fake.api()).get());
    if (stage == 0) check(fake.toggles.empty() && fake.defaults == 0 && fake.finds == 0, "interaction query fails before access");
    else if (stage == 1) check(fake.toggles == std::vector<Boolean>({0}) && fake.defaults == 0, "disable failure no operation or invented restore");
    else check(fake.toggles == std::vector<Boolean>({0,1}) && fake.allowed == 1, "error restores prior interaction");
    if (stage >= 5) check(fake.frees == 1 && fake.releasedItem == 1 && fake.releasedArray == 1 && fake.releasedKeychain == 1,
                         "error or injected throw cleans exactly once");
  }
  for (bool atDefault : {false, true}) {
    Fake fake;
    if (atDefault) fake.defaultStatus = errSecItemNotFound; else fake.findStatus = errSecItemNotFound;
    check(std::holds_alternative<std::monostate>(MacosTrustReader(fake.api()).get()), "only itemnotfound is absent");
    check(fake.toggles == std::vector<Boolean>({0,1}), "absent restores interaction");
    check(fake.finds == (atDefault ? 0 : 1), "default absence no ambient fallback");
  }
  Fake restore; restore.restoreStatus = errSecNotAvailable;
  check(std::holds_alternative<std::vector<std::uint8_t>>(MacosTrustReader(restore.api()).get()) &&
        restore.toggles == std::vector<Boolean>({0,1}), "restore status ignored as incumbent Drop");
  Fake freeFailure; freeFailure.freeStatus = errSecParam;
  check(std::holds_alternative<std::vector<std::uint8_t>>(MacosTrustReader(freeFailure.api()).get()) && freeFailure.frees == 1,
        "free return ignored as incumbent Drop");
  MacosTrustApi incomplete; unavailable(MacosTrustReader(incomplete).get());
}
void serializedAcrossReaders() {
  Fake first, second;
  auto a = first.api(), b = second.api();
  std::atomic<bool> entered{false}, release{false}, secondEntered{false};
  auto original = a.find;
  a.find = [&](CFTypeRef scope, UInt32 sl, const char* s, UInt32 al, const char* account, UInt32* len, void** bytes, SecKeychainItemRef* item) {
    entered.store(true);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!release.load() && std::chrono::steady_clock::now() < deadline) std::this_thread::yield();
    if (!release.load()) return static_cast<OSStatus>(errSecNotAvailable);
    return original(scope, sl, s, al, account, len, bytes, item);
  };
  b.getInteraction = [&](Boolean* flag) { secondEntered.store(true); *flag = second.allowed; return static_cast<OSStatus>(errSecSuccess); };
  MacosTrustReadResult firstResult, secondResult;
  std::thread one([&] { firstResult = MacosTrustReader(a).get(); });
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
  while (!entered.load() && std::chrono::steady_clock::now() < deadline) std::this_thread::yield();
  check(entered.load(), "first fake reached lookup");
  std::atomic<bool> secondStarted{false};
  std::thread two([&] { secondStarted.store(true); secondResult = MacosTrustReader(b).get(); });
  while (!secondStarted.load()) std::this_thread::yield();
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  const bool interleaved = secondEntered.load(); release.store(true); one.join(); two.join();
  check(!interleaved && secondEntered.load(), "reader interaction switches serialized");
  check(std::holds_alternative<std::vector<std::uint8_t>>(firstResult) &&
        std::holds_alternative<std::vector<std::uint8_t>>(secondResult), "both injected readers complete");
}
}
int main() {
  // Every call is via a fully populated fake table. systemMacosTrustApi is never selected.
  happyAndBinaryBytes(); failuresAndRestoration(); serializedAcrossReaders();
  std::printf("macos-trust-reader: %d health-free checks passed; zero real SDK calls\n", checks);
}
