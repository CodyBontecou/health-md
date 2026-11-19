#import <XCTest/XCTest.h>
#import <CommonCrypto/CommonDigest.h>
#import <HealthMdTypeScriptRegistryHost/HMDTypeScriptRegistryHost.h>

// Declared only for this synthetic test target. A product bundle cannot construct it.
@interface HMDTypeScriptRegistryHost (AppleV8Conformance)
+ (instancetype _Nullable)newAppleV8ConformanceHost;
+ (instancetype _Nullable)newAppleV8StepsJsonPlanConformanceHost;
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

@end
