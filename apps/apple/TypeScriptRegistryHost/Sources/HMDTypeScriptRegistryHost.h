#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSErrorDomain const HMDRegistryHostErrorDomain;
typedef void (^HMDRegistryHostCompletion)(NSString *_Nullable exactResponse, NSError *_Nullable error);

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

@end

NS_ASSUME_NONNULL_END
