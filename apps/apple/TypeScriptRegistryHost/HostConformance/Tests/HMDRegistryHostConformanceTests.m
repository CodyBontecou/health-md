#import <XCTest/XCTest.h>
#import <CommonCrypto/CommonDigest.h>
#import <HealthMdTypeScriptRegistryHost/HMDTypeScriptRegistryHost.h>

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
  XCTestExpectation *finished = [self expectationWithDescription:@"registry operation completed"];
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
@end
