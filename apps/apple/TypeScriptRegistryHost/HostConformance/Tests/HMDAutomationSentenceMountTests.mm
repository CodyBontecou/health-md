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

static NSString *rangeSentence(NSArray *nativeRange)
{
  return [NSString stringWithFormat:[nativeRange.lastObject isEqual:@"multi"]
      ? @"Write metrics for %@." : @"Write %@’s metrics.", nativeRange.firstObject];
}

static NSArray<NSString *> *editableChoices(NSAttributedString *text)
{
  NSMutableArray<NSString *> *choices = [NSMutableArray array];
  [text enumerateAttribute:NSUnderlineStyleAttributeName inRange:NSMakeRange(0, text.length)
                    options:0 usingBlock:^(NSNumber *value, NSRange range, BOOL *stop) {
    if (value.integerValue != NSUnderlineStyleNone) [choices addObject:[text.string substringWithRange:range]];
  }];
  return choices;
}

static NSUInteger editableRanges(NSAttributedString *text)
{
  return editableChoices(text).count;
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

- (NSArray *)fixtureCases:(NSString *)name expectedPin:(NSString *)expectedPin
{
  NSURL *url = [[NSBundle bundleForClass:self.class] URLForResource:name withExtension:@"json"];
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertTrue(data.length > 0 && data.length <= 32 * 1024);
  if (!data || data.length > 32 * 1024) return nil;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *pin = [NSMutableString new];
  for (unsigned char byte : digest) [pin appendFormat:@"%02x", byte];
  XCTAssertEqualObjects(pin, expectedPin);
  if (![pin isEqual:expectedPin]) return nil;
  NSDictionary *frozen = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return frozen[@"cases"];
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
  NSArray *cases = [self fixtureCases:@"automation-sentence-native-v1"
                          expectedPin:@"d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c"];
  NSArray *outputCases = [self fixtureCases:@"automation-output-choices-native-v1"
                                expectedPin:@"a6e56898f91d4684f58a8ee57fdde8988c30b4a5f05b1a9ed9f17457262057fc"];
  NSArray *rangeCases = [self fixtureCases:@"automation-range-native-v1"
                               expectedPin:@"eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02"];
  NSArray *timingCases = [self fixtureCases:@"automation-timing-native-v1"
                                expectedPin:@"08b0bcda9344945076834e88e54340a91b437f4f5ab0717d689f9b5462d1f863"];
  XCTAssertEqual(cases.count, 15u);
  XCTAssertEqual(outputCases.count, 192u);
  XCTAssertEqual(rangeCases.count, 114u);
  XCTAssertEqual(timingCases.count, 172u);
  if (!bundleURL.isFileURL || cases.count != 15 || outputCases.count != 192 ||
      rangeCases.count != 114 || timingCases.count != 172) return;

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
    [self verifyMountedOutput:outputCases root:root];
    [self verifyMountedRange:rangeCases root:root];
    [self verifyMountedTiming:timingCases ranges:rangeCases outputs:outputCases root:root];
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

- (void)verifyMountedOutput:(NSArray *)cases root:(UIView *)root
{
  NSArray *defaults = cases[10];
  XCTAssertEqualObjects(defaults[4], (@[NSNull.null, NSNull.null, NSNull.null]));
  XCTAssertEqualObjects(defaults[4], defaults[5]);
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"output-summary").attributedText.string isEqual:@"Write to Fixture folder."];
  }]);
  RCTParagraphComponentView *summary = paragraph(root, @"output-summary");
  XCTAssertEqualObjects(summary.accessibilityLabel, @"Write to Fixture folder.");
  XCTAssertEqual(summary.accessibilityCustomActions.count, 0u);

  NSArray *before = cases[105];
  NSArray *after = cases[153];
  XCTAssertEqualObjects(before[4], before[5]);
  XCTAssertEqualObjects(after[4], after[5]);
  NSArray *initialOutput = before[4];
  NSArray *refreshedOutput = after[4];
  NSString *initialText = [NSString stringWithFormat:@"Write %@ as %@ and %@.",
                           initialOutput[0], initialOutput[1], initialOutput[2]];
  NSString *refreshedText = [NSString stringWithFormat:@"Write %@ as %@ and %@.",
                             refreshedOutput[0], refreshedOutput[1], refreshedOutput[2]];
  BOOL mounted = [self waitForMountedCondition:^{
    return [paragraph(root, @"output-composer").attributedText.string isEqual:initialText];
  }];
  XCTAssertTrue(mounted);
  if (!mounted) return;
  RCTParagraphComponentView *composer = paragraph(root, @"output-composer");
  XCTAssertEqualObjects(composer.accessibilityLabel, initialText);
  XCTAssertEqual(editableRanges(composer.attributedText), 3u);
  NSArray *names = [composer.accessibilityCustomActions valueForKey:@"name"];
  XCTAssertEqualObjects(names, (@[@"Edit metrics", @"Edit formats", @"Edit note"]));
  UIAccessibilityCustomAction *formats = nil;
  for (UIAccessibilityCustomAction *action in composer.accessibilityCustomActions) {
    if ([action.name isEqual:@"Edit formats"]) formats = action;
  }
  XCTAssertTrue(performAction(formats));
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"output-composer").attributedText.string isEqual:refreshedText] &&
           [paragraph(root, @"sentence-selection").attributedText.string isEqual:@"output/formats"];
  }]);
  RCTParagraphComponentView *refreshed = paragraph(root, @"output-composer");
  XCTAssertEqualObjects(refreshed.accessibilityLabel, refreshedText);
  XCTAssertEqualObjects([refreshed.accessibilityCustomActions valueForKey:@"name"], names);
}

- (void)verifyMountedRange:(NSArray *)cases root:(UIView *)root
{
  NSString *summaryText = rangeSentence(cases[94][5]);
  NSString *initialText = rangeSentence(cases[0][5]);
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"range-summary").attributedText.string isEqual:summaryText] &&
           [paragraph(root, @"range-composer").attributedText.string isEqual:initialText];
  }]);
  RCTParagraphComponentView *summary = paragraph(root, @"range-summary");
  XCTAssertEqualObjects(summary.accessibilityLabel, summaryText);
  XCTAssertEqual(summary.accessibilityCustomActions.count, 0u);
  RCTParagraphComponentView *composer = paragraph(root, @"range-composer");
  XCTAssertEqualObjects(composer.accessibilityLabel, initialText);
  XCTAssertEqual(editableRanges(composer.attributedText), 1u);
  NSArray *names = [composer.accessibilityCustomActions valueForKey:@"name"];
  XCTAssertEqualObjects(names, (@[@"Edit date range"]));
  XCTAssertTrue(performAction(composer.accessibilityCustomActions.firstObject));
  NSString *savedText = rangeSentence(cases[39][5]);
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"range-composer").attributedText.string isEqual:savedText] &&
           [paragraph(root, @"sentence-selection").attributedText.string isEqual:@"range/range"];
  }]);
  composer = paragraph(root, @"range-composer");
  XCTAssertEqualObjects(composer.accessibilityLabel, savedText);
  XCTAssertEqual(editableRanges(composer.attributedText), 1u);
  XCTAssertEqualObjects([composer.accessibilityCustomActions valueForKey:@"name"], names);
}

- (void)verifyMountedTiming:(NSArray *)timing ranges:(NSArray *)ranges outputs:(NSArray *)outputs root:(UIView *)root
{
  XCTAssertEqualObjects(timing[82][3], (@[@"refresh", @YES, @"paused", @"hour", @3]));
  XCTAssertEqualObjects(timing[0][3], (@[@"manual", @NO, @"none", NSNull.null, NSNull.null]));
  XCTAssertEqualObjects(timing[38][3], (@[@"weekly", @NO, @"weekday", @7, NSNull.null]));
  NSString *summaryText = [NSString stringWithFormat:@"Paused · Every 3 hours, write %@.", ranges[94][5][0]];
  NSString *range = ranges[39][5][0];
  NSString *formats = outputs[153][4][1];
  NSString *suffix = [NSString stringWithFormat:@", write %@ as %@.", range, formats];
  NSString *initialText = [@"On demand" stringByAppendingString:suffix];
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"timing-summary").attributedText.string isEqual:summaryText] &&
           [paragraph(root, @"timing-composer").attributedText.string isEqual:initialText];
  }]);
  RCTParagraphComponentView *summary = paragraph(root, @"timing-summary");
  XCTAssertEqualObjects(summary.accessibilityLabel, summaryText);
  XCTAssertEqual(summary.accessibilityCustomActions.count, 0u);
  RCTParagraphComponentView *composer = paragraph(root, @"timing-composer");
  XCTAssertEqualObjects(composer.accessibilityLabel, initialText);
  NSArray *names = [composer.accessibilityCustomActions valueForKey:@"name"];
  XCTAssertEqualObjects(names, (@[@"Edit timing", @"Edit date range", @"Edit formats"]));
  XCTAssertTrue(performAction(composer.accessibilityCustomActions.firstObject));
  NSString *savedText = [@"Every Sunday at 5:15 PM" stringByAppendingString:suffix];
  XCTAssertTrue([self waitForMountedCondition:^{
    return [paragraph(root, @"timing-composer").attributedText.string isEqual:savedText] &&
           [paragraph(root, @"sentence-selection").attributedText.string isEqual:@"timing/when"];
  }]);
  composer = paragraph(root, @"timing-composer");
  XCTAssertEqualObjects(composer.accessibilityLabel, savedText);
  XCTAssertEqualObjects(editableChoices(composer.attributedText), (@[@"Sunday", range, formats]));
  XCTAssertEqualObjects([composer.accessibilityCustomActions valueForKey:@"name"], names);
}
@end
