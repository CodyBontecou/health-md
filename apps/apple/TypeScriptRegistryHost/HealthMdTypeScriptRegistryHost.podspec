Pod::Spec.new do |s|
  s.name = 'HealthMdTypeScriptRegistryHost'
  s.version = '0.0.1'
  s.summary = 'Read-only packaged Health.md TypeScript registry host'
  s.homepage = 'https://health.md'
  s.author = 'Health.md contributors'
  s.license = { :type => 'AGPL-3.0-only' }
  s.source = { :git => 'https://github.com/CodyBontecou/health-md.git' }
  s.ios.deployment_target = '17.0'
  s.source_files = 'Sources/*.{h,mm}'
  s.public_header_files = 'Sources/HMDTypeScriptRegistryHost.h'
  s.requires_arc = true
  s.libraries = 'c++'
  s.resources = 'Resources/healthmd-registry.ios.js'
  s.module_name = 'HealthMdTypeScriptRegistryHost'
  s.dependency 'React-RCTAppDelegate', '0.86.3'
  s.dependency 'React-RuntimeApple', '0.86.3'
  s.dependency 'ReactAppDependencyProvider', '0.86.3'
  install_modules_dependencies(s)

# Synthetic test application only; it never enters the production HealthMd lifecycle.
s.app_spec 'ConformanceHost' do |app|
  app.source_files = 'HostConformance/App/main.m'
  # The custom host's parent-pod dependency supplies the signed main-bundle JS
  # through CocoaPods' resource phase; listing it here would copy it twice.
  app.info_plist = {
    'NSAppTransportSecurity' => { 'NSAllowsArbitraryLoads' => false },
    'UIApplicationSceneManifest' => {
      'UIApplicationSupportsMultipleScenes' => false,
      'UISceneConfigurations' => {
        'UIWindowSceneSessionRoleApplication' => [{
          'UISceneConfigurationName' => 'RegistryConformance',
          'UISceneDelegateClassName' => 'HMDRegistryConformanceSceneDelegate'
        }]
      }
    }
  }
  app.scheme = { :build_configurations => { 'Run' => 'Debug-iOS', 'Test' => 'Debug-iOS' } }
end

s.test_spec 'HostConformance' do |test|
  test.source_files = 'HostConformance/Tests/*.{m,mm}'
  test.script_phase = {
    :name => 'Bundle the mounted automation sentence fixture',
    :execution_position => :after_compile,
    :script => '/bin/sh "${PODS_TARGET_SRCROOT}/HostConformance/package-mounted-sentence.sh"',
    :input_files => [
      '$(PODS_TARGET_SRCROOT)/HostConformance/package-mounted-sentence.sh',
      '$(PODS_TARGET_SRCROOT)/../typescript-runtime/package.json',
      '$(PODS_TARGET_SRCROOT)/../typescript-runtime/package-lock.json',
      '$(PODS_TARGET_SRCROOT)/../typescript-runtime/metro.config.cjs',
      '$(PODS_TARGET_SRCROOT)/../typescript-runtime/babel.config.cjs',
      '$(PODS_TARGET_SRCROOT)/../typescript-runtime/fixtures/automation-sentence.tsx',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/mobile/AutomationSentence.tsx',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/src/operations/internal/automation-sentence.ts',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/src/operations/internal/automation-output-choices.ts',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/src/operations/internal/automation-range-presentation.ts',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/src/operations/internal/automation-timing-presentation.ts',
      '$(PODS_TARGET_SRCROOT)/../../../packages/healthmd-typescript/tests/fixtures/automation-sentence-native-v1.json'
    ],
    :output_files => ['$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/healthmd-automation-sentence-ui.ios.js']
  }
  test.resources = [
    'HostConformance/Fixtures/registry-oracle-v1.json',
    'HostConformance/Fixtures/apple-v8-daily-json-shadow-oracle-v1.json',
    'HostConformance/Fixtures/healthmd-apple-v8-daily-json.ios.js',
    'HostConformance/Fixtures/apple-v8-steps-json-plan-oracle-v1.json',
    'HostConformance/Fixtures/healthmd-apple-v8-steps-json-plan.ios.js',
    'HostConformance/Fixtures/apple-v8-steps-json-markdown-plan-oracle-v1.json',
    'HostConformance/Fixtures/healthmd-apple-v8-steps-json-markdown-plan.ios.js',
    'HostConformance/Fixtures/apple-v11-sleep-range-oracle-v1.json',
    'HostConformance/Fixtures/healthmd-apple-v11-sleep-range.ios.js',
    'HostConformance/Fixtures/apple-shared-setup-v2.json',
    'HostConformance/Fixtures/android-shared-setup-v2.json',
    'HostConformance/Fixtures/healthmd-shared-setup-preview.ios.js',
    'HostConformance/Fixtures/apple-profile-overlap-native-projection-v1.json',
    'HostConformance/Fixtures/healthmd-profile-overlap.ios.js',
    'HostConformance/Fixtures/automation-composer-draft-native-transitions-v1.json',
    'HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js',
    'HostConformance/Fixtures/automation-sentence-native-v1.json',
    'HostConformance/Fixtures/automation-output-choices-native-v1.json',
    'HostConformance/Fixtures/automation-range-native-v1.json',
    'HostConformance/Fixtures/automation-timing-native-v1.json',
    'HostConformance/Fixtures/healthmd-automation-sentence.ios.js'
  ]
  # CocoaPods omits app-hosted tests' transitive dynamic framework flags. The
  # facade's JSI types and factory classes live in the same pinned React binary.
  test.frameworks = 'XCTest', 'React', 'ReactNativeDependencies', 'hermesvm'
  test.requires_app_host = true
  test.app_host_name = 'HealthMdTypeScriptRegistryHost/ConformanceHost'
  test.dependency 'HealthMdTypeScriptRegistryHost/ConformanceHost'
  test.scheme = { :parallelizable => false, :build_configurations => { 'Test' => 'Debug-iOS' } }
end
end
