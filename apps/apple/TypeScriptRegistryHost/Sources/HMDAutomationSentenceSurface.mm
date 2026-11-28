#import "HMDTypeScriptRegistryHost.h"
#import <TargetConditionals.h>

#import <React/RCTBundleManager.h>
#import <React/RCTDevMenu.h>
#import <React/RCTFabricSurface.h>
#import <React/RCTJavaScriptLoader.h>
#import <React/RCTSurfaceHostingProxyRootView.h>
#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#import <ReactAppDependencyProvider/RCTAppDependencyProvider.h>
#import <ReactCommon/RCTHost.h>
#import <jsi/jsi.h>

namespace jsi = facebook::jsi;

static NSString *boundedString(jsi::Runtime &runtime, const jsi::Value &value, size_t limit)
{
  if (!value.isString()) return nil;
  auto string = value.getString(runtime);
  if (string.length(runtime) > limit) return nil;
  auto utf8 = string.utf8(runtime);
  if (utf8.empty() || utf8.size() > limit) return nil;
  return [[NSString alloc] initWithBytes:utf8.data() length:utf8.size() encoding:NSUTF8StringEncoding];
}

@interface HMDSentenceFactoryDelegate : RCTDefaultReactNativeFactoryDelegate
@property(nonatomic, strong) NSURL *asset;
@end

@implementation HMDSentenceFactoryDelegate
- (NSURL *)bundleURL { return self.asset; }
@end

@interface HMDSentenceFactory : RCTReactNativeFactory
@property(nonatomic, strong) RCTSource *packagedSource;
@property(nonatomic, copy) void (^rendered)(NSString *revision, BOOL accepted);
@property(nonatomic, copy) void (^choice)(NSString *revision, NSString *token);
@property(nonatomic, copy) void (^failed)(void);
@end

@implementation HMDSentenceFactory
- (void)loadBundleAtURL:(NSURL *)url onProgress:(RCTSourceLoadProgressBlock)onProgress
             onComplete:(RCTSourceLoadBlock)onComplete
{
  if (self.packagedSource) onComplete(nil, self.packagedSource);
  else if (self.failed) self.failed();
}

- (void)host:(RCTHost *)host didInitializeRuntime:(jsi::Runtime &)runtime
{
  __weak HMDSentenceFactory *weakSelf = self;
  const char *rendered = "__healthmdSentenceRendered";
  runtime.global().setProperty(runtime, rendered, jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, rendered), 2,
      [weakSelf](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *arguments, size_t count) -> jsi::Value {
        if (count != 2 || !arguments[1].isBool()) return jsi::Value::undefined();
        NSString *revision = boundedString(rt, arguments[0], 20);
        BOOL accepted = arguments[1].getBool();
        if (revision) dispatch_async(dispatch_get_main_queue(), ^{
          HMDSentenceFactory *owner = weakSelf;
          if (owner.rendered) owner.rendered(revision, accepted);
        });
        return jsi::Value::undefined();
      }));
  const char *choice = "__healthmdSentenceChoice";
  runtime.global().setProperty(runtime, choice, jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, choice), 2,
      [weakSelf](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *arguments, size_t count) -> jsi::Value {
        if (count != 2) return jsi::Value::undefined();
        NSString *revision = boundedString(rt, arguments[0], 20);
        // Starting proposals can carry a signed 12-digit civil epoch day.
        NSString *token = boundedString(rt, arguments[1], 14);
        if (revision && token) dispatch_async(dispatch_get_main_queue(), ^{
          HMDSentenceFactory *owner = weakSelf;
          if (owner.choice) owner.choice(revision, token);
        });
        return jsi::Value::undefined();
      }));
}

- (void)host:(RCTHost *)host didReceiveJSErrorStack:(NSArray<NSDictionary<NSString *, id> *> *)stack
      message:(NSString *)message originalMessage:(NSString *)originalMessage name:(NSString *)name
      componentStack:(NSString *)componentStack exceptionId:(NSUInteger)exceptionId
      isFatal:(BOOL)isFatal extraData:(NSDictionary<NSString *, id> *)extraData
{
  dispatch_async(dispatch_get_main_queue(), ^{ if (self.failed) self.failed(); });
}
@end

@implementation HMDAutomationSentenceSurface {
  NSString *_frameJSON;
  NSUInteger _revision;
  BOOL _ready;
  BOOL _closed;
  BOOL _failed;
  void (^_rendered)(BOOL);
  void (^_choice)(NSString *);
  HMDSentenceFactoryDelegate *_delegate;
  HMDSentenceFactory *_factory;
  RCTSurfaceHostingProxyRootView *_root;
}

+ (NSURL *)asset
{
#if TARGET_OS_SIMULATOR
  NSProcessInfo *process = NSProcessInfo.processInfo;
  if (![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"com.codybontecou.obsidianhealth"] ||
      ![process.arguments containsObject:@"--uitesting"] ||
      ![process.environment[@"HEALTHMD_SYNTHETIC_AUTOMATION_SENTENCE_SURFACE"] isEqual:@"YES"]) return nil;
  return [NSBundle.mainBundle URLForResource:@"healthmd-automation-sentence-surface.ios" withExtension:@"js"];
#else
  return nil;
#endif
}

+ (BOOL)available { return [self asset] != nil; }

- (instancetype)initWithFrameJSON:(NSString *)frameJSON rendered:(void (^)(BOOL))rendered
                           choice:(void (^)(NSString *))choice
{
  NSURL *asset = [HMDAutomationSentenceSurface asset];
  if (!asset || [frameJSON lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 16384) return nil;
  self = [super initWithFrame:CGRectZero];
  if (!self) return nil;
  _frameJSON = [frameJSON copy];
  _revision = 1;
  _rendered = [rendered copy];
  _choice = [choice copy];
  __weak HMDAutomationSentenceSurface *weakSelf = self;
  [RCTJavaScriptLoader loadBundleAtURL:asset onProgress:nil onComplete:^(NSError *error, RCTSource *source) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (source && !error) [weakSelf mountAsset:asset source:source];
      else [weakSelf fail];
    });
  }];
  return self;
}

- (NSDictionary *)properties
{
  return @{@"revision": @(_revision).stringValue, @"frame": _frameJSON};
}

- (void)mountAsset:(NSURL *)asset source:(RCTSource *)source
{
  if (_closed || _failed) return;
  _delegate = [HMDSentenceFactoryDelegate new];
  _delegate.asset = asset;
  _delegate.dependencyProvider = [RCTAppDependencyProvider new];
  _factory = [[HMDSentenceFactory alloc] initWithDelegate:_delegate];
  _factory.packagedSource = source;
  __weak HMDAutomationSentenceSurface *weakSelf = self;
  _factory.rendered = ^(NSString *revision, BOOL accepted) { [weakSelf receive:revision accepted:accepted]; };
  _factory.choice = ^(NSString *revision, NSString *token) { [weakSelf receive:revision token:token]; };
  _factory.failed = ^{ dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf fail]; }); };
  UIView *root = [_factory.rootViewFactory viewWithModuleName:@"HealthMdAutomationSentenceSurface"
                                           initialProperties:self.properties launchOptions:nil
                                         bundleConfiguration:[[RCTBundleConfiguration alloc] initWithBundleFilePath:asset]
                                        devMenuConfiguration:[RCTDevMenuConfiguration defaultConfiguration]];
  if (![root isKindOfClass:RCTSurfaceHostingProxyRootView.class]) {
    [self fail];
    return;
  }
  _root = (RCTSurfaceHostingProxyRootView *)root;
  _root.sizeFlexibility = RCTRootViewSizeFlexibilityHeight;
  _root.backgroundColor = UIColor.clearColor;
  _root.frame = self.bounds;
  _root.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self addSubview:_root];
}

- (void)updateFrameJSON:(NSString *)frameJSON
{
  if (_closed || _failed || [_frameJSON isEqual:frameJSON]) return;
  if ([frameJSON lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 16384) {
    [self fail];
    return;
  }
  _frameJSON = [frameJSON copy];
  _revision++;
  _ready = NO;
  if (_rendered) _rendered(NO);
  _root.appProperties = self.properties;
}

- (void)receive:(NSString *)revision accepted:(BOOL)accepted
{
  if (_closed || _failed || ![@(_revision).stringValue isEqual:revision]) return;
  _ready = accepted;
  if (_rendered) _rendered(accepted);
}

- (void)receive:(NSString *)revision token:(NSString *)token
{
  if (!_closed && !_failed && _ready && [@(_revision).stringValue isEqual:revision] && _choice) _choice(token);
}

- (CGSize)sizeThatFits:(CGSize)size
{
  if (!_ready || !_root || size.width <= 0) return CGSizeMake(size.width, 0);
  return [_root.surface sizeThatFitsMinimumSize:CGSizeMake(size.width, 0)
                                  maximumSize:CGSizeMake(size.width, size.height)];
}

- (void)fail
{
  if (_closed || _failed) return;
  _failed = YES;
  _ready = NO;
  if (_rendered) _rendered(NO);
}

- (void)close
{
  if (_closed) return;
  _closed = YES;
  _rendered = nil;
  _choice = nil;
  [_root.surface stop];
  [_root removeFromSuperview];
  _root = nil;
  _factory.rootViewFactory.reactHost = nil;
  _factory = nil;
  _delegate = nil;
}
@end
