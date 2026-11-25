#include <DefaultTurboModuleManagerDelegate.h>
#include <FBReactNativeSpec.h>
#include <jni.h>

// The test APK has no application autolinking library. Install RN's own
// generated Java module provider before starting the mounted fixture.
extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM*, void*) {
  facebook::react::DefaultTurboModuleManagerDelegate::javaModuleProvider =
      facebook::react::FBReactNativeSpec_ModuleProvider;
  return JNI_VERSION_1_6;
}
