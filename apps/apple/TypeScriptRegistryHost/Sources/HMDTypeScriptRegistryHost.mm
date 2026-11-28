#import "HMDTypeScriptRegistryHost.h"

#import <CommonCrypto/CommonDigest.h>
#import <TargetConditionals.h>

#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#import <React/RCTJavaScriptLoader.h>
#import <React-RCTAppDelegate/RCTReactNativeFactory.h>
#import <ReactAppDependencyProvider/RCTAppDependencyProvider.h>
#import <ReactCommon/RCTHost.h>
#import <ReactCommon/TurboModule.h>
#import <jsi/jsi.h>

#include <charconv>
#include <cmath>
#include <memory>
#include <string>
#include <vector>

// The owning Podfile must select matching Release prebuilt core/dependencies/Hermes for every
// app configuration. Defining these only for this facade cannot sanitize a Debug prebuilt core.
#if RCT_DEV || RCT_DEV_MENU || RCT_ENABLE_INSPECTOR
#error "The packaged registry host requires production React Native dependencies in every configuration"
#endif

NSErrorDomain const HMDRegistryHostErrorDomain = @"healthmd.typescript_host";
static const NSUInteger HMDMaximumRequestBytes = 1024;
static const NSUInteger HMDMaximumResponseBytes = 2 * 1024 * 1024;
static const NSUInteger HMDFixtureMaximumMessageBytes = 4096;
static const NSUInteger HMDArchiveEndpointAttentionMaximumRequestBytes = 12 * 1024;
static const NSUInteger HMDAppleV11SleepRangeMaximumRequestBytes = 256 * 1024;
static const NSUInteger HMDAppleV11SleepRangeMaximumResponseBytes = 2 * 1024 * 1024;
static const NSUInteger HMDAppleV11SleepRangeMaximumHashBytes = 512 * 1024;
static const NSUInteger HMDAppleV11DailyMaximumRequestBytes = 2 * 1024 * 1024;
static const NSUInteger HMDAppleV11DailyMaximumResponseBytes = 3 * 1024 * 1024;
static const NSUInteger HMDAppleV11DailyMaximumArtifacts = 31 * 4;
static const NSUInteger HMDAppleV11MixedMaximumMessageBytes = 4 * 1024 * 1024;
static const NSUInteger HMDAppleV11MixedMaximumArtifacts = 32 * 4;
static const NSUInteger HMDAppleDestinationTextMaximumMessageBytes = 4 * 1024 * 1024;
static const NSUInteger HMDAppleDestinationTextBundleBytes = 50984;
static const unsigned char HMDAppleDestinationTextBundleSHA256[CC_SHA256_DIGEST_LENGTH] = {
  0xdb, 0xec, 0xdb, 0x3d, 0xd5, 0xc4, 0xed, 0xf4, 0x28, 0xa9, 0x7b, 0xa0, 0xe5, 0x0c, 0xde, 0x31,
  0x09, 0x78, 0x45, 0x10, 0x02, 0x97, 0x5e, 0xd2, 0xd6, 0x51, 0x70, 0x70, 0x6d, 0x4f, 0x7d, 0x44,
};
static const NSUInteger HMDAppleFileBackedAppendBundleBytes = 6086;
static const NSUInteger HMDAppleFileBackedAppendMaximumRead = 128 * 1024;
static const unsigned char HMDAppleFileBackedAppendBundleSHA256[CC_SHA256_DIGEST_LENGTH] = {
  0xa8, 0xf3, 0x6c, 0x6b, 0x60, 0x84, 0xa0, 0x4d, 0xce, 0xc3, 0x7a, 0x73, 0x46, 0x1e, 0x41, 0x81,
  0x18, 0x65, 0xb2, 0x48, 0xdb, 0x3e, 0x6a, 0x9a, 0x06, 0xfc, 0x9e, 0x4e, 0x3c, 0x18, 0x6e, 0xc3,
};
static const NSUInteger HMDAppleDriveFinalBytesMaximumMessageBytes = 4 * 1024 * 1024;
static const NSUInteger HMDAppleDriveFinalBytesBundleBytes = 60474;
static const unsigned char HMDAppleDriveFinalBytesBundleSHA256[CC_SHA256_DIGEST_LENGTH] = {
  0xe7, 0xc8, 0xef, 0x7d, 0x36, 0xf6, 0x07, 0x49, 0x78, 0x63, 0x33, 0xcc, 0x92, 0x24, 0xcc, 0xbb,
  0x84, 0xf8, 0x15, 0x5d, 0x34, 0xa1, 0x22, 0x41, 0x80, 0x9d, 0x32, 0x8f, 0x02, 0x38, 0xff, 0x9a,
};
static const NSUInteger HMDAppleScopedNotePatchMaximumRequestBytes = 16 * 1024 * 1024;
static const NSUInteger HMDAppleScopedNotePatchMaximumResponseBytes = 8 * 1024 * 1024;
static const NSUInteger HMDAppleScopedNotePatchBundleBytes = 8031;
static const unsigned char HMDAppleScopedNotePatchBundleSHA256[CC_SHA256_DIGEST_LENGTH] = {
  0x28, 0x2c, 0xd6, 0xb3, 0xca, 0x3e, 0x24, 0x52, 0xfe, 0x88, 0x9b, 0x83, 0x29, 0x6e, 0x40, 0xad,
  0x3b, 0x5f, 0x55, 0xe4, 0x65, 0xb6, 0x3f, 0x78, 0x33, 0x24, 0xff, 0xba, 0x10, 0x0b, 0x24, 0xeb,
};
static const NSUInteger HMDAppleScopedNoteMergeBundleBytes = 64483;
static const unsigned char HMDAppleScopedNoteMergeBundleSHA256[CC_SHA256_DIGEST_LENGTH] = {
  0x44, 0xb5, 0xbe, 0x28, 0xcb, 0x22, 0x92, 0xb0, 0xf4, 0x6f, 0xe3, 0x82, 0x1c, 0x0d, 0x40, 0x8b,
  0xe7, 0x29, 0x08, 0xd1, 0x84, 0x83, 0xf3, 0x2d, 0x60, 0x44, 0x16, 0x96, 0xc5, 0xd4, 0x9c, 0xb5,
};
// Semantic frames may carry sleep and workout records and a combined metric result for 31 days.
static const NSUInteger HMDAppleV11SleepSemanticsMaximumRequestBytes = 128 * 1024 + 6;
static const NSUInteger HMDAppleV11SleepSemanticsMaximumResponseBytes = 3 * 1024 * 1024;
static const NSUInteger HMDMaximumBundleBytes = 8 * 1024 * 1024;
// Operational bound, not a measured runtime performance qualification threshold.
static const int64_t HMDTimeoutSeconds = 30;

typedef NS_ENUM(NSUInteger, HMDConformanceOperation) {
  HMDConformanceOperationRegistry,
  HMDConformanceOperationAppleV8DailyJson,
  HMDConformanceOperationAppleV8StepsJsonPlan,
  HMDConformanceOperationAppleV8StepsJsonMarkdownPlan,
  HMDConformanceOperationAppleV11SleepRange,
  HMDConformanceOperationAppleV11SleepSemantics,
  HMDConformanceOperationAppleV11Daily,
  HMDConformanceOperationAppleV11Mixed,
  HMDConformanceOperationAppleDestinationText,
  HMDConformanceOperationAppleFileBackedAppend,
  HMDConformanceOperationAppleDriveFinalBytes,
  HMDConformanceOperationAppleScopedNotePatch,
  HMDConformanceOperationAppleScopedNoteMerge,
  HMDConformanceOperationSharedSetupPreview,
  HMDConformanceOperationProfileOverlap,
  HMDConformanceOperationComposerDraft,
  HMDConformanceOperationAutomationSentence,
  HMDConformanceOperationArchiveEndpointAttention,
};

typedef NS_ENUM(NSUInteger, HMDAppleV11SyntheticScope) {
  HMDAppleV11SyntheticScopeRange,
  HMDAppleV11SyntheticScopeDaily,
  HMDAppleV11SyntheticScopeMixed,
  HMDAppleV11SyntheticScopeDestinationText,
  HMDAppleV11SyntheticScopeFileBackedAppend,
  HMDAppleV11SyntheticScopeDriveFinalBytes,
  HMDAppleV11SyntheticScopeScopedNotePatch,
};

typedef void (^HMDPlanHashWitnessObserver)(NSArray<NSDictionary<NSString *, id> *> *);
typedef NSData *_Nullable (^HMDAppleFileAppendReadForToken)(NSString *, BOOL, uint64_t, NSUInteger);

static NSUInteger HMDPinnedBundleSize(HMDConformanceOperation operation)
{
  switch (operation) {
    case HMDConformanceOperationAppleDestinationText: return HMDAppleDestinationTextBundleBytes;
    case HMDConformanceOperationAppleFileBackedAppend: return HMDAppleFileBackedAppendBundleBytes;
    case HMDConformanceOperationAppleDriveFinalBytes: return HMDAppleDriveFinalBytesBundleBytes;
    case HMDConformanceOperationAppleScopedNotePatch: return HMDAppleScopedNotePatchBundleBytes;
    case HMDConformanceOperationAppleScopedNoteMerge: return HMDAppleScopedNoteMergeBundleBytes;
    default: return 0;
  }
}

static BOOL HMDVerifyPinnedBundle(HMDConformanceOperation operation, NSData *data)
{
  const unsigned char *expected = nullptr;
  if (operation == HMDConformanceOperationAppleDestinationText) expected = HMDAppleDestinationTextBundleSHA256;
  if (operation == HMDConformanceOperationAppleFileBackedAppend) expected = HMDAppleFileBackedAppendBundleSHA256;
  if (operation == HMDConformanceOperationAppleDriveFinalBytes) expected = HMDAppleDriveFinalBytesBundleSHA256;
  if (operation == HMDConformanceOperationAppleScopedNotePatch) expected = HMDAppleScopedNotePatchBundleSHA256;
  if (operation == HMDConformanceOperationAppleScopedNoteMerge) expected = HMDAppleScopedNoteMergeBundleSHA256;
  if (!expected) return YES;
  unsigned char actual[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, static_cast<CC_LONG>(data.length), actual);
  return [[NSData dataWithBytes:actual length:sizeof(actual)]
      isEqualToData:[NSData dataWithBytes:expected length:sizeof(actual)]];
}

static NSUInteger HMDPlanHashLimit(HMDConformanceOperation operation)
{
  switch (operation) {
    case HMDConformanceOperationAppleV8StepsJsonPlan: return 2;
    case HMDConformanceOperationAppleV8StepsJsonMarkdownPlan: return 4;
    case HMDConformanceOperationAppleV11SleepRange: return 8;
    case HMDConformanceOperationAppleV11Daily: return 2 * HMDAppleV11DailyMaximumArtifacts;
    case HMDConformanceOperationAppleV11Mixed: return 2 * HMDAppleV11MixedMaximumArtifacts;
    default: return 0;
  }
}

static NSUInteger HMDCompletedPlanHashCount(HMDConformanceOperation operation, NSString *response)
{
  NSUInteger minimumItems;
  NSUInteger maximumItems;
  NSUInteger maximumBytes;
  switch (operation) {
    case HMDConformanceOperationAppleV11SleepRange:
      minimumItems = 1; maximumItems = 4; maximumBytes = HMDAppleV11SleepRangeMaximumResponseBytes;
      break;
    case HMDConformanceOperationAppleV11Daily:
      minimumItems = 0; maximumItems = HMDAppleV11DailyMaximumArtifacts; maximumBytes = HMDAppleV11DailyMaximumResponseBytes;
      break;
    case HMDConformanceOperationAppleV11Mixed:
      minimumItems = 2; maximumItems = HMDAppleV11MixedMaximumArtifacts; maximumBytes = HMDAppleV11MixedMaximumMessageBytes;
      break;
    default: return HMDPlanHashLimit(operation);
  }
  NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
  if (!bytes || bytes.length > maximumBytes) return NSNotFound;
  id plan = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
  if (![plan isKindOfClass:NSDictionary.class]) return NSNotFound;
  id items = plan[@"items"];
  if (![items isKindOfClass:NSArray.class] || [items count] < minimumItems || [items count] > maximumItems) return NSNotFound;
  return 2 * [items count];
}

static int HMDLowerHexDigit(unsigned char c)
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

static NSString *_Nullable HMDFixedRuntimeToken(facebook::jsi::Runtime &rt, const facebook::jsi::Value &arg)
{
  if (!arg.isString()) return nil;
  auto token = arg.getString(rt);
  if (token.length(rt) > 64) return nil;
  std::string utf8 = token.utf8(rt);
  return utf8.size() <= 64
      ? [[NSString alloc] initWithBytes:utf8.data() length:utf8.size() encoding:NSUTF8StringEncoding] : nil;
}

static bool HMDFileAppendOffset(facebook::jsi::Runtime &rt, const facebook::jsi::Value &arg, uint64_t &offset)
{
  if (!arg.isString()) return false;
  auto value = arg.getString(rt);
  if (value.length(rt) == 0 || value.length(rt) > 20) return false;
  const std::string digits = value.utf8(rt);
  if (digits.size() != value.length(rt) || (digits.size() > 1 && digits.front() == '0')) return false;
  const auto end = digits.data() + digits.size();
  const auto result = std::from_chars(digits.data(), end, offset);
  return result.ec == std::errc{} && result.ptr == end;
}

static NSError *HMDError(NSString *code)
{
  return [NSError errorWithDomain:HMDRegistryHostErrorDomain code:1
                        userInfo:@{@"code": code, NSLocalizedDescriptionKey: code}];
}

@interface HMDRegistryDelegate : RCTDefaultReactNativeFactoryDelegate
@property(nonatomic, strong) NSURL *localBundleURL;
@end
@implementation HMDRegistryDelegate
- (NSURL *)bundleURL { return self.localBundleURL; }
- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge { return self.localBundleURL; }
@end

// Explicit denial, never an implementation of an OS capability. A nonnull module takes priority
// over RN's automatic ObjC/legacy fallbacks; returning nullptr would silently permit them.
class HMDDeniedModule final : public facebook::react::TurboModule {
public:
  HMDDeniedModule(const std::string &name, std::shared_ptr<facebook::react::CallInvoker> invoker)
      : TurboModule(name, std::move(invoker)) {}
protected:
  facebook::jsi::Value create(facebook::jsi::Runtime &runtime, const facebook::jsi::PropNameID &) override
  {
    throw facebook::jsi::JSError(runtime, "host_capability_unavailable");
  }
};

/// Preserve the official factory's process-wide stable feature flags and native-module providers.
/// RCTReactNativeFactory does not forward didInitializeRuntime to its delegate in RN 0.86.3.
@interface HMDRegistryFactory : RCTReactNativeFactory
@property(nonatomic) HMDConformanceOperation operation;
@property(nonatomic, copy) BOOL (^claimPlanHash)(NSString *token);
@property(nonatomic, copy) void (^recordPlanHash)(NSString *token, NSUInteger byteCount, NSString *sha256);
@property(nonatomic, copy) void (^deliver)(NSString *token, NSString *_Nullable response);
@property(nonatomic, copy) void (^failed)(void);
@property(nonatomic, copy) void (^failedOperation)(NSString *token);
@property(nonatomic, copy, nullable) HMDAppleFileAppendReadForToken readFileAppend;
@property(nonatomic, strong) RCTSource *packagedSource;
@end

@implementation HMDRegistryFactory
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const std::string &)name
    jsInvoker:(std::shared_ptr<facebook::react::CallInvoker>)jsInvoker
{
  return std::make_shared<HMDDeniedModule>(name, std::move(jsInvoker));
}

// Preload the sole signed bundle before constructing RN. RCTInstance's default loader turns
// NSError into RCTFatal. Capturing a successful official RCTSource first keeps file failures at
// our native boundary without a process-global exception handler or an error-suppressing bundle.
- (void)loadBundleAtURL:(NSURL *)sourceURL onProgress:(RCTSourceLoadProgressBlock)onProgress
    onComplete:(RCTSourceLoadBlock)loadCallback
{
  if (self.packagedSource) loadCallback(nil, self.packagedSource);
  else if (self.failed) self.failed(); // Teardown; do not enter RN's fatal loader-error branch.
}

- (void)host:(RCTHost *)host didInitializeRuntime:(facebook::jsi::Runtime &)runtime
{
  namespace jsi = facebook::jsi;
  __weak HMDRegistryFactory *weakSelf = self;
  // Restrict this private runtime's ordinary mutable logger binding. This does not replace any
  // process-wide RN/OS log handler. Registry input/results must never gain a logging output path.
  runtime.global().setProperty(runtime, "nativeLoggingHook", jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, "nativeLoggingHook"), 0,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
        throw jsi::JSError(rt, "host_capability_unavailable");
      }));
  const HMDConformanceOperation operation = self.operation;
  const bool fixtureConformance = operation != HMDConformanceOperationRegistry;
  const NSUInteger maximumResponseBytes =
      operation == HMDConformanceOperationAppleV11SleepSemantics ? HMDAppleV11SleepSemanticsMaximumResponseBytes
      : operation == HMDConformanceOperationAppleV11SleepRange ? HMDAppleV11SleepRangeMaximumResponseBytes
      : operation == HMDConformanceOperationAppleV11Daily ? HMDAppleV11DailyMaximumResponseBytes
      : operation == HMDConformanceOperationAppleV11Mixed ? HMDAppleV11MixedMaximumMessageBytes
      : operation == HMDConformanceOperationAppleDestinationText ? HMDAppleDestinationTextMaximumMessageBytes
      : operation == HMDConformanceOperationAppleDriveFinalBytes ? HMDAppleDriveFinalBytesMaximumMessageBytes
      : (operation == HMDConformanceOperationAppleScopedNotePatch
         || operation == HMDConformanceOperationAppleScopedNoteMerge) ? HMDAppleScopedNotePatchMaximumResponseBytes
      : (fixtureConformance ? HMDFixtureMaximumMessageBytes : HMDMaximumResponseBytes);
  const char *completionName = "__healthmdRegistryComplete";
  if (operation == HMDConformanceOperationAppleV8DailyJson) completionName = "__healthmdAppleV8DailyJsonComplete";
  if (operation == HMDConformanceOperationAppleV11SleepSemantics) completionName = "__healthmdAppleV11SleepSemanticsComplete";
  if (operation == HMDConformanceOperationAppleDestinationText) completionName = "__healthmdAppleDestinationTextComplete";
  if (operation == HMDConformanceOperationAppleDriveFinalBytes) completionName = "__healthmdAppleDriveFinalBytesComplete";
  if (operation == HMDConformanceOperationAppleScopedNotePatch) completionName = "__healthmdAppleScopedNotePatchComplete";
  if (operation == HMDConformanceOperationAppleScopedNoteMerge) completionName = "__healthmdAppleScopedNoteMergeComplete";
  if (operation == HMDConformanceOperationAppleFileBackedAppend) {
    completionName = "__healthmdAppleFileBackedAppendComplete";
    const char *readName = "__healthmdAppleFileBackedAppendRead";
    runtime.global().setProperty(runtime, readName, jsi::Function::createFromHostFunction(
        runtime, jsi::PropNameID::forAscii(runtime, readName), 4,
        [weakSelf](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
      HMDRegistryFactory *strongSelf = weakSelf;
      if (!strongSelf || !strongSelf.readFileAppend || count != 4 || !args[1].isString() || !args[3].isNumber()) {
        return jsi::Value::null();
      }
      NSString *token = HMDFixedRuntimeToken(rt, args[0]);
      auto sideValue = args[1].getString(rt);
      if (!token || sideValue.length(rt) > 11) return jsi::Value::null();
      const std::string side = sideValue.utf8(rt);
      const double length = args[3].getNumber();
      uint64_t offset = 0;
      if ((side != "destination" && side != "source") || !HMDFileAppendOffset(rt, args[2], offset)
          || length < 1 || length > HMDAppleFileBackedAppendMaximumRead || length != std::floor(length)) {
        return jsi::Value::null();
      }
      const NSUInteger countBytes = static_cast<NSUInteger>(length);
      NSData *data = strongSelf.readFileAppend(token, side == "destination", offset, countBytes);
      if (!data || data.length != countBytes) return jsi::Value::null();
      const auto *bytes = static_cast<const unsigned char *>(data.bytes);
      constexpr char digits[] = "0123456789abcdef";
      std::string hex(countBytes * 2, '0');
      for (NSUInteger index = 0; index < countBytes; ++index) {
        hex[index * 2] = digits[bytes[index] >> 4];
        hex[index * 2 + 1] = digits[bytes[index] & 15];
      }
      return jsi::String::createFromAscii(rt, hex);
    }));
  }
  if (operation == HMDConformanceOperationSharedSetupPreview) completionName = "__healthmdSharedSetupPreviewComplete";
  if (operation == HMDConformanceOperationProfileOverlap) completionName = "__healthmdProfileOverlapComplete";
  if (operation == HMDConformanceOperationComposerDraft) completionName = "__healthmdComposerDraftComplete";
  if (operation == HMDConformanceOperationAutomationSentence) completionName = "__healthmdAutomationSentenceComplete";
  if (operation == HMDConformanceOperationArchiveEndpointAttention) completionName = "__healthmdArchiveEndpointAttentionComplete";
  if (HMDPlanHashLimit(operation) != 0) {
    const BOOL mixed = operation == HMDConformanceOperationAppleV8StepsJsonMarkdownPlan;
    completionName = mixed ? "__healthmdAppleV8StepsJsonMarkdownPlanComplete" : "__healthmdAppleV8StepsJsonPlanComplete";
    const char *hashName = mixed ? "__healthmdAppleV8StepsJsonMarkdownPlanHash" : "__healthmdAppleV8StepsJsonPlanHash";
    if (operation == HMDConformanceOperationAppleV11SleepRange) {
      completionName = "__healthmdAppleV11SleepRangeComplete";
      hashName = "__healthmdAppleV11SleepRangeHash";
    }
    if (operation == HMDConformanceOperationAppleV11Daily) {
      completionName = "__healthmdAppleV11DailyComplete";
      hashName = "__healthmdAppleV11DailyHash";
    }
    if (operation == HMDConformanceOperationAppleV11Mixed) {
      completionName = "__healthmdAppleV11MixedComplete";
      hashName = "__healthmdAppleV11MixedHash";
    }
    auto hash = jsi::Function::createFromHostFunction(runtime, jsi::PropNameID::forAscii(runtime, hashName), 2,
        [weakSelf, operation](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
      HMDRegistryFactory *strongSelf = weakSelf;
      if (!strongSelf || count != 2 || !args[1].isString()) return jsi::Value::null();
      NSString *token = HMDFixedRuntimeToken(rt, args[0]);
      if (!token) return jsi::Value::null();
      auto hexString = args[1].getString(rt);
      const size_t characters = hexString.length(rt);
      const size_t bytes = characters / 2;
      const size_t limit = operation == HMDConformanceOperationAppleV11SleepRange
          ? HMDAppleV11SleepRangeMaximumHashBytes
          : (operation == HMDConformanceOperationAppleV11Daily || operation == HMDConformanceOperationAppleV11Mixed)
              ? HMDAppleV11DailyMaximumRequestBytes + 1
          : HMDFixtureMaximumMessageBytes;
      if (bytes == 0 || bytes >= limit || characters % 2 != 0) return jsi::Value::null();
      std::string hex = hexString.utf8(rt);
      if (hex.size() != characters) return jsi::Value::null();
      std::vector<unsigned char> input(bytes);
      for (size_t i = 0; i < bytes; ++i) {
        int high = HMDLowerHexDigit(hex[2 * i]);
        int low = HMDLowerHexDigit(hex[2 * i + 1]);
        if (high < 0 || low < 0) return jsi::Value::null();
        input[i] = (high << 4) | low;
      }
      // Admission is owned by the native pending operation, not by Javascript's counter.
      if (!strongSelf.claimPlanHash || !strongSelf.claimPlanHash(token)) return jsi::Value::null();
      unsigned char digest[CC_SHA256_DIGEST_LENGTH];
      CC_SHA256(input.data(), static_cast<CC_LONG>(bytes), digest);
      constexpr char alphabet[] = "0123456789abcdef";
      std::string result(2 * CC_SHA256_DIGEST_LENGTH, '0');
      for (size_t i = 0; i < CC_SHA256_DIGEST_LENGTH; ++i) {
        result[2 * i] = alphabet[digest[i] >> 4];
        result[2 * i + 1] = alphabet[digest[i] & 15];
      }
      if (strongSelf.recordPlanHash) {
        NSString *sha256 = [[NSString alloc] initWithBytes:result.data() length:result.size() encoding:NSASCIIStringEncoding];
        strongSelf.recordPlanHash(token, bytes, sha256);
      }
      return jsi::String::createFromAscii(rt, result);
    });
    runtime.global().setProperty(runtime, hashName, std::move(hash));
  }
  auto complete = jsi::Function::createFromHostFunction(runtime,
      jsi::PropNameID::forAscii(runtime, completionName), 2,
      [weakSelf, fixtureConformance, maximumResponseBytes](
          jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
    HMDRegistryFactory *strongSelf = weakSelf;
    if (!strongSelf) return jsi::Value::undefined();
    const bool rejected = count == 2 && fixtureConformance && args[1].isNull();
    const bool driverFailed = count == 2 && strongSelf.failedOperation && args[1].isUndefined();
    if (count != 2 || !args[0].isString() || (!rejected && !driverFailed && !args[1].isString())) {
      if (strongSelf.failed) strongSelf.failed();
      return jsi::Value::undefined();
    }
    NSString *nativeToken = HMDFixedRuntimeToken(rt, args[0]);
    if (!nativeToken) {
      if (strongSelf.failed) strongSelf.failed();
      return jsi::Value::undefined();
    }
    if (driverFailed) {
      strongSelf.failedOperation(nativeToken);
      return jsi::Value::undefined();
    }
    if (rejected) {
      if (strongSelf.deliver) strongSelf.deliver(nativeToken, nil);
      return jsi::Value::undefined();
    }
    auto responseString = args[1].getString(rt);
    // JSI String::length is the primitive UTF-16 count, not a JS-overridable property. Check it
    // before UTF-8 conversion so oversized values never cause an unbounded bridge allocation.
    if (responseString.length(rt) > maximumResponseBytes) {
      if (strongSelf.failed) strongSelf.failed();
      return jsi::Value::undefined();
    }
    std::string response = responseString.utf8(rt);
    NSString *nativeResponse = response.size() <= maximumResponseBytes
        ? [[NSString alloc] initWithBytes:response.data() length:response.size() encoding:NSUTF8StringEncoding] : nil;
    if (nativeResponse) {
      if (strongSelf.deliver) strongSelf.deliver(nativeToken, nativeResponse);
    } else if (strongSelf.failed) {
      strongSelf.failed();
    }
    return jsi::Value::undefined();
  });
  runtime.global().setProperty(runtime, completionName, std::move(complete));
}

// Never retain/forward/log payload-derived JS diagnostics; failure is fixed and health-free.
- (void)host:(RCTHost *)host didReceiveJSErrorStack:(NSArray<NSDictionary<NSString *, id> *> *)stack
      message:(NSString *)message originalMessage:(NSString *)originalMessage name:(NSString *)name
      componentStack:(NSString *)componentStack exceptionId:(NSUInteger)exceptionId
      isFatal:(BOOL)isFatal extraData:(NSDictionary<NSString *, id> *)extraData
{
  if (self.failed) self.failed();
}
@end

@interface HMDRegistryPending : NSObject
@property(nonatomic, copy) NSString *token;
@property(nonatomic) NSUInteger planHashes;
@property(nonatomic, strong) NSMutableArray<NSDictionary<NSString *, id> *> *planHashWitnesses;
@property(nonatomic, copy) HMDRegistryHostCompletion completion;
@property(nonatomic, copy, nullable) HMDAppleFileAppendRead fileAppendRead;
@end
@implementation HMDRegistryPending
@end

@implementation HMDTypeScriptRegistryHost {
  dispatch_queue_t _stateQueue;
  // Set only by the fixed, app-identity-checked conformance factory before publication.
  NSBundle *_fixtureConformanceBundle;
  HMDConformanceOperation _operation;
  HMDPlanHashWitnessObserver _planHashWitnessObserver;
  // State queue only. At most one pending request and one runtime generation.
  HMDRegistryPending *_pending;
  NSString *_runtimeEpoch;
  BOOL _disposed;
  // Main queue only: RN creation, calls and destruction never race one another.
  HMDRegistryFactory *_factory;
  HMDRegistryDelegate *_factoryDelegate;
  RCTHost *_host;
}

- (instancetype)init
{
  if ((self = [super init])) {
    _stateQueue = dispatch_queue_create("md.health.registry-host.state", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

+ (instancetype _Nullable)newFixtureHostForOperation:(HMDConformanceOperation)operation
{
  NSBundle *app = NSBundle.mainBundle;
  if (![app.bundleIdentifier isEqualToString:@"org.cocoapods.HealthMdTypeScriptRegistryHost-ConformanceHost"]) {
    return nil;
  }
  Class delegate = NSClassFromString(@"HMDRegistryConformanceAppDelegate");
  if (!delegate || ![[NSBundle bundleForClass:delegate].bundleURL isEqual:app.bundleURL]) return nil;

  NSURL *testBundleURL = [app.builtInPlugInsURL
      URLByAppendingPathComponent:@"HealthMdTypeScriptRegistryHost-Unit-HostConformance.xctest" isDirectory:YES];
  NSBundle *testBundle = testBundleURL ? [NSBundle bundleWithURL:testBundleURL] : nil;
  if (![testBundle.bundleIdentifier isEqualToString:@"org.cocoapods.HealthMdTypeScriptRegistryHost-Unit-HostConformance"]) {
    return nil;
  }
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  host->_fixtureConformanceBundle = testBundle;
  host->_operation = operation;
  return host;
}

+ (instancetype _Nullable)newAppleV8ConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationAppleV8DailyJson];
}

+ (instancetype _Nullable)newAppleV8StepsJsonPlanConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationAppleV8StepsJsonPlan];
}

+ (instancetype _Nullable)newSharedSetupPreviewConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationSharedSetupPreview];
}

+ (instancetype _Nullable)newProfileOverlapConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationProfileOverlap];
}

+ (instancetype _Nullable)newComposerDraftConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationComposerDraft];
}

+ (instancetype _Nullable)newAutomationSentenceConformanceHost
{
  return [self newFixtureHostForOperation:HMDConformanceOperationAutomationSentence];
}

+ (void)compareSyntheticApplicationRequest:(NSString *)request
                                   expected:(NSString *)expected
                                  operation:(HMDConformanceOperation)operation
                                   resource:(NSString *)resource
                                  launchKey:(NSString *)launchKey
                                 completion:(void (^)(NSString *status))completion
{
#if TARGET_OS_SIMULATOR
  NSProcessInfo *process = NSProcessInfo.processInfo;
  if ([NSBundle.mainBundle.bundleIdentifier isEqualToString:@"com.codybontecou.obsidianhealth"]
      && [process.arguments containsObject:@"--uitesting"]
      && [process.environment[launchKey] isEqualToString:@"YES"]
      && [NSBundle.mainBundle URLForResource:resource withExtension:@"js"]) {
    HMDTypeScriptRegistryHost *host = [self new];
    host->_operation = operation;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      [host executeRequest:request completion:^(NSString *response, NSError *error) {
        NSString *status = response ? ([response isEqualToString:expected] ? @"matched" : @"mismatch")
            : ([error.userInfo[@"code"] isEqualToString:@"invalid_request"] ? @"rejected" : @"unavailable");
        [host close];
        completion(status);
      }];
    });
    return;
  }
#endif
  completion(@"unavailable");
}

+ (void)compareSyntheticComposerDraftRequest:(NSString *)request
                                   expected:(NSString *)expected
                                 completion:(void (^)(NSString *status))completion
{
  [self compareSyntheticApplicationRequest:request expected:expected
      operation:HMDConformanceOperationComposerDraft resource:@"healthmd-automation-composer-draft.ios"
      launchKey:@"HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_SHADOW" completion:completion];
}

+ (void)compareSyntheticProfileOverlapRequest:(NSString *)request
                                       expected:(NSString *)expected
                                     completion:(void (^)(NSString *status))completion
{
  [self compareSyntheticApplicationRequest:request expected:expected
      operation:HMDConformanceOperationProfileOverlap resource:@"healthmd-profile-overlap.ios"
      launchKey:@"HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_SHADOW" completion:completion];
}

+ (void)compareSyntheticArchiveEndpointAttentionRequest:(NSString *)request
                                               expected:(NSString *)expected
                                             completion:(void (^)(NSString *status))completion
{
  [self compareSyntheticApplicationRequest:request expected:expected
      operation:HMDConformanceOperationArchiveEndpointAttention resource:@"healthmd-archive-endpoint-attention.ios"
      launchKey:@"HEALTHMD_SYNTHETIC_ARCHIVE_ENDPOINT_ATTENTION_SHADOW" completion:completion];
}

+ (instancetype _Nullable)newAppleV8StepsJsonMarkdownPlanConformanceHostWithHashWitnessObserver:
    (HMDPlanHashWitnessObserver)observer
{
  if (!observer) return nil;
  HMDTypeScriptRegistryHost *host = [self newFixtureHostForOperation:HMDConformanceOperationAppleV8StepsJsonMarkdownPlan];
  if (host) host->_planHashWitnessObserver = [observer copy];
  return host;
}

+ (instancetype _Nullable)newAppleV11SleepRangeConformanceHostWithHashWitnessObserver:
    (HMDPlanHashWitnessObserver)observer
{
  if (!observer) return nil;
  HMDTypeScriptRegistryHost *host = [self newFixtureHostForOperation:HMDConformanceOperationAppleV11SleepRange];
  if (host) host->_planHashWitnessObserver = [observer copy];
  return host;
}

+ (instancetype _Nullable)newSyntheticAppleV11PreviewHostForOperation:(HMDConformanceOperation)operation
                                                             resource:(NSString *)resource
                                                                scope:(HMDAppleV11SyntheticScope)scope
{
#if TARGET_OS_SIMULATOR
  NSProcessInfo *process = NSProcessInfo.processInfo;
  NSDictionary *environment = process.environment;
  NSBundle *bundle = NSBundle.mainBundle;
  BOOL isTestHost = NO;
  NSString *optIn = nil;
  switch (scope) {
    case HMDAppleV11SyntheticScopeRange:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.obsidianhealth"]
          || [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.v11-range-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW";
      break;
    case HMDAppleV11SyntheticScopeDaily:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.v11-daily-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW";
      break;
    case HMDAppleV11SyntheticScopeMixed:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.v11-mixed-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_V11_MIXED_PREVIEW";
      break;
    case HMDAppleV11SyntheticScopeDestinationText:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.destination-text-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT";
      break;
    case HMDAppleV11SyntheticScopeFileBackedAppend:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.file-append-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND";
      break;
    case HMDAppleV11SyntheticScopeDriveFinalBytes:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.drive-final-bytes-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON";
      break;
    case HMDAppleV11SyntheticScopeScopedNotePatch:
      isTestHost = [bundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.scoped-note-fixture"];
      optIn = @"HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON";
      break;
  }
  if (isTestHost
      && NSClassFromString(@"XCTestCase")
      && ![process.arguments containsObject:@"--uitesting"]
      && (environment[@"XCTestConfigurationFilePath"] || environment[@"XCTestBundlePath"])
      && [environment[optIn] isEqualToString:@"YES"]
      && [bundle URLForResource:resource withExtension:@"js"]) {
    HMDTypeScriptRegistryHost *host = [self new];
    host->_operation = operation;
    return host;
  }
#endif
  return nil;
}

+ (instancetype _Nullable)syntheticAppleV11RangePreviewHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11SleepRange
                                                 resource:@"healthmd-apple-v11-sleep-range-preview.ios"
                                                    scope:HMDAppleV11SyntheticScopeRange];
}

+ (instancetype _Nullable)syntheticAppleV11SleepSemanticsHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11SleepSemantics
                                                 resource:@"healthmd-apple-v11-sleep-semantics.ios"
                                                    scope:HMDAppleV11SyntheticScopeRange];
}

+ (instancetype _Nullable)syntheticAppleV11DailyPreviewHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11Daily
                                                 resource:@"healthmd-apple-v11-daily-preview.ios"
                                                    scope:HMDAppleV11SyntheticScopeDaily];
}

+ (instancetype _Nullable)syntheticAppleV11DailySemanticsHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11SleepSemantics
                                                 resource:@"healthmd-apple-v11-sleep-semantics.ios"
                                                    scope:HMDAppleV11SyntheticScopeDaily];
}

+ (instancetype _Nullable)syntheticAppleV11MixedPreviewHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11Mixed
                                                 resource:@"healthmd-apple-v11-mixed-preview.ios"
                                                    scope:HMDAppleV11SyntheticScopeMixed];
}

+ (instancetype _Nullable)syntheticAppleV11MixedSemanticsHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleV11SleepSemantics
                                                 resource:@"healthmd-apple-v11-sleep-semantics.ios"
                                                    scope:HMDAppleV11SyntheticScopeMixed];
}

+ (instancetype _Nullable)syntheticAppleDestinationTextHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleDestinationText
                                                 resource:@"healthmd-apple-destination-text.ios"
                                                    scope:HMDAppleV11SyntheticScopeDestinationText];
}

+ (instancetype _Nullable)syntheticAppleFileBackedAppendHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleFileBackedAppend
                                                 resource:@"healthmd-apple-file-backed-append.ios"
                                                    scope:HMDAppleV11SyntheticScopeFileBackedAppend];
}

+ (instancetype _Nullable)syntheticAppleDriveFinalBytesHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleDriveFinalBytes
                                                 resource:@"healthmd-apple-drive-final-bytes.ios"
                                                    scope:HMDAppleV11SyntheticScopeDriveFinalBytes];
}

+ (instancetype _Nullable)syntheticAppleScopedNotePatchHost
{
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleScopedNotePatch
                                                 resource:@"healthmd-apple-scoped-note-patch.ios"
                                                    scope:HMDAppleV11SyntheticScopeScopedNotePatch];
}

+ (instancetype _Nullable)syntheticAppleScopedNoteMergeHost
{
  HMDAppleV11SyntheticScope scope = [NSBundle.mainBundle.bundleIdentifier isEqualToString:@"com.codybontecou.healthmd.scoped-note-fixture"]
      ? HMDAppleV11SyntheticScopeScopedNotePatch : HMDAppleV11SyntheticScopeDriveFinalBytes;
  return [self newSyntheticAppleV11PreviewHostForOperation:HMDConformanceOperationAppleScopedNoteMerge
                                                 resource:@"healthmd-apple-scoped-note-merge.ios"
                                                    scope:scope];
}

- (void)callOperationWithToken:(NSString *)token request:(NSString *)request
{
  NSString *module = @"RegistryCallable";
  if (_operation == HMDConformanceOperationAppleV8DailyJson) module = @"AppleV8DailyJsonCallable";
  if (_operation == HMDConformanceOperationAppleV8StepsJsonPlan) module = @"AppleV8StepsJsonPlanCallable";
  if (_operation == HMDConformanceOperationAppleV8StepsJsonMarkdownPlan) module = @"AppleV8StepsJsonMarkdownPlanCallable";
  if (_operation == HMDConformanceOperationAppleV11SleepRange) module = @"AppleV11SleepRangeCallable";
  if (_operation == HMDConformanceOperationAppleV11SleepSemantics) module = @"AppleV11SleepSemanticsCallable";
  if (_operation == HMDConformanceOperationAppleV11Daily) module = @"AppleV11DailyCallable";
  if (_operation == HMDConformanceOperationAppleV11Mixed) module = @"AppleV11MixedCallable";
  if (_operation == HMDConformanceOperationAppleDestinationText) module = @"AppleDestinationTextCallable";
  if (_operation == HMDConformanceOperationAppleFileBackedAppend) module = @"AppleFileBackedAppendCallable";
  if (_operation == HMDConformanceOperationAppleDriveFinalBytes) module = @"AppleDriveFinalBytesCallable";
  if (_operation == HMDConformanceOperationAppleScopedNotePatch) module = @"AppleScopedNotePatchCallable";
  if (_operation == HMDConformanceOperationAppleScopedNoteMerge) module = @"AppleScopedNoteMergeCallable";
  if (_operation == HMDConformanceOperationSharedSetupPreview) module = @"SharedSetupPreviewCallable";
  if (_operation == HMDConformanceOperationProfileOverlap) module = @"ProfileOverlapCallable";
  if (_operation == HMDConformanceOperationComposerDraft) module = @"ComposerDraftCallable";
  if (_operation == HMDConformanceOperationAutomationSentence) module = @"AutomationSentenceCallable";
  if (_operation == HMDConformanceOperationArchiveEndpointAttention) module = @"ArchiveEndpointAttentionCallable";
  [_host callFunctionOnJSModule:module method:@"execute" args:@[token, request]];
}

- (void)executeRequest:(NSString *)request completion:(HMDRegistryHostCompletion)completion
{
  [self executeRequest:request fileAppendRead:nil completion:completion];
}

- (void)executeFileAppendRequest:(NSString *)request
                            read:(HMDAppleFileAppendRead)read
                      completion:(HMDRegistryHostCompletion)completion
{
  [self executeRequest:request fileAppendRead:read completion:completion];
}

- (void)executeRequest:(NSString *)request
         fileAppendRead:(HMDAppleFileAppendRead _Nullable)read
             completion:(HMDRegistryHostCompletion)completion
{
  BOOL wrongThread = NSThread.isMainThread;
  NSUInteger maximumRequestBytes = _fixtureConformanceBundle ? HMDFixtureMaximumMessageBytes : HMDMaximumRequestBytes;
  if (_operation == HMDConformanceOperationArchiveEndpointAttention) {
    maximumRequestBytes = HMDArchiveEndpointAttentionMaximumRequestBytes;
  }
  if (_operation == HMDConformanceOperationAppleV11SleepSemantics) {
    maximumRequestBytes = HMDAppleV11SleepSemanticsMaximumRequestBytes;
  }
  if (_operation == HMDConformanceOperationAppleV11SleepRange) {
    maximumRequestBytes = HMDAppleV11SleepRangeMaximumRequestBytes;
  }
  if (_operation == HMDConformanceOperationAppleV11Daily) {
    maximumRequestBytes = HMDAppleV11DailyMaximumRequestBytes;
  }
  if (_operation == HMDConformanceOperationAppleV11Mixed) {
    maximumRequestBytes = HMDAppleV11MixedMaximumMessageBytes;
  }
  if (_operation == HMDConformanceOperationAppleDestinationText) {
    maximumRequestBytes = HMDAppleDestinationTextMaximumMessageBytes;
  }
  if (_operation == HMDConformanceOperationAppleDriveFinalBytes) {
    maximumRequestBytes = HMDAppleDriveFinalBytesMaximumMessageBytes;
  }
  if (_operation == HMDConformanceOperationAppleScopedNotePatch || _operation == HMDConformanceOperationAppleScopedNoteMerge) {
    maximumRequestBytes = HMDAppleScopedNotePatchMaximumRequestBytes;
  }
  // Bound before taking ownership: NSMutableString.copy could allocate arbitrary input size.
  // Copy a bounded character range into our own immutable snapshot instead.
  NSString *ownedRequest = nil;
  if (!wrongThread && request && request.length <= maximumRequestBytes) {
    @try {
      NSUInteger count = request.length;
      if (count <= maximumRequestBytes) {
        std::vector<unichar> characters(count == 0 ? 1 : count);
        [request getCharacters:characters.data() range:NSMakeRange(0, count)];
        ownedRequest = [[NSString alloc] initWithCharacters:characters.data() length:count];
      }
    } @catch (NSException *exception) {
      // Concurrent mutation or an invalid native NSString is rejected without details.
    }
  }
  dispatch_async(_stateQueue, ^{
    if (wrongThread) { completion(nil, HMDError(@"host_worker_required")); return; }
    if (self->_disposed) { completion(nil, HMDError(@"host_disposed")); return; }
    if (self->_pending) { completion(nil, HMDError(@"host_busy")); return; }
    if ((self->_operation == HMDConformanceOperationAppleFileBackedAppend) != (read != nil)) {
      completion(nil, HMDError(@"invalid_request")); return;
    }
    NSData *bytes = ownedRequest.length <= maximumRequestBytes
        ? [ownedRequest dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO] : nil;
    if (!bytes || bytes.length > maximumRequestBytes) {
      completion(nil, HMDError(@"invalid_request")); return;
    }
    HMDRegistryPending *operation = [HMDRegistryPending new];
    operation.token = NSUUID.UUID.UUIDString;
    operation.completion = completion;
    operation.fileAppendRead = read;
    if (self->_planHashWitnessObserver) {
      operation.planHashWitnesses = [NSMutableArray arrayWithCapacity:HMDPlanHashLimit(self->_operation)];
    }
    self->_pending = operation;
    BOOL needsRuntime = self->_runtimeEpoch == nil;
    if (needsRuntime) self->_runtimeEpoch = NSUUID.UUID.UUIDString;
    NSString *epoch = self->_runtimeEpoch;
    NSString *token = operation.token;
    __weak HMDTypeScriptRegistryHost *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, HMDTimeoutSeconds * NSEC_PER_SEC), self->_stateQueue, ^{
      HMDTypeScriptRegistryHost *strongSelf = weakSelf;
      if (strongSelf && [strongSelf->_pending.token isEqualToString:token]) {
        [strongSelf failEpoch:epoch code:@"host_unavailable"];
      }
    });
    dispatch_async(dispatch_get_main_queue(), ^{
      @try {
        if (needsRuntime) [self preloadRuntime:epoch token:token request:ownedRequest];
        else [self callOperationWithToken:token request:ownedRequest];
      } @catch (NSException *exception) {
        [self enqueueFailureForEpoch:epoch];
      }
    });
  });
}

// Main queue only. The URL cannot be selected by a JS request or an external caller.
- (void)preloadRuntime:(NSString *)epoch token:(NSString *)token request:(NSString *)request
{
  NSString *resource = @"healthmd-registry.ios";
  if (_operation == HMDConformanceOperationAppleV8DailyJson) resource = @"healthmd-apple-v8-daily-json.ios";
  if (_operation == HMDConformanceOperationAppleV8StepsJsonPlan) resource = @"healthmd-apple-v8-steps-json-plan.ios";
  if (_operation == HMDConformanceOperationAppleV8StepsJsonMarkdownPlan) {
    resource = @"healthmd-apple-v8-steps-json-markdown-plan.ios";
  }
  if (_operation == HMDConformanceOperationAppleV11SleepRange) {
    resource = _fixtureConformanceBundle ? @"healthmd-apple-v11-sleep-range.ios" : @"healthmd-apple-v11-sleep-range-preview.ios";
  }
  if (_operation == HMDConformanceOperationAppleV11SleepSemantics) resource = @"healthmd-apple-v11-sleep-semantics.ios";
  if (_operation == HMDConformanceOperationAppleV11Daily) resource = @"healthmd-apple-v11-daily-preview.ios";
  if (_operation == HMDConformanceOperationAppleV11Mixed) resource = @"healthmd-apple-v11-mixed-preview.ios";
  if (_operation == HMDConformanceOperationAppleDestinationText) resource = @"healthmd-apple-destination-text.ios";
  if (_operation == HMDConformanceOperationAppleFileBackedAppend) resource = @"healthmd-apple-file-backed-append.ios";
  if (_operation == HMDConformanceOperationAppleDriveFinalBytes) resource = @"healthmd-apple-drive-final-bytes.ios";
  if (_operation == HMDConformanceOperationAppleScopedNotePatch) resource = @"healthmd-apple-scoped-note-patch.ios";
  if (_operation == HMDConformanceOperationAppleScopedNoteMerge) resource = @"healthmd-apple-scoped-note-merge.ios";
  if (_operation == HMDConformanceOperationSharedSetupPreview) resource = @"healthmd-shared-setup-preview.ios";
  if (_operation == HMDConformanceOperationProfileOverlap) resource = @"healthmd-profile-overlap.ios";
  if (_operation == HMDConformanceOperationComposerDraft) resource = @"healthmd-automation-composer-draft.ios";
  if (_operation == HMDConformanceOperationAutomationSentence) resource = @"healthmd-automation-sentence.ios";
  if (_operation == HMDConformanceOperationArchiveEndpointAttention) resource = @"healthmd-archive-endpoint-attention.ios";
  NSBundle *bundle = _fixtureConformanceBundle ?: NSBundle.mainBundle;
  NSURL *bundleURL = [bundle URLForResource:resource withExtension:@"js"];
  if (!bundleURL.isFileURL) { [self enqueueFailureForEpoch:epoch]; return; }
  NSNumber *fileSize = nil;
  NSNumber *regularFile = nil;
  NSNumber *symbolicLink = nil;
  const NSUInteger pinnedSize = HMDPinnedBundleSize(_operation);
  if (![bundleURL getResourceValue:&fileSize forKey:NSURLFileSizeKey error:nil]
      || ![bundleURL getResourceValue:&regularFile forKey:NSURLIsRegularFileKey error:nil]
      || ![bundleURL getResourceValue:&symbolicLink forKey:NSURLIsSymbolicLinkKey error:nil]
      || !regularFile.boolValue || symbolicLink.boolValue || fileSize.unsignedLongLongValue == 0
      || (pinnedSize && fileSize.unsignedLongLongValue != pinnedSize)
      || fileSize.unsignedLongLongValue > HMDMaximumBundleBytes) {
    [self enqueueFailureForEpoch:epoch]; return;
  }
  __weak HMDTypeScriptRegistryHost *weakSelf = self;
  [RCTJavaScriptLoader loadBundleAtURL:bundleURL onProgress:nil onComplete:^(NSError *error, RCTSource *source) {
    HMDTypeScriptRegistryHost *strongSelf = weakSelf;
    if (!strongSelf) return;
    if (error || !source || source.length == 0 || source.length > HMDMaximumBundleBytes
        || source.length != fileSize.unsignedLongLongValue
        || source.length != source.data.length || ![source.url isEqual:bundleURL]) {
      [strongSelf enqueueFailureForEpoch:epoch]; return;
    }
    if (!HMDVerifyPinnedBundle(strongSelf->_operation, source.data)) {
      [strongSelf enqueueFailureForEpoch:epoch]; return;
    }
    dispatch_async(strongSelf->_stateQueue, ^{
      // Preload may finish after cancel/close; it must not recreate a retired runtime.
      if (![strongSelf->_runtimeEpoch isEqualToString:epoch]
          || ![strongSelf->_pending.token isEqualToString:token]) return;
      dispatch_async(dispatch_get_main_queue(), ^{
        @try {
          [strongSelf startRuntime:epoch source:source];
          [strongSelf callOperationWithToken:token request:request];
        } @catch (NSException *exception) {
          [strongSelf enqueueFailureForEpoch:epoch];
        }
      });
    });
  }];
}

// Main queue only, after capture and generation validation. Never reopens a bundle from JS.
- (void)startRuntime:(NSString *)epoch source:(RCTSource *)source
{
  __weak HMDTypeScriptRegistryHost *weakSelf = self;
  HMDRegistryDelegate *delegate = [HMDRegistryDelegate new];
  delegate.localBundleURL = source.url;
  delegate.dependencyProvider = [RCTAppDependencyProvider new];
  HMDRegistryFactory *factory = [[HMDRegistryFactory alloc] initWithDelegate:delegate];
  factory.packagedSource = source;
  factory.operation = _operation;
  const NSUInteger hashLimit = HMDPlanHashLimit(_operation);
  const HMDConformanceOperation conformanceOperation = _operation;
  if (conformanceOperation == HMDConformanceOperationAppleFileBackedAppend) {
    factory.readFileAppend = ^NSData *(NSString *token, BOOL destination, uint64_t offset, NSUInteger length) {
      HMDTypeScriptRegistryHost *strongSelf = weakSelf;
      if (!strongSelf) return nil;
      __block HMDAppleFileAppendRead reader = nil;
      dispatch_sync(strongSelf->_stateQueue, ^{
        if ([strongSelf->_runtimeEpoch isEqualToString:epoch] && [strongSelf->_pending.token isEqualToString:token]) {
          reader = strongSelf->_pending.fileAppendRead;
        }
      });
      if (!reader) return nil;
      NSData *data = reader(destination, offset, length);
      __block BOOL stillPending = NO;
      dispatch_sync(strongSelf->_stateQueue, ^{
        stillPending = [strongSelf->_runtimeEpoch isEqualToString:epoch]
            && [strongSelf->_pending.token isEqualToString:token];
      });
      return stillPending ? data : nil;
    };
  }
  if (hashLimit != 0) {
    factory.claimPlanHash = ^BOOL(NSString *token) {
      HMDTypeScriptRegistryHost *strongSelf = weakSelf;
      if (!strongSelf) return NO;
      __block BOOL claimed = NO;
      dispatch_sync(strongSelf->_stateQueue, ^{
        HMDRegistryPending *pending = strongSelf->_pending;
        if ([strongSelf->_runtimeEpoch isEqualToString:epoch]
            && [pending.token isEqualToString:token]
            && pending.planHashes < hashLimit) {
          pending.planHashes = pending.planHashes + 1;
          claimed = YES;
        }
      });
      return claimed;
    };
  }
  if (_planHashWitnessObserver || conformanceOperation == HMDConformanceOperationAppleV11SleepRange
      || conformanceOperation == HMDConformanceOperationAppleV11Daily
      || conformanceOperation == HMDConformanceOperationAppleV11Mixed) {
    factory.failedOperation = ^(NSString *token) {
      HMDTypeScriptRegistryHost *strongSelf = weakSelf;
      if (!strongSelf) return;
      dispatch_async(strongSelf->_stateQueue, ^{
        if ([strongSelf->_pending.token isEqualToString:token]) {
          [strongSelf failEpoch:epoch code:@"host_unavailable"];
        }
      });
    };
  }
  if (_planHashWitnessObserver) {
    factory.recordPlanHash = ^(NSString *token, NSUInteger byteCount, NSString *sha256) {
      HMDTypeScriptRegistryHost *strongSelf = weakSelf;
      if (!strongSelf) return;
      dispatch_async(strongSelf->_stateQueue, ^{
        HMDRegistryPending *pending = strongSelf->_pending;
        if ([strongSelf->_runtimeEpoch isEqualToString:epoch]
            && [pending.token isEqualToString:token]
            && pending.planHashWitnesses.count < pending.planHashes) {
          [pending.planHashWitnesses addObject:@{@"byte_count": @(byteCount), @"sha256": sha256}];
        }
      });
    };
  }
  factory.deliver = ^(NSString *token, NSString *response) {
    HMDTypeScriptRegistryHost *strongSelf = weakSelf;
    if (!strongSelf) return;
    dispatch_async(strongSelf->_stateQueue, ^{
      if (![strongSelf->_runtimeEpoch isEqualToString:epoch]
          || ![strongSelf->_pending.token isEqualToString:token]) return;
      HMDRegistryPending *operation = strongSelf->_pending;
      strongSelf->_pending = nil;
      HMDPlanHashWitnessObserver observer = strongSelf->_planHashWitnessObserver;
      if (observer) observer([operation.planHashWitnesses copy]);
      const NSUInteger expected = response ? HMDCompletedPlanHashCount(conformanceOperation, response) : 0;
      if (response && hashLimit != 0
          && (expected == NSNotFound || operation.planHashes != expected || (observer && operation.planHashWitnesses.count != expected))) {
        operation.completion(nil, HMDError(@"host_unavailable"));
      } else {
        operation.completion(response, response ? nil : HMDError(@"invalid_request"));
      }
    });
  };
  factory.failed = ^{ [weakSelf enqueueFailureForEpoch:epoch]; };
  _factoryDelegate = delegate;
  _factory = factory;
  // This public API starts RCTHost without mounting a surface or modifying the SwiftUI window.
  _host = [factory.rootViewFactory createReactHost:nil];
  if (!_host) [self enqueueFailureForEpoch:epoch];
}

- (void)enqueueFailureForEpoch:(NSString *)epoch
{
  dispatch_async(_stateQueue, ^{ [self failEpoch:epoch code:@"host_unavailable"]; });
}

// State queue only. Token/epoch changes precede callbacks and main-thread teardown.
- (void)failEpoch:(NSString *)epoch code:(NSString *)code
{
  if (![_runtimeEpoch isEqualToString:epoch]) return;
  HMDRegistryPending *operation = _pending;
  _pending = nil;
  _runtimeEpoch = nil;
  dispatch_async(dispatch_get_main_queue(), ^{
    self->_host = nil;
    self->_factory = nil;
    self->_factoryDelegate = nil;
  });
  if (operation) operation.completion(nil, HMDError(code));
}

- (void)cancelCurrentOperation
{
  dispatch_async(_stateQueue, ^{
    if (self->_pending) [self failEpoch:self->_runtimeEpoch code:@"host_cancelled"];
  });
}

- (void)close
{
  dispatch_async(_stateQueue, ^{
    self->_disposed = YES;
    if (self->_runtimeEpoch) [self failEpoch:self->_runtimeEpoch code:@"host_disposed"];
  });
}

- (void)dealloc
{
  // Delay the final RN references' release onto the main queue even if the facade's owner drops
  // it from a worker. Queued operations retain the facade until their state transitions finish.
  RCTHost *host = _host;
  HMDRegistryFactory *factory = _factory;
  HMDRegistryDelegate *delegate = _factoryDelegate;
  HMDRegistryHostCompletion completion = _pending.completion;
  if (completion) dispatch_async(_stateQueue, ^{ completion(nil, HMDError(@"host_disposed")); });
  dispatch_async(dispatch_get_main_queue(), ^{ (void)host; (void)factory; (void)delegate; });
}
@end
