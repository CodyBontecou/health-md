#import <UIKit/UIKit.h>

// Synthetic XCTest process only. No HealthMd application code, entitlements, SDK capture,
// credentials, App Groups, document containers, startup hooks or external services are linked here.
@interface HMDRegistryConformanceAppDelegate : UIResponder <UIApplicationDelegate>
@end

@interface HMDRegistryConformanceSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation HMDRegistryConformanceAppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  return YES;
}
@end

@implementation HMDRegistryConformanceSceneDelegate
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session
      options:(UISceneConnectionOptions *)connectionOptions
{
  if (![scene isKindOfClass:UIWindowScene.class]) return;
  self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
  self.window.rootViewController = [UIViewController new];
  [self.window makeKeyAndVisible];
}
@end

int main(int argc, char *argv[])
{
  @autoreleasepool {
    return UIApplicationMain(argc, argv, nil, NSStringFromClass(HMDRegistryConformanceAppDelegate.class));
  }
}
