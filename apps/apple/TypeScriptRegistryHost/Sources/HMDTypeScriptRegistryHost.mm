#import "HMDTypeScriptRegistryHost.h"

#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#import <React/RCTJavaScriptLoader.h>
#import <React-RCTAppDelegate/RCTReactNativeFactory.h>
#import <ReactAppDependencyProvider/RCTAppDependencyProvider.h>
#import <ReactCommon/RCTHost.h>
#import <ReactCommon/TurboModule.h>
#import <jsi/jsi.h>

#include <memory>
#include <string>

// The owning Podfile must select matching Release prebuilt core/dependencies/Hermes for every
// app configuration. Defining these only for this facade cannot sanitize a Debug prebuilt core.
#if RCT_DEV || RCT_DEV_MENU || RCT_ENABLE_INSPECTOR
#error "The packaged registry host requires production React Native dependencies in every configuration"
#endif

NSErrorDomain const HMDRegistryHostErrorDomain = @"healthmd.typescript_host";
static const NSUInteger HMDMaximumRequestBytes = 1024;
static const NSUInteger HMDMaximumResponseBytes = 2 * 1024 * 1024;
static const NSUInteger HMDAppleV8MaximumMessageBytes = 4096;
static const NSUInteger HMDMaximumBundleBytes = 8 * 1024 * 1024;
// Operational bound, not a measured runtime performance qualification threshold.
static const int64_t HMDTimeoutSeconds = 30;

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
@property(nonatomic) BOOL appleV8Conformance;
@property(nonatomic, copy) void (^deliver)(NSString *token, NSString *_Nullable response);
@property(nonatomic, copy) void (^failed)(void);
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
  const bool appleV8Conformance = self.appleV8Conformance;
  const NSUInteger maximumResponseBytes =
      appleV8Conformance ? HMDAppleV8MaximumMessageBytes : HMDMaximumResponseBytes;
  const char *completionName =
      appleV8Conformance ? "__healthmdAppleV8DailyJsonComplete" : "__healthmdRegistryComplete";
  auto complete = jsi::Function::createFromHostFunction(runtime,
      jsi::PropNameID::forAscii(runtime, completionName), 2,
      [weakSelf, appleV8Conformance, maximumResponseBytes](
          jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
    HMDRegistryFactory *strongSelf = weakSelf;
    if (!strongSelf) return jsi::Value::undefined();
    const bool rejected = count == 2 && appleV8Conformance && args[1].isNull();
    if (count != 2 || !args[0].isString() || (!rejected && !args[1].isString())) {
      if (strongSelf.failed) strongSelf.failed();
      return jsi::Value::undefined();
    }
    auto tokenString = args[0].getString(rt);
    if (tokenString.length(rt) > 64) {
      if (strongSelf.failed) strongSelf.failed();
      return jsi::Value::undefined();
    }
    std::string token = tokenString.utf8(rt);
    NSString *nativeToken = token.size() <= 64
        ? [[NSString alloc] initWithBytes:token.data() length:token.size() encoding:NSUTF8StringEncoding] : nil;
    if (!nativeToken) {
      if (strongSelf.failed) strongSelf.failed();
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
@property(nonatomic, copy) HMDRegistryHostCompletion completion;
@end
@implementation HMDRegistryPending
@end

@implementation HMDTypeScriptRegistryHost {
  dispatch_queue_t _stateQueue;
  // Set only by the fixed, app-identity-checked conformance factory before publication.
  NSBundle *_appleV8ConformanceBundle;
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

+ (instancetype _Nullable)newAppleV8ConformanceHost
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
  host->_appleV8ConformanceBundle = testBundle;
  return host;
}

- (void)callOperationWithToken:(NSString *)token request:(NSString *)request
{
  NSString *module = _appleV8ConformanceBundle ? @"AppleV8DailyJsonCallable" : @"RegistryCallable";
  [_host callFunctionOnJSModule:module method:@"execute" args:@[token, request]];
}

- (void)executeRequest:(NSString *)request completion:(HMDRegistryHostCompletion)completion
{
  BOOL wrongThread = NSThread.isMainThread;
  NSUInteger maximumRequestBytes = _appleV8ConformanceBundle ? HMDAppleV8MaximumMessageBytes : HMDMaximumRequestBytes;
  // Bound before taking ownership: NSMutableString.copy could allocate arbitrary input size.
  // Copy a bounded character range into our own immutable snapshot instead.
  NSString *ownedRequest = nil;
  if (!wrongThread && request && request.length <= maximumRequestBytes) {
    @try {
      NSUInteger count = request.length;
      if (count <= maximumRequestBytes) {
        unichar characters[HMDAppleV8MaximumMessageBytes];
        [request getCharacters:characters range:NSMakeRange(0, count)];
        ownedRequest = [[NSString alloc] initWithCharacters:characters length:count];
      }
    } @catch (NSException *exception) {
      // Concurrent mutation or an invalid native NSString is rejected without details.
    }
  }
  dispatch_async(_stateQueue, ^{
    if (wrongThread) { completion(nil, HMDError(@"host_worker_required")); return; }
    if (self->_disposed) { completion(nil, HMDError(@"host_disposed")); return; }
    if (self->_pending) { completion(nil, HMDError(@"host_busy")); return; }
    NSData *bytes = ownedRequest.length <= maximumRequestBytes
        ? [ownedRequest dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO] : nil;
    if (!bytes || bytes.length > maximumRequestBytes) {
      completion(nil, HMDError(@"invalid_request")); return;
    }
    HMDRegistryPending *operation = [HMDRegistryPending new];
    operation.token = NSUUID.UUID.UUIDString;
    operation.completion = completion;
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
  NSURL *bundleURL = _appleV8ConformanceBundle
      ? [_appleV8ConformanceBundle URLForResource:@"healthmd-apple-v8-daily-json.ios" withExtension:@"js"]
      : [NSBundle.mainBundle URLForResource:@"healthmd-registry.ios" withExtension:@"js"];
  if (!bundleURL.isFileURL) { [self enqueueFailureForEpoch:epoch]; return; }
  NSNumber *fileSize = nil;
  NSNumber *regularFile = nil;
  NSNumber *symbolicLink = nil;
  if (![bundleURL getResourceValue:&fileSize forKey:NSURLFileSizeKey error:nil]
      || ![bundleURL getResourceValue:&regularFile forKey:NSURLIsRegularFileKey error:nil]
      || ![bundleURL getResourceValue:&symbolicLink forKey:NSURLIsSymbolicLinkKey error:nil]
      || !regularFile.boolValue || symbolicLink.boolValue || fileSize.unsignedLongLongValue == 0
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
  factory.appleV8Conformance = _appleV8ConformanceBundle != nil;
  factory.deliver = ^(NSString *token, NSString *response) {
    HMDTypeScriptRegistryHost *strongSelf = weakSelf;
    if (!strongSelf) return;
    dispatch_async(strongSelf->_stateQueue, ^{
      if (![strongSelf->_runtimeEpoch isEqualToString:epoch]
          || ![strongSelf->_pending.token isEqualToString:token]) return;
      HMDRegistryPending *operation = strongSelf->_pending;
      strongSelf->_pending = nil;
      operation.completion(response, response ? nil : HMDError(@"invalid_request"));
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
