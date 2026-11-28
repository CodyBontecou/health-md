#import <XCTest/XCTest.h>
#import <CommonCrypto/CommonDigest.h>
#import <CoreFoundation/CFByteOrder.h>
#import <HealthMdTypeScriptRegistryHost/HMDTypeScriptRegistryHost.h>

typedef void (^HMDMixedPlanHashWitnessObserver)(NSArray<NSDictionary<NSString *, id> *> *witnesses);

// Declared only for this synthetic test target. A product bundle cannot construct it.
@interface HMDTypeScriptRegistryHost (SyntheticConformance)
+ (instancetype _Nullable)newAppleV8ConformanceHost;
+ (instancetype _Nullable)newAppleV8StepsJsonPlanConformanceHost;
+ (instancetype _Nullable)newSharedSetupPreviewConformanceHost;
+ (instancetype _Nullable)newProfileOverlapConformanceHost;
+ (instancetype _Nullable)newComposerDraftConformanceHost;
+ (instancetype _Nullable)newAutomationSentenceConformanceHost;
+ (instancetype _Nullable)newAppleV8StepsJsonMarkdownPlanConformanceHostWithHashWitnessObserver:
    (HMDMixedPlanHashWitnessObserver)observer;
+ (instancetype _Nullable)newAppleV11SleepRangeConformanceHostWithHashWitnessObserver:
    (HMDMixedPlanHashWitnessObserver)observer;
@end

@interface HMDRegistryHostConformanceTests : XCTestCase
@end

@implementation HMDRegistryHostConformanceTests

- (NSDictionary *)corpus
{
  NSURL *fixture = [[NSBundle bundleForClass:self.class] URLForResource:@"registry-oracle-v1" withExtension:@"json"];
  XCTAssertNotNil(fixture);
  NSData *data = fixture ? [NSData dataWithContentsOfURL:fixture] : nil;
  XCTAssertNotNil(data);
  if (!data) return @{};
  NSError *error = nil;
  NSDictionary *corpus = [NSJSONSerialization JSONObjectWithData:data options:0 error:&error];
  XCTAssertNil(error);
  XCTAssertTrue([corpus isKindOfClass:NSDictionary.class]);
  return [corpus isKindOfClass:NSDictionary.class] ? corpus : @{};
}

- (NSString *)sha256:(NSData *)bytes
{
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
  NSMutableString *hex = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
  for (NSUInteger i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hex appendFormat:@"%02x", digest[i]];
  return hex;
}

// Only XCTest's main runloop waits. The facade is always invoked on a worker and completes on
// its private serial queue. No blocking wait is introduced into production application code.
- (void)invoke:(NSString *)request host:(HMDTypeScriptRegistryHost *)host
        assert:(void (^)(NSString *, NSError *))assertion
{
  XCTestExpectation *finished = [self expectationWithDescription:@"host operation completed"];
  finished.assertForOverFulfill = YES;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    [host executeRequest:request completion:^(NSString *response, NSError *error) {
      XCTAssertFalse(NSThread.isMainThread);
      assertion(response, error);
      [finished fulfill];
    }];
  });
  [self waitForExpectations:@[finished] timeout:35.0];
}

- (void)assertError:(NSError *)error response:(NSString *)response code:(NSString *)code
{
  XCTAssertNil(response);
  XCTAssertNotNil(error);
  XCTAssertEqualObjects(error.domain, HMDRegistryHostErrorDomain);
  XCTAssertEqualObjects(error.userInfo[@"code"], code);
  XCTAssertEqualObjects(error.localizedDescription, code);
}

- (NSDictionary *)previewFrame:(NSDictionary *)fields host:(HMDTypeScriptRegistryHost *)host
{
  NSError *error = nil;
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:fields options:0 error:&error];
  XCTAssertNil(error);
  const NSUInteger requestLimit = 4096;
  XCTAssertLessThanOrEqual(encoded.length, requestLimit);
  NSString *request = [[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
  XCTAssertNotNil(request);
  if (!request || encoded.length > requestLimit) return @{};
  __block NSDictionary *result = @{};
  [self invoke:request host:host assert:^(NSString *response, NSError *failure) {
    XCTAssertNil(failure);
    XCTAssertNotNil(response);
    NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding];
    if (!bytes) return;
    NSError *decodeError = nil;
    id reply = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:&decodeError];
    XCTAssertNil(decodeError);
    if (![reply isKindOfClass:NSDictionary.class]) return;
    XCTAssertEqualObjects(reply[@"ok"], @YES);
    if ([reply[@"result"] isKindOfClass:NSDictionary.class]) result = reply[@"result"];
  }];
  return result;
}

- (NSDictionary *)uploadPreviewFixture:(NSData *)input host:(HMDTypeScriptRegistryHost *)host
{
  NSDictionary *opened = [self previewFrame:@{@"operation": @"preview", @"phase": @"open",
                                             @"length": @(input.length)} host:host];
  if (![opened[@"ok"] isEqual:@YES]) return opened;
  // Keep the base64 payload and control together below the existing 4096-byte native limit.
  const NSUInteger chunkBytes = 2048;
  for (NSUInteger offset = 0; offset < input.length; offset += chunkBytes) {
    NSData *chunk = [input subdataWithRange:NSMakeRange(offset, MIN(input.length - offset, chunkBytes))];
    NSDictionary *appended = [self previewFrame:@{@"operation": @"preview", @"phase": @"append",
                                                 @"offset": @(offset), @"chunk": [chunk base64EncodedStringWithOptions:0]} host:host];
    if (![appended[@"ok"] isEqual:@YES]) return appended;
  }
  return [self previewFrame:@{@"operation": @"preview", @"phase": @"finish"} host:host];
}

- (void)testSharedSetupPreviewThroughPackagedAppleHermes
{
  NSString *const resourceName = @"healthmd-shared-setup-preview.ios";
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  XCTAssertNotNil([tests URLForResource:resourceName withExtension:@"js"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:resourceName withExtension:@"js"]);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newSharedSetupPreviewConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  NSArray *fixtures = @[
    @[@"apple-shared-setup-v2", @"51c4151a040f487cc1f1b1fff1fa9cd0dc7891babf1395d5e1c5ade58e7807c0", @"profile-004", @4],
    @[@"android-shared-setup-v2", @"1072b48321ec8a3a19c3dfd900108bac0527df62c57d0fd326ca82488ded72d0", @"profile-002", @2]
  ];
  for (NSArray *fixture in fixtures) {
    NSURL *url = [tests URLForResource:fixture[0] withExtension:@"json"];
    XCTAssertNotNil(url);
    NSData *input = url ? [NSData dataWithContentsOfURL:url] : nil;
    XCTAssertNotNil(input);
    if (!input) continue;
    XCTAssertEqualObjects([self sha256:input], fixture[1]);
    NSDictionary *summary = [self uploadPreviewFixture:input host:host];
    XCTAssertEqualObjects(summary, (@{@"ok": @YES, @"activeBundleId": fixture[2], @"profileCount": fixture[3]}));
    NSDictionary *second = [self previewFrame:@{@"operation": @"preview", @"phase": @"profile", @"index": @1} host:host];
    XCTAssertEqualObjects(second[@"bundleId"], @"profile-002");
    XCTAssertEqualObjects(second[@"destinationKindIsSupported"], @YES);
    if ([fixture[0] isEqual:@"apple-shared-setup-v2"]) {
      XCTAssertEqualObjects(second[@"destinationKind"], @"connected_mac");
      XCTAssertEqualObjects(second[@"supportedMetricIds"], (@[@"heart_rate_avg", @"sleep_core"]));
    } else {
      XCTAssertEqualObjects(second[@"destinationKind"], @"device_folder");
      XCTAssertEqualObjects(second[@"supportedMetricIds"], (@[@"sleep_core"]));
      XCTAssertEqualObjects(second[@"unavailableMetricIds"], (@[@"android.hrv_rmssd"]));
    }
  }
  NSDictionary *oversized = [self previewFrame:@{@"operation": @"preview", @"phase": @"open", @"length": @4194305} host:host];
  XCTAssertEqualObjects(oversized, (@{@"ok": @NO, @"reason": @"too_large"}));
  NSData *legacy = [@"{\"schema\":\"healthmd.shared_setup\",\"schema_version\":1}" dataUsingEncoding:NSUTF8StringEncoding];
  XCTAssertEqualObjects([self uploadPreviewFixture:legacy host:host], (@{@"ok": @NO, @"reason": @"unsupported_version"}));
  NSDictionary *afterRefusal = [self previewFrame:@{@"operation": @"preview", @"phase": @"profile", @"index": @0} host:host];
  XCTAssertEqualObjects(afterRefusal, (@{@"ok": @NO, @"reason": @"invalid_request"}));
  XCTAssertEqualObjects([self previewFrame:@{@"operation": @"apply"} host:host], (@{@"ok": @NO, @"reason": @"invalid_request"}));
  [host close];
}

- (void)testProfileOverlapThroughPackagedAppleHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *resource = @"healthmd-profile-overlap.ios";
  XCTAssertNotNil([tests URLForResource:resource withExtension:@"js"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:resource withExtension:@"js"]);
  NSURL *url = [tests URLForResource:@"apple-profile-overlap-native-projection-v1" withExtension:@"json"];
  XCTAssertNotNil(url);
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertNotNil(data);
  if (!data) return;
  XCTAssertEqualObjects([self sha256:data], @"2ef5e8a067632f631e7973ad3a8e52df219210712a7cc70cd28babc4eb3e12a3");
  NSArray<NSDictionary *> *fixtures = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  XCTAssertEqual(fixtures.count, 4u);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newProfileOverlapConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  for (NSDictionary *fixture in fixtures) {
    NSData *input = [NSJSONSerialization dataWithJSONObject:fixture[@"input"] options:0 error:nil];
    NSString *request = [[NSString alloc] initWithData:input encoding:NSUTF8StringEncoding];
    NSData *expectedData = [NSJSONSerialization dataWithJSONObject:fixture[@"expected"] options:0 error:nil];
    NSString *expected = [[NSString alloc] initWithData:expectedData encoding:NSUTF8StringEncoding];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      XCTAssertEqualObjects(response, expected);
    }];
  }
  [self invoke:@"[{\"profileKey\":0,\"destinationKey\":\"synthetic-root\",\"formats\":[]}]" host:host
         assert:^(NSString *response, NSError *error) {
    XCTAssertNil(response);
    XCTAssertEqualObjects(error.userInfo[@"code"], @"invalid_request");
  }];
  [self invoke:@"[]" host:host assert:^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    XCTAssertEqualObjects(response, @"[]");
  }];
  [host close];
}

- (void)testComposerDraftThroughPackagedAppleHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *resource = @"healthmd-automation-composer-draft.ios";
  XCTAssertNotNil([tests URLForResource:resource withExtension:@"js"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:resource withExtension:@"js"]);
  NSURL *url = [tests URLForResource:@"automation-composer-draft-native-transitions-v1" withExtension:@"json"];
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertNotNil(data);
  if (!data) return;
  XCTAssertEqualObjects([self sha256:data], @"3ce3256b3e90252ccdd5d736d4bf27e1e86e04164ca608dae4e63a1a21db896e");
  NSArray<NSArray *> *transitions = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  XCTAssertEqual(transitions.count, 10u);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newComposerDraftConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  for (NSArray *transition in transitions) {
    NSData *input = [NSJSONSerialization dataWithJSONObject:transition[0] options:0 error:nil];
    NSData *output = [NSJSONSerialization dataWithJSONObject:transition[1] options:0 error:nil];
    NSString *request = [[NSString alloc] initWithData:input encoding:NSUTF8StringEncoding];
    NSString *expected = [[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      XCTAssertEqualObjects(response, expected);
    }];
  }
  [self invoke:@"[[[0,true],[0,false]],null,1,false]" host:host assert:^(NSString *response, NSError *error) {
    XCTAssertNil(response);
    XCTAssertEqualObjects(error.userInfo[@"code"], @"invalid_request");
  }];
  [self invoke:@"[[],null,null,false]" host:host assert:^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    XCTAssertEqualObjects(response, @"[[],true,false]");
  }];
  [host close];
}

- (NSArray *)normalizedSentence:(NSArray<NSArray *> *)rows
{
  NSMutableArray<NSArray *> *result = [NSMutableArray new];
  for (NSArray *row in rows) {
    NSArray *previous = result.lastObject;
    if ([row[0] isEqual:@"text"] && [previous.firstObject isEqual:@"text"]) {
      result[result.count - 1] = @[@"text", [previous[1] stringByAppendingString:row[1]]];
    } else {
      [result addObject:row];
    }
  }
  return result;
}

- (void)testAutomationSentenceThroughPackagedAppleHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *resource = @"healthmd-automation-sentence.ios";
  XCTAssertNotNil([tests URLForResource:resource withExtension:@"js"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:resource withExtension:@"js"]);
  NSURL *url = [tests URLForResource:@"automation-sentence-native-v1" withExtension:@"json"];
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertNotNil(data);
  if (!data) return;
  XCTAssertEqualObjects([self sha256:data], @"d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c");
  NSDictionary *fixture = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  NSArray *cases = fixture[@"cases"];
  NSArray *periods = fixture[@"periods"];
  XCTAssertEqual(cases.count, 15u);
  XCTAssertEqual(periods.count, 26u);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newAutomationSentenceConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  [self invoke:@"[\"sentence\",15]" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [cases enumerateObjectsUsingBlock:^(NSDictionary *sample, NSUInteger index, BOOL *stop) {
    NSArray *apple = [self normalizedSentence:sample[@"apple"]];
    NSArray *android = [self normalizedSentence:sample[@"android"]];
    id expected = [apple isEqual:android] ? (id)apple : NSNull.null;
    NSString *request = [NSString stringWithFormat:@"[\"sentence\",%lu]", (unsigned long)index];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding];
      XCTAssertNotNil(bytes);
      if (bytes) XCTAssertEqualObjects([NSJSONSerialization JSONObjectWithData:bytes
          options:NSJSONReadingFragmentsAllowed error:nil], expected, @"fixture %lu", (unsigned long)index);
    }];
  }];
  [periods enumerateObjectsUsingBlock:^(NSArray *row, NSUInteger index, BOOL *stop) {
    NSString *request = [NSString stringWithFormat:@"[\"period\",%lu]", (unsigned long)index];
    NSString *expected = [NSString stringWithFormat:@"\"%@\"", row[1]];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      XCTAssertEqualObjects(response, expected);
    }];
  }];
  [host close];
}

- (void)testAutomationOutputChoicesThroughPackagedAppleHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *fixtureName = @"automation-output-choices-native-v1";
  XCTAssertNil([NSBundle.mainBundle URLForResource:fixtureName withExtension:@"json"]);
  NSURL *url = [tests URLForResource:fixtureName withExtension:@"json"];
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertNotNil(data);
  if (!data) return;
  XCTAssertEqualObjects([self sha256:data], @"a6e56898f91d4684f58a8ee57fdde8988c30b4a5f05b1a9ed9f17457262057fc");
  NSDictionary *fixture = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  NSArray *cases = fixture[@"cases"];
  XCTAssertEqual(cases.count, 192u);
  XCTAssertEqual([fixture[@"android_raw"] count], 2u);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newAutomationSentenceConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  [self invoke:@"[\"output\",192]" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [cases enumerateObjectsUsingBlock:^(NSArray *row, NSUInteger index, BOOL *stop) {
    BOOL divergent = [row[0] isEqual:@"composer"] && [row[1] intValue] == 0;
    NSArray *expected = divergent ? @[NSNull.null, NSNull.null] : @[row[4], row[5]];
    NSString *request = [NSString stringWithFormat:@"[\"output\",%lu]", (unsigned long)index];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding];
      XCTAssertNotNil(bytes);
      if (bytes) XCTAssertEqualObjects([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil],
                                      expected, @"output fixture %lu", (unsigned long)index);
    }];
  }];
  for (NSUInteger index = 0; index < 2; index++) {
    NSString *request = [NSString stringWithFormat:@"[\"output-raw\",%lu]", (unsigned long)index];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      XCTAssertEqualObjects(response, @"null");
    }];
  }
  [host close];
}

- (void)testAutomationRangesThroughPackagedAppleHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *fixtureName = @"automation-range-native-v1";
  XCTAssertNil([NSBundle.mainBundle URLForResource:fixtureName withExtension:@"json"]);
  NSURL *url = [tests URLForResource:fixtureName withExtension:@"json"];
  NSData *data = url ? [NSData dataWithContentsOfURL:url] : nil;
  XCTAssertNotNil(data);
  if (!data) return;
  XCTAssertEqualObjects([self sha256:data], @"eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02");
  NSDictionary *fixture = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  NSArray *cases = fixture[@"cases"];
  XCTAssertEqual(cases.count, 114u);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newAutomationSentenceConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  [self invoke:@"[\"range\",114]" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [cases enumerateObjectsUsingBlock:^(NSArray *row, NSUInteger index, BOOL *stop) {
    NSMutableArray *expected = [NSMutableArray arrayWithCapacity:2];
    for (NSArray *nativeRange in @[row[5], row[6]]) {
      NSString *label = nativeRange.firstObject;
      BOOL rolling = [nativeRange.lastObject isEqual:@"multi"];
      if (rolling) {
        NSString *number = [[label componentsSeparatedByString:@" "][2] stringByReplacingOccurrencesOfString:@"," withString:@""];
        [expected addObject:@[@"rolling", @(number.longLongValue)]];
      } else {
        [expected addObject:@[label, @1]];
      }
    }
    NSString *request = [NSString stringWithFormat:@"[\"range\",%lu]", (unsigned long)index];
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding];
      XCTAssertNotNil(bytes);
      if (bytes) XCTAssertEqualObjects([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil],
                                      expected, @"range fixture %lu", (unsigned long)index);
    }];
  }];
  [host close];
}

- (void)testAll150FrozenIncumbentCasesMatchPackagedRuntimeByteLengthsAndHashes
{
  // Resource is in the synthetic app's main bundle, exactly as in the application package.
  XCTAssertNotNil([NSBundle.mainBundle URLForResource:@"healthmd-registry.ios" withExtension:@"js"]);
  NSArray *cases = [self corpus][@"cases"];
  XCTAssertEqual(cases.count, 150U);
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  for (NSUInteger index = 0; index < cases.count; index++) {
    @autoreleasepool {
      NSDictionary *fixture = cases[index];
      [self invoke:fixture[@"request_utf8"] host:host assert:^(NSString *response, NSError *error) {
        // Report only case index and health-free lengths/digests, never the returned JSON bytes.
        XCTAssertNil(error, @"case %lu", (unsigned long)index);
        XCTAssertTrue(response != nil, @"case %lu", (unsigned long)index);
        NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
        XCTAssertTrue(bytes != nil, @"case %lu", (unsigned long)index);
        XCTAssertEqual(bytes.length, [fixture[@"response_length"] unsignedLongLongValue], @"case %lu", (unsigned long)index);
        if (bytes) XCTAssertEqualObjects([self sha256:bytes], fixture[@"response_sha256"], @"case %lu", (unsigned long)index);
      }];
    }
  }
  [host close];
  [self invoke:@"{}" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
  }];
}

- (void)testNativeRequestBoundsRejectBeforeRuntimeStartup
{
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  NSMutableString *oversized = [NSMutableString stringWithCapacity:1025];
  for (NSUInteger i = 0; i < 1025; i++) [oversized appendString:@"x"];
  NSMutableString *multibyte = [NSMutableString new];
  for (NSUInteger i = 0; i < 257; i++) [multibyte appendString:@"😀"];
  unichar unpairedSurrogate = 0xd800;
  NSString *invalidUnicode = [[NSString alloc] initWithCharacters:&unpairedSurrogate length:1];
  for (NSString *request in @[oversized, multibyte, invalidUnicode]) {
    [self invoke:request host:host assert:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"invalid_request"];
    }];
  }
  [host close];
}

- (void)testMainThreadInvocationRejectsWithoutStartingRuntime
{
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  XCTestExpectation *finished = [self expectationWithDescription:@"main invocation rejected"];
  finished.assertForOverFulfill = YES;
  dispatch_async(dispatch_get_main_queue(), ^{
    [host executeRequest:@"{}" completion:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"host_worker_required"];
      [finished fulfill];
    }];
  });
  [self waitForExpectations:@[finished] timeout:5.0];
  [host close];
}

- (void)testClosedHostCannotRestart
{
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  [host close];
  [self invoke:@"{}" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
  }];
  [host close];
  [self invoke:@"{}" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
  }];
}

// The short main-queue gate is test-only. It prevents RN startup while the serial native state
// queue processes accepted work plus cancel/close, making these races deterministic.
- (void)withMainQueueHeld:(void (^)(dispatch_semaphore_t))work callbacks:(NSUInteger)count
{
  void (^gate)(void) = ^{
    dispatch_semaphore_t completed = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ work(completed); });
    for (NSUInteger i = 0; i < count; i++) {
      XCTAssertEqual(dispatch_semaphore_wait(completed, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)), 0L);
    }
  };
  if (NSThread.isMainThread) gate();
  else dispatch_sync(dispatch_get_main_queue(), gate);
}

- (void)testCancellationBeforeStartupIsLocalAndHostCanExecuteNextOperation
{
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  XCTestExpectation *cancelled = [self expectationWithDescription:@"pre-start operation cancelled once"];
  cancelled.assertForOverFulfill = YES;
  [self withMainQueueHeld:^(dispatch_semaphore_t completed) {
    [host executeRequest:@"{}" completion:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"host_cancelled"];
      [cancelled fulfill];
      dispatch_semaphore_signal(completed);
    }];
    [host cancelCurrentOperation];
  } callbacks:1];
  [self waitForExpectations:@[cancelled] timeout:5.0];
  NSDictionary *fixture = [self corpus][@"cases"][1];
  [self invoke:fixture[@"request_utf8"] host:host assert:^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    XCTAssertTrue(bytes != nil);
    if (bytes) XCTAssertEqualObjects([self sha256:bytes], fixture[@"response_sha256"]);
  }];
  [host close];
}

- (void)testSinglePendingOperationRejectsConcurrencyAndCloseEndsPendingWork
{
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost new];
  XCTestExpectation *disposed = [self expectationWithDescription:@"pending operation disposed once"];
  XCTestExpectation *busy = [self expectationWithDescription:@"concurrent operation rejected once"];
  disposed.assertForOverFulfill = YES;
  busy.assertForOverFulfill = YES;
  [self withMainQueueHeld:^(dispatch_semaphore_t completed) {
    [host executeRequest:@"{}" completion:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"host_disposed"];
      [disposed fulfill];
      dispatch_semaphore_signal(completed);
    }];
    [host executeRequest:@"{}" completion:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"host_busy"];
      [busy fulfill];
      dispatch_semaphore_signal(completed);
    }];
    [host close];
  } callbacks:2];
  [self waitForExpectations:@[disposed, busy] timeout:5.0];
  [self invoke:@"{}" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
  }];
}

- (void)testAppleV8DailyJsonMatchesFrozenNativeAndRustBytes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSURL *fixtureURL = [tests URLForResource:@"apple-v8-daily-json-shadow-oracle-v1" withExtension:@"json"];
  NSURL *assetURL = [tests URLForResource:@"healthmd-apple-v8-daily-json.ios" withExtension:@"js"];
  XCTAssertNotNil(fixtureURL);
  XCTAssertNotNil(assetURL);
  XCTAssertNil([NSBundle.mainBundle URLForResource:@"healthmd-apple-v8-daily-json.ios" withExtension:@"js"]);
  if (!fixtureURL || !assetURL) return;

  NSData *fixture = [NSData dataWithContentsOfURL:fixtureURL];
  NSString *digest = fixture ? [self sha256:fixture] : nil;
  NSString *frozenDigest = @"cb84d4acda340af867787fa93436fb29afae989705108a4b7100579dbb587ec3";
  XCTAssertEqualObjects(digest, frozenDigest);
  if (![digest isEqualToString:frozenDigest]) return;
  NSDictionary *oracle = [NSJSONSerialization JSONObjectWithData:fixture options:0 error:nil];
  NSData *expected = [[NSData alloc] initWithBase64EncodedString:oracle[@"expected"][@"content_base64"] options:0];
  XCTAssertNotNil(expected);
  if (!expected) return;

  // The immutable compact fixture contains the exact cross-host request projection.
  NSString *raw = [[NSString alloc] initWithData:fixture encoding:NSUTF8StringEncoding];
  NSRange marker = [raw rangeOfString:@"\"request\":"];
  XCTAssertNotEqual(marker.location, NSNotFound);
  if (marker.location == NSNotFound) return;
  NSUInteger start = NSMaxRange(marker);
  NSRange end = [raw rangeOfString:@",\"expected\":" options:0 range:NSMakeRange(start, raw.length - start)];
  XCTAssertNotEqual(end.location, NSNotFound);
  if (end.location == NSNotFound) return;
  NSString *request = [raw substringWithRange:NSMakeRange(start, end.location - start)];
  NSData *requestBytes = [request dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
  XCTAssertEqual(requestBytes.length, 1026U);
  XCTAssertEqual(requestBytes.length, [oracle[@"request_bytes"] unsignedLongLongValue]);
  XCTAssertEqualObjects([self sha256:requestBytes], oracle[@"request_sha256"]);

  HMDTypeScriptRegistryHost *registry = [HMDTypeScriptRegistryHost new];
  [self invoke:request host:registry assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [registry close];

  void (^assertArtifact)(NSString *, NSError *) = ^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    NSData *body = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    XCTAssertTrue(body != nil);
    XCTAssertTrue([body isEqualToData:expected]);
    XCTAssertEqual(body.length, [oracle[@"expected"][@"byte_count"] unsignedLongLongValue]);
    if (body) XCTAssertEqualObjects([self sha256:body], oracle[@"expected"][@"sha256"]);
  };
  HMDTypeScriptRegistryHost *first = [HMDTypeScriptRegistryHost newAppleV8ConformanceHost];
  XCTAssertNotNil(first);
  if (!first) return;
  NSString *oversized = [@"" stringByPaddingToLength:2049 withString:@"é" startingAtIndex:0];
  [self invoke:oversized host:first assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [self invoke:request host:first assert:assertArtifact];
  NSString *unsupported = [request stringByReplacingOccurrencesOfString:@"apple_health_data_v8"
                                                               withString:@"apple_health_data_v11"];
  XCTAssertNotEqualObjects(unsupported, request);
  for (NSString *invalid in @[@"{", unsupported]) {
    [self invoke:invalid host:first assert:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"invalid_request"];
    }];
  }
  [self invoke:request host:first assert:assertArtifact];
  [first close];

  HMDTypeScriptRegistryHost *second = [HMDTypeScriptRegistryHost newAppleV8ConformanceHost];
  XCTAssertNotNil(second);
  if (!second) return;
  [self invoke:request host:second assert:assertArtifact];
  [second close];
}

- (void)testAppleV8StepsJsonPlanMatchesExactNativeAndRustPlan
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSURL *fixtureURL = [tests URLForResource:@"apple-v8-steps-json-plan-oracle-v1" withExtension:@"json"];
  NSURL *assetURL = [tests URLForResource:@"healthmd-apple-v8-steps-json-plan.ios" withExtension:@"js"];
  XCTAssertNotNil(fixtureURL);
  XCTAssertNotNil(assetURL);
  XCTAssertNil([NSBundle.mainBundle URLForResource:@"healthmd-apple-v8-steps-json-plan.ios" withExtension:@"js"]);
  if (!fixtureURL || !assetURL) return;

  NSData *fixture = [NSData dataWithContentsOfURL:fixtureURL];
  NSString *fixtureSHA256 = @"6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761";
  XCTAssertEqualObjects([self sha256:fixture], fixtureSHA256);
  if (![[self sha256:fixture] isEqualToString:fixtureSHA256]) return;
  NSDictionary *oracle = [NSJSONSerialization JSONObjectWithData:fixture options:0 error:nil];
  NSData *expected = [oracle[@"expected_plan_utf8"] dataUsingEncoding:NSUTF8StringEncoding];
  NSString *expectedSHA256 = @"3444cc4f2a3f2ad4c6b7fdd22ee2ad75c8e64d3f7e425fc054aa1e1bd142c491";
  XCTAssertEqual(expected.length, 953U);
  XCTAssertEqualObjects([self sha256:expected], expectedSHA256);

  NSDictionary *arguments = @{
    @"config": oracle[@"semantic_configuration_utf8"],
    @"batch": oracle[@"semantic_batch_utf8"],
    @"requestId": oracle[@"request_id"],
    @"folder": oracle[@"folder"],
  };
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:arguments options:NSJSONWritingSortedKeys error:nil];
  NSString *request = [[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
  XCTAssertNotNil(request);
  XCTAssertGreaterThan(encoded.length, 1024U);
  XCTAssertLessThanOrEqual(encoded.length, 4096U);
  if (!request) return;

  void (^assertPlan)(NSString *, NSError *) = ^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    NSData *body = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    XCTAssertTrue([body isEqualToData:expected]);
    XCTAssertEqualObjects([self sha256:body], expectedSHA256);
  };
  HMDTypeScriptRegistryHost *host = [HMDTypeScriptRegistryHost newAppleV8StepsJsonPlanConformanceHost];
  XCTAssertNotNil(host);
  if (!host) return;
  [self invoke:request host:host assert:assertPlan];
  [self invoke:@"{" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
  }];
  [self invoke:request host:host assert:assertPlan];
  [host close];
  [self invoke:request host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
  }];
}

- (NSString *)appleV8MixedRequest:(NSDictionary *)request
{
  NSError *error = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:request
                                               options:NSJSONWritingSortedKeys | NSJSONWritingWithoutEscapingSlashes
                                                 error:&error];
  XCTAssertNil(error);
  XCTAssertNotNil(data);
  NSString *encoded = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
  XCTAssertNotNil(encoded);
  return encoded ?: @"";
}

- (NSArray<NSDictionary<NSString *, id> *> *)expectedPlanWitnesses:(NSDictionary *)plan
{
  NSArray<NSDictionary *> *items = plan[@"items"];
  NSMutableArray *witnesses = [NSMutableArray arrayWithCapacity:2 * items.count];
  for (NSDictionary *item in items) {
    NSData *body = [[NSData alloc] initWithBase64EncodedString:item[@"content_base64"] options:0];
    XCTAssertNotNil(body);
    XCTAssertEqual(body.length, [item[@"byte_count"] unsignedIntegerValue]);
    if (!body) return @[];
    XCTAssertEqualObjects([self sha256:body], item[@"sha256"]);
    NSMutableData *identity = [NSMutableData dataWithBytes:"healthmd.artifact_id.v1"
                                                  length:sizeof("healthmd.artifact_id.v1")];
    NSArray<NSString *> *fields = @[
      plan[@"request_id"], plan[@"session_id"], plan[@"profile"], item[@"relative_path"],
      item[@"media_type"], item[@"write_mode"], item[@"sha256"],
    ];
    for (NSString *field in fields) {
      NSData *bytes = [field dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
      uint64_t length = CFSwapInt64HostToBig(bytes.length);
      [identity appendBytes:&length length:sizeof(length)];
      [identity appendData:bytes];
    }
    XCTAssertEqualObjects([self sha256:identity], item[@"artifact_id"]);
    [witnesses addObject:@{@"byte_count": @(body.length), @"sha256": item[@"sha256"]}];
    [witnesses addObject:@{@"byte_count": @(identity.length), @"sha256": item[@"artifact_id"]}];
  }
  return [witnesses copy];
}

- (NSArray<NSDictionary<NSString *, id> *> *)appleV8MixedExpectedWitnesses:(NSData *)expected
{
  NSDictionary *plan = [NSJSONSerialization JSONObjectWithData:expected options:0 error:nil];
  NSArray *items = plan[@"items"];
  XCTAssertEqualObjects([items valueForKey:@"relative_path"], (@[@"Health/2026-03-15.json", @"Health/2026-03-15.md"]));
  XCTAssertEqualObjects([items valueForKey:@"media_type"], (@[@"application/json", @"text/markdown; charset=utf-8"]));
  XCTAssertEqualObjects([items valueForKey:@"write_mode"], (@[@"overwrite", @"overwrite"]));
  return [self expectedPlanWitnesses:plan];
}

- (void)testAppleV8StepsJsonMarkdownPlanMatchesExactNativeAndRustPlan
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *fixtureName = @"apple-v8-steps-json-markdown-plan-oracle-v1";
  NSString *assetName = @"healthmd-apple-v8-steps-json-markdown-plan.ios";
  NSURL *fixtureURL = [tests URLForResource:fixtureName withExtension:@"json"];
  NSURL *assetURL = [tests URLForResource:assetName withExtension:@"js"];
  XCTAssertNotNil(fixtureURL);
  XCTAssertNotNil(assetURL);
  XCTAssertNil([NSBundle.mainBundle URLForResource:fixtureName withExtension:@"json"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:assetName withExtension:@"js"]);
  if (!fixtureURL || !assetURL) return;

  NSData *asset = [NSData dataWithContentsOfURL:assetURL options:NSDataReadingMappedIfSafe error:nil];
  NSString *assetSHA = @"6ec32defe2f8e83b280ff0f2cdc778a839c71bcb80a376452c502fffce1aa6b6";
  XCTAssertEqual(asset.length, 1500497U);
  if (asset.length != 1500497U) return;
  NSString *actualAssetSHA = [self sha256:asset];
  XCTAssertEqualObjects(actualAssetSHA, assetSHA);
  if (![actualAssetSHA isEqualToString:assetSHA]) return;

  NSData *fixture = [NSData dataWithContentsOfURL:fixtureURL];
  NSString *fixtureSHA = @"46e8fa8d24bfadc032c1dd2a7f9f84cd19baff36db0e9c3dfa6857b8db5a68e0";
  XCTAssertNotNil(fixture);
  if (!fixture) return;
  NSString *actualFixtureSHA = [self sha256:fixture];
  XCTAssertEqualObjects(actualFixtureSHA, fixtureSHA);
  if (![actualFixtureSHA isEqualToString:fixtureSHA]) return;
  NSDictionary *oracle = [NSJSONSerialization JSONObjectWithData:fixture options:0 error:nil];
  NSDictionary *actual = oracle[@"actual"];
  NSArray<NSDictionary *> *controls = oracle[@"synthetic_controls"];
  XCTAssertEqual(controls.count, 3U);
  NSDictionary *arguments = @{
    @"config": actual[@"semantic_configuration_utf8"], @"batch": actual[@"semantic_batch_utf8"],
    @"requestId": actual[@"request_id"], @"folder": actual[@"folder"], @"document": actual[@"native_document"],
  };
  NSString *request = [self appleV8MixedRequest:arguments];
  NSUInteger requestBytes = [request lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  XCTAssertGreaterThan(requestBytes, 1024U);
  XCTAssertLessThanOrEqual(requestBytes, 4096U);

  NSData *expected = [actual[@"expected_plan_utf8"] dataUsingEncoding:NSUTF8StringEncoding];
  NSString *planSHA = @"33243de990d2eb236b66761ed735326b43f3e0e23725b8f90fce76901104248b";
  XCTAssertEqual(expected.length, 1897U);
  XCTAssertEqualObjects([self sha256:expected], planSHA);
  XCTAssertEqualObjects(actual[@"expected_plan_sha256"], planSHA);
  NSArray *actualWitnesses = [self appleV8MixedExpectedWitnesses:expected];
  XCTAssertEqualObjects(actualWitnesses, (@[
    @{@"byte_count": @358, @"sha256": @"6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d"},
    @{@"byte_count": @231, @"sha256": @"af733c012abb444ee383de9fa2ca85f6bd9666203978506c069f1dcb65d200cf"},
    @{@"byte_count": @480, @"sha256": @"d1ebd094cb73c82028eae96d452a5ec8718dac8c4d5ba09f4506756d1b9e0157"},
    @{@"byte_count": @241, @"sha256": @"8de074050dd44954649e63462abacec2df8a2c86621994a2b36575d13fc1f038"},
  ]));

  // The mixed conformance factory observes only a terminal operation on its serial state queue.
  // The facade completion follows on the same queue, so it can consume the witnesses once.
  __block NSArray *observedWitnesses = nil;
  HMDMixedPlanHashWitnessObserver observer = ^(NSArray *witnesses) {
    XCTAssertFalse(NSThread.isMainThread);
    XCTAssertNil(observedWitnesses);
    observedWitnesses = witnesses;
  };
  void (^assertPlan)(NSString *, NSError *, NSData *, NSString *, NSArray *) =
      ^(NSString *response, NSError *error, NSData *want, NSString *sha, NSArray *witnesses) {
    XCTAssertNil(error);
    NSData *body = [response dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
    XCTAssertTrue([body isEqualToData:want]);
    XCTAssertEqualObjects([self sha256:body], sha);
    XCTAssertEqualObjects(observedWitnesses, witnesses);
    observedWitnesses = nil;
  };
  void (^checkActual)(NSString *, NSError *) = ^(NSString *response, NSError *error) {
    assertPlan(response, error, expected, planSHA, actualWitnesses);
  };

  HMDTypeScriptRegistryHost *first =
      [HMDTypeScriptRegistryHost newAppleV8StepsJsonMarkdownPlanConformanceHostWithHashWitnessObserver:observer];
  XCTAssertNotNil(first);
  if (!first) return;
  [self invoke:request host:first assert:checkActual];

  for (NSDictionary *control in controls) {
    NSMutableDictionary *input = [arguments mutableCopy];
    input[@"document"] = control[@"native_document"];
    NSData *controlPlan = [control[@"expected_plan_utf8"] dataUsingEncoding:NSUTF8StringEncoding];
    NSString *controlSHA = control[@"expected_plan_sha256"];
    XCTAssertEqualObjects([self sha256:controlPlan], controlSHA);
    NSArray *controlWitnesses = [self appleV8MixedExpectedWitnesses:controlPlan];
    [self invoke:[self appleV8MixedRequest:input] host:first assert:^(NSString *response, NSError *error) {
      assertPlan(response, error, controlPlan, controlSHA, controlWitnesses);
    }];
  }

  NSString *oversizeUTF8 = [[@"" stringByPaddingToLength:2048 withString:@"é" startingAtIndex:0] stringByAppendingString:@"x"];
  XCTAssertEqual([oversizeUTF8 lengthOfBytesUsingEncoding:NSUTF8StringEncoding], 4097U);
  [self invoke:oversizeUTF8 host:first assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
    XCTAssertNil(observedWitnesses);
  }];

  NSMutableDictionary *wrongFolder = [arguments mutableCopy];
  wrongFolder[@"folder"] = @"../Health";
  NSMutableDictionary *wrongDocument = [arguments mutableCopy];
  wrongDocument[@"document"] = @{@"lines": @[], @"trailing_newline": @NO, @"extra": @0};
  NSMutableDictionary *oversizeResult = [arguments mutableCopy];
  NSString *longLine = [@"" stringByPaddingToLength:2200 withString:@"a" startingAtIndex:0];
  oversizeResult[@"document"] = @{@"lines": @[longLine], @"trailing_newline": @NO};

  for (NSString *invalid in @[@"{", [self appleV8MixedRequest:wrongFolder], [self appleV8MixedRequest:wrongDocument]]) {
    [self invoke:invalid host:first assert:^(NSString *response, NSError *error) {
      [self assertError:error response:response code:@"invalid_request"];
      XCTAssertEqualObjects(observedWitnesses, @[]);
      observedWitnesses = nil;
    }];
  }
  NSString *largeRequest = [self appleV8MixedRequest:oversizeResult];
  XCTAssertLessThanOrEqual([largeRequest lengthOfBytesUsingEncoding:NSUTF8StringEncoding], 4096U);
  [self invoke:largeRequest host:first assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
    XCTAssertEqual(observedWitnesses.count, 4U);
    observedWitnesses = nil;
  }];
  [self invoke:request host:first assert:checkActual];
  [first close];
  [self invoke:request host:first assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
    XCTAssertNil(observedWitnesses);
  }];

  HMDTypeScriptRegistryHost *second =
      [HMDTypeScriptRegistryHost newAppleV8StepsJsonMarkdownPlanConformanceHostWithHashWitnessObserver:observer];
  XCTAssertNotNil(second);
  if (!second) return;
  [self invoke:request host:second assert:checkActual];
  [second close];
}

- (void)testAppleV11SleepRangeMatchesExactRustPlansThroughPackagedHermes
{
  NSBundle *tests = [NSBundle bundleForClass:self.class];
  NSString *fixtureName = @"apple-v11-sleep-range-oracle-v1";
  NSString *assetName = @"healthmd-apple-v11-sleep-range.ios";
  NSURL *fixtureURL = [tests URLForResource:fixtureName withExtension:@"json"];
  NSURL *assetURL = [tests URLForResource:assetName withExtension:@"js"];
  XCTAssertNotNil(fixtureURL);
  XCTAssertNotNil(assetURL);
  XCTAssertNil([NSBundle.mainBundle URLForResource:fixtureName withExtension:@"json"]);
  XCTAssertNil([NSBundle.mainBundle URLForResource:assetName withExtension:@"js"]);
  if (!fixtureURL || !assetURL) return;
  NSData *fixture = [NSData dataWithContentsOfURL:fixtureURL];
  NSData *asset = [NSData dataWithContentsOfURL:assetURL options:NSDataReadingMappedIfSafe error:nil];
  XCTAssertNotNil(fixture);
  XCTAssertNotNil(asset);
  if (!fixture || !asset) return;
  NSString *fixtureDigest = [self sha256:fixture];
  NSString *assetDigest = [self sha256:asset];
  NSString *expectedFixtureDigest = @"702a0bb99bf84f5ea7f32ae37a1134c70753ab8e9e23a6e83b467635827ba9ed";
  NSString *expectedAssetDigest = @"5cccac1fdd0d719b1e4e1982e066f267c1cf81dacc3489d5c63a5b5912cabef9";
  XCTAssertEqualObjects(fixtureDigest, expectedFixtureDigest);
  XCTAssertEqualObjects(assetDigest, expectedAssetDigest);
  if (![fixtureDigest isEqualToString:expectedFixtureDigest] || ![assetDigest isEqualToString:expectedAssetDigest]) return;
  NSDictionary *oracle = [NSJSONSerialization JSONObjectWithData:fixture options:0 error:nil];
  NSArray<NSDictionary *> *cases = oracle[@"cases"];
  XCTAssertEqualObjects([cases valueForKey:@"oracle_case"], (@[@"v11-window-14", @"v11-window-40", @"v11-window-9"]));
  if (cases.count != 3) return;

  __block NSArray *witnesses = nil;
  HMDTypeScriptRegistryHost *host =
      [HMDTypeScriptRegistryHost newAppleV11SleepRangeConformanceHostWithHashWitnessObserver:^(NSArray *offers) {
        XCTAssertFalse(NSThread.isMainThread);
        XCTAssertNil(witnesses);
        witnesses = offers;
      }];
  XCTAssertNotNil(host);
  if (!host) return;
  for (NSDictionary *row in cases) {
    NSDictionary *plan = row[@"plan"];
    NSArray *expected = [self expectedPlanWitnesses:plan];
    [self invoke:row[@"request_utf8"] host:host assert:^(NSString *response, NSError *error) {
      XCTAssertNil(error);
      NSData *bytes = [response dataUsingEncoding:NSUTF8StringEncoding];
      XCTAssertNotNil(bytes);
      if (bytes) XCTAssertEqualObjects([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil], plan);
      XCTAssertEqualObjects(witnesses, expected);
      witnesses = nil;
    }];
  }
  [self invoke:@"{}" host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"invalid_request"];
    XCTAssertEqualObjects(witnesses, @[]);
    witnesses = nil;
  }];
  [self invoke:cases.firstObject[@"request_utf8"] host:host assert:^(NSString *response, NSError *error) {
    XCTAssertNil(error);
    XCTAssertNotNil(response);
    XCTAssertEqual(witnesses.count, 2U);
    witnesses = nil;
  }];
  [host close];
  [self invoke:cases.firstObject[@"request_utf8"] host:host assert:^(NSString *response, NSError *error) {
    [self assertError:error response:response code:@"host_disposed"];
    XCTAssertNil(witnesses);
  }];
}

@end
