# RN 0.86.3's default helpers scan every Info.plist beneath the project (including
# archived apps) and attach privacy metadata to all application targets. This
# monorepo embeds RN only in the phone application. Scope these build-time hooks;
# never rewrite watches, widgets, macOS, archived products or developer artifacts.
module HealthMdPhonePrivacyScope
  def get_privacyinfo_file_path(_project, _targets)
    # Xcode's synchronized group already owns this resource; RN's older helper
    # only sees explicit PBX resource references and would create a duplicate.
    File.expand_path('../HealthMd/PrivacyInfo.xcprivacy', __dir__)
  end

  def ensure_reference(path, project, target)
    owned = File.expand_path('../HealthMd', __dir__)
    synchronized = target.file_system_synchronized_groups.any? do |group|
      project.main_group.children.include?(group) && group.source_tree == '<group>' &&
        File.expand_path(group.path, project.project_dir.to_s) == owned
    end
    return if synchronized && File.dirname(path) == owned
    super(path, project, target)
  end

  def get_application_targets(project)
    targets = super(project).select { |target| target.name == 'HealthMd' }
    raise 'HealthMd RN application target missing' unless targets.length == 1
    targets
  end
end
PrivacyManifestUtils.singleton_class.prepend(HealthMdPhonePrivacyScope)

module HealthMdPhoneArchitectureScope
  def set_RCTNewArchEnabled_in_info_plist(_installer, enabled)
    # This explicit source-owned key replaces RN's recursive find-and-rewrite.
    path = File.expand_path('../HealthMd/Info.plist', __dir__)
    value = Xcodeproj::Plist.read_from_path(path)['RCTNewArchEnabled']
    raise 'HealthMd RN architecture configuration mismatch' unless enabled == true && value == true
  end
end
NewArchitectureHelper.singleton_class.prepend(HealthMdPhoneArchitectureScope)

# CocoaPods 1.17 includes a hosted test's own static pod even when the custom app
# host already exports it. Preserve every other linker flag and the dependency graph.
def healthmd_remove_duplicate_synthetic_host_linkage(installer)
  name = 'HealthMdTypeScriptRegistryHost-Unit-HostConformance'
  host_name = 'HealthMdTypeScriptRegistryHost-ConformanceHost'
  matches = installer.pods_project.targets.select { |target| target.name == name }
  raise 'Synthetic registry test target changed' unless matches.length == 1
  target = matches.first
  raise 'Synthetic registry test type changed' unless target.product_type == 'com.apple.product-type.bundle.unit-test'
  expected_configurations = ['Debug', 'Debug-iOS', 'Release', 'Release-iOS']
  raise 'Synthetic registry test configurations changed' unless target.build_configurations.map(&:name).sort == expected_configurations.sort
  raise 'Synthetic registry app dependency missing' unless target.dependencies.any? { |dependency| dependency.target&.name == host_name }
  support = File.realpath(File.join(installer.sandbox.root, 'Target Support Files', 'HealthMdTypeScriptRegistryHost'))
  paths = target.build_configurations.map do |configuration|
    settings = configuration.build_settings
    expected_host = "$(BUILT_PRODUCTS_DIR)/#{host_name}.app/#{host_name}"
    raise 'Synthetic registry bundle loader changed' unless settings['BUNDLE_LOADER'] == '$(TEST_HOST)' && settings['TEST_HOST'] == expected_host
    reference = configuration.base_configuration_reference
    raise 'Synthetic registry test configuration missing' unless reference
    path = File.realpath(reference.real_path)
    valid_name = /\AHealthMdTypeScriptRegistryHost\.unit-hostconformance\.(debug|release)\.xcconfig\z/
    raise 'Synthetic registry test configuration scope changed' unless File.dirname(path) == support && File.basename(path).match?(valid_name)
    path
  end.uniq
  raise 'Synthetic registry test configuration files changed' unless paths.length == 2
  replacements = paths.map do |path|
    text = File.binread(path)
    rows = text.lines.select { |line| line.start_with?('OTHER_LDFLAGS = ') }
    raise 'Synthetic registry test linker setting changed' unless rows.length == 1
    before = rows.first
    # Exact pinned generator token, not a broad -l/ObjC/framework removal.
    token = /(?<!\S)-l"HealthMdTypeScriptRegistryHost"(?=\s|\z)/
    raise 'Synthetic registry facade token count changed' unless before.scan(token).length == 1
    required = ['$(inherited)', '-ObjC', '-framework "React"', '-framework "ReactNativeDependencies"', '-framework "XCTest"', '-framework "hermesvm"']
    raise 'Synthetic registry framework linkage changed' unless required.all? { |flag| before.include?(flag) }
    after = before.sub(token, '')
    raise 'Synthetic registry facade remains duplicated' if after.match?(token)
    [path, text.sub(before, after), before, after]
  end
  replacements.each { |path, text, _before, _after| File.binwrite(path, text) }
  replacements.map { |path, _text, before, after| { 'file' => File.basename(path), 'before' => before.strip, 'after' => after.strip } }
end
