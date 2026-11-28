#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSErrorDomain const HMDRegistryHostErrorDomain;
typedef void (^HMDRegistryHostCompletion)(NSString *_Nullable exactResponse, NSError *_Nullable error);
typedef NSData *_Nullable (^HMDAppleFileAppendRead)(BOOL destination, uint64_t offset, NSUInteger length);

/// Read-only packaged React Native host. No generic native I/O or SDK bridge is exposed.
/// One operation may be active. Invoke from a worker; completions run on a private serial queue.
/// Cancellation/disposal finish the pending callback promptly and suppress late runtime callbacks.
/// They do not preempt synchronous JavaScript or acknowledge a durable/mobile job cancellation.
@interface HMDTypeScriptRegistryHost : NSObject

/// The sole code resource is healthmd-registry.ios.js in the signed application's main bundle.
- (instancetype)init;

/// UTF-8 request <=1024 bytes; exact response <=2 MiB. Never call synchronously from the main thread.
- (void)executeRequest:(NSString *)request completion:(HMDRegistryHostCompletion)completion;
- (void)cancelCurrentOperation;
- (void)close;

/// Explicit synthetic simulator comparison using the fixed, opt-in application resource.
+ (void)compareSyntheticComposerDraftRequest:(NSString *)request
                                   expected:(NSString *)expected
                                 completion:(void (^)(NSString *status))completion
    NS_SWIFT_NAME(compareSyntheticComposerDraft(_:expected:completion:));

+ (void)compareSyntheticProfileOverlapRequest:(NSString *)request
                                       expected:(NSString *)expected
                                     completion:(void (^)(NSString *status))completion
    NS_SWIFT_NAME(compareSyntheticProfileOverlap(_:expected:completion:));

+ (void)compareSyntheticArchiveEndpointAttentionRequest:(NSString *)request
                                               expected:(NSString *)expected
                                             completion:(void (^)(NSString *status))completion
    NS_SWIFT_NAME(compareSyntheticArchiveEndpointAttention(_:expected:completion:));

/// Opens the fixed sleep-range callable only in a synthetic, opted-in simulator XCTest launch.
+ (nullable instancetype)syntheticAppleV11RangePreviewHost NS_SWIFT_NAME(syntheticAppleV11RangePreviewHost());
+ (nullable instancetype)syntheticAppleV11SleepSemanticsHost NS_SWIFT_NAME(syntheticAppleV11SleepSemanticsHost());

/// Uses the separately opted-in daily simulator XCTest bundle.
+ (nullable instancetype)syntheticAppleV11DailyPreviewHost NS_SWIFT_NAME(syntheticAppleV11DailyPreviewHost());
+ (nullable instancetype)syntheticAppleV11DailySemanticsHost NS_SWIFT_NAME(syntheticAppleV11DailySemanticsHost());
/// Uses the separately opted-in mixed daily-and-range simulator XCTest bundle.
+ (nullable instancetype)syntheticAppleV11MixedPreviewHost NS_SWIFT_NAME(syntheticAppleV11MixedPreviewHost());
+ (nullable instancetype)syntheticAppleV11MixedSemanticsHost NS_SWIFT_NAME(syntheticAppleV11MixedSemanticsHost());

/// Uses the separately opted-in simulator XCTest bundle for destination text comparisons.
+ (nullable instancetype)syntheticAppleDestinationTextHost NS_SWIFT_NAME(syntheticAppleDestinationTextHost());

/// Opens the fixed file-backed Append callable in its isolated simulator XCTest bundle.
+ (nullable instancetype)syntheticAppleFileBackedAppendHost NS_SWIFT_NAME(syntheticAppleFileBackedAppendHost());
/// The pending operation owns this bounded read callback. It exposes no path, URL or writer.
- (void)executeFileAppendRequest:(NSString *)request
                            read:(HMDAppleFileAppendRead)read
                      completion:(HMDRegistryHostCompletion)completion
    NS_SWIFT_NAME(executeFileAppend(_:read:completion:));

/// Uses the separately opted-in simulator XCTest bundle for Drive final-byte comparisons.
+ (nullable instancetype)syntheticAppleDriveFinalBytesHost NS_SWIFT_NAME(syntheticAppleDriveFinalBytesHost());

/// Uses the separately opted-in simulator XCTest bundle for scoped note preparation.
+ (nullable instancetype)syntheticAppleScopedNotePatchHost NS_SWIFT_NAME(syntheticAppleScopedNotePatchHost());

/// Uses the opted-in simulator Drive XCTest bundle for scoped note merges.
+ (nullable instancetype)syntheticAppleScopedNoteMergeHost NS_SWIFT_NAME(syntheticAppleScopedNoteMergeHost());

@end

/// Mounts the isolated simulator bundle. Frames and choices are local to this view.
@interface HMDAutomationSentenceSurface : UIView
+ (BOOL)available;
- (nullable instancetype)initWithFrameJSON:(NSString *)frameJSON
                                 rendered:(void (^)(BOOL accepted))rendered
                                   choice:(void (^)(NSString *token))choice NS_SWIFT_NAME(init(frameJSON:rendered:choice:));
- (void)updateFrameJSON:(NSString *)frameJSON NS_SWIFT_NAME(update(frameJSON:));
- (void)close;
@end

NS_ASSUME_NONNULL_END
