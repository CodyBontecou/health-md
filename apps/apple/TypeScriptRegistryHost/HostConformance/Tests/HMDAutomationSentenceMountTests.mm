#import <XCTest/XCTest.h>
#import <CommonCrypto/CommonDigest.h>
#import <React/RCTBundleManager.h>
#import <React/RCTDevMenu.h>
#import <React/RCTParagraphComponentView.h>
#import <React/RCTSurfaceHostingProxyRootView.h>
#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#import <ReactAppDependencyProvider/RCTAppDependencyProvider.h>

@interface HMDAutomationSentenceFactoryDelegate : RCTDefaultReactNativeFactoryDelegate
@property(nonatomic, strong) NSURL *fixtureURL;
@end

@implementation HMDAutomationSentenceFactoryDelegate
- (NSURL *)bundleURL
{
  return self.fixtureURL;
}
@end

@interface HMDAutomationSentenceMountTests : XCTestCase
@end

@implementation HMDAutomationSentenceMountTests

static UIWindow *conformanceWindow(void)
{
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class]) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) {
      if (window.isKeyWindow && window.rootViewController != nil) return window;
    }
  }
  return nil;
}

static RCTParagraphComponentView *paragraph(UIView *view, NSString *identifier)
{
  if ([view isKindOfClass:RCTParagraphComponentView.class] && [view.accessibilityIdentifier isEqual:identifier]) {
    return (RCTParagraphComponentView *)view;
  }
  for (UIView *child in view.subviews) {
    RCTParagraphComponentView *found = paragraph(child, identifier);
    if (found) return found;
  }
  return nil;
}

static NSString *nativeText(NSArray<NSArray *> *rows)
{
  NSMutableString *text = [NSMutableString new];
  for (NSArray *row in rows) [text appendString:row.lastObject];
  return text;
}

static NSUInteger editableRanges(NSAttributedString *text)
{
  __block NSUInteger count = 0;
  [text enumerateAttribute:NSUnderlineStyleAttributeName inRange:NSMakeRange(0, text.length)
                    options:0 usingBlock:^(NSNumber *value, NSRange range, BOOL *stop) {
    if (value.integerValue != NSUnderlineStyleNone) count++;
  }];
  return count;
}

static BOOL performAction(UIAccessibilityCustomAction *action)
{
  if (action.actionHandler) return action.actionHandler(action);
  id target = action.target;
  SEL selector = action.selector;
  if (!target || !selector) return NO;
  NSMethodSignature *signature = [target methodSignatureForSelector:selector];
  if (signature.numberOfArguments != 3 || signature.methodReturnLength != sizeof(BOOL)) return NO;
  NSInvocation *invocation = [NSInvocation invocationWithMethodSignature:signature];
  invocation.selector = selector;
  [invocation setArgument:&action atIndex:2];
  [invocation invokeWithTarget:target];
  BOOL result = NO;
  [invocation getReturnValue:&result];
  return result;
}

- (BOOL)waitForMountedCondition:(BOOL (^)(void))condition
{
  NSPredicate *mounted = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
    return condition();
  }];
  XCTNSPredicateExpectation *ready = [[XCTNSPredicateExpectation alloc] initWithPredicate:mounted object:nil];
  return [XCTWaiter waitForExpectations:@[ready] timeout:15] == XCTWaiterResultCompleted;
}

- (void)testMountedSentencePreservesNativeTextAndAccessibleChoiceIdentity
{
  XCTAssertTrue(NSThread.isMainThread);
  if (!NSThread.isMainThread) return;
  NSString *identifier = @"org.cocoapods.HealthMdTypeScriptRegistryHost-ConformanceHost";
  XCTAssertEqualObjects(NSBundle.mainBundle.bundleIdentifier, identifier);
  if (![NSBundle.mainBundle.bundleIdentifier isEqual:identifier]) return;

  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *asset = @"healthmd-automation-sentence-ui.ios";
  NSURL *bundleURL = [tests URLForResource:asset withExtension:@"js"];
  XCTAssertTrue(bundleURL.isFileURL);
  XCTAssertNil([NSBundle.mainBundle URLForResource:asset withExtension:@"js"]);
  NSURL *fixture = [tests URLForResource:@"automation-sentence-native-v1" withExtension:@"json"];
  NSData *data = fixture ? [NSData dataWithContentsOfURL:fixture] : nil;
  XCTAssertNotNil(data);
  if (!bundleURL.isFileURL || !data) return;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *pin = [NSMutableString new];
  for (unsigned char byte : digest) [pin appendFormat:@"%02x", byte];
  NSString *expectedPin = @"d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c";
  XCTAssertEqualObjects(pin, expectedPin);
  if (![pin isEqual:expectedPin]) return;
  NSDictionary *frozen = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  NSArray *cases = frozen[@"cases"];
  XCTAssertEqual(cases.count, 15u);
  if (cases.count != 15) return;

  BOOL windowReady = [self waitForMountedCondition:^{ return conformanceWindow() != nil; }];
  XCTAssertTrue(windowReady);
  if (!windowReady) return;
  UIView *container = conformanceWindow().rootViewController.view;
  HMDAutomationSentenceFactoryDelegate *delegate = [HMDAutomationSentenceFactoryDelegate new];
  delegate.fixtureURL = bundleURL;
  delegate.dependencyProvider = [RCTAppDependencyProvider new];
  RCTReactNativeFactory *factory = [[RCTReactNativeFactory alloc] initWithDelegate:delegate];
  RCTBundleConfiguration *config = [[RCTBundleConfiguration alloc] initWithBundleFilePath:bundleURL];
  UIView *root = [factory.rootViewFactory viewWithModuleName:@"HealthMdAutomationSentenceFixture"
                                          initialProperties:nil launchOptions:nil
                                        bundleConfiguration:config
                                       devMenuConfiguration:[RCTDevMenuConfiguration defaultConfiguration]];
  root.frame = container.bounds;
  root.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [container addSubview:root];
  @try {
    for (NSNumber *index in @[@0, @4, @5, @8]) {
      NSString *testID = [NSString stringWithFormat:@"sentence-%@", index];
      BOOL mounted = [self waitForMountedCondition:^{ return paragraph(root, testID).attributedText.length > 0; }];
      XCTAssertTrue(mounted, @"fixture %@", index);
      if (!mounted) return;
      RCTParagraphComponentView *view = paragraph(root, testID);
      NSAttributedString *text = view.attributedText;
      NSDictionary *sample = cases[index.unsignedIntegerValue];
      NSString *expected = nativeText(sample[@"apple"]);
      XCTAssertEqualObjects(expected, nativeText(sample[@"android"]));
      XCTAssertEqualObjects(text.string, expected);
      XCTAssertEqualObjects(view.accessibilityLabel, expected);
      if (index.intValue == 0) {
        UIFont *font = [text attribute:NSFontAttributeName atIndex:0 effectiveRange:nil];
        XCTAssertNotNil(font);
        XCTAssertGreaterThan(view.bounds.size.height, font.lineHeight * 1.5);
        XCTAssertEqual(editableRanges(text), 6u);
        XCTAssertEqual(view.accessibilityCustomActions.count, 6u);
      } else if (index.intValue == 8) {
        XCTAssertEqual(editableRanges(text), 2u);
        XCTAssertEqual(view.accessibilityCustomActions.count, 1u);
        XCTAssertEqualObjects(view.accessibilityCustomActions.firstObject.name, @"Edit timing");
      } else {
        XCTAssertEqual(editableRanges(text), 0u);
        XCTAssertEqual(view.accessibilityCustomActions.count, 0u);
      }
      if (index.intValue == 5) {
        NSParagraphStyle *style = [text attribute:NSParagraphStyleAttributeName atIndex:0 effectiveRange:nil];
        XCTAssertNotNil(style);
        XCTAssertEqual(style.baseWritingDirection, NSWritingDirectionRightToLeft);
      }
    }
    XCTAssertNil(paragraph(root, @"sentence-11"));
    UIAccessibilityCustomAction *action = paragraph(root, @"sentence-8").accessibilityCustomActions.firstObject;
    XCTAssertTrue(performAction(action));
    XCTAssertTrue([self waitForMountedCondition:^{
      return [paragraph(root, @"sentence-selection").attributedText.string isEqual:@"8/when"];
    }]);
  } @finally {
    [root removeFromSuperview];
    if ([root isKindOfClass:RCTSurfaceHostingProxyRootView.class]) {
      [((RCTSurfaceHostingProxyRootView *)root).surface stop];
    }
    factory.rootViewFactory.reactHost = nil;
    // The factory's delegate is weak. Keep it alive through surface teardown.
    delegate.fixtureURL = nil;
  }
}
@end
