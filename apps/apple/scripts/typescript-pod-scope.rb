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
