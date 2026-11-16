#import <UIKit/UIKit.h>

// Synthetic XCTest process only. No HealthMd application code, entitlements, SDK capture,
// credentials, App Groups, document containers, startup hooks or external services are linked here.
@interface HMDRegistryConformanceAppDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation HMDRegistryConformanceAppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
  self.window.rootViewController = [UIViewController new];
  [self.window makeKeyAndVisible];
  return YES;
}
@end

int main(int argc, char *argv[])
{
  @autoreleasepool {
    return UIApplicationMain(argc, argv, nil, NSStringFromClass(HMDRegistryConformanceAppDelegate.class));
  }
}
