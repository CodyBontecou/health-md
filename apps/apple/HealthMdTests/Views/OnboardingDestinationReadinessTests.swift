#if os(iOS)
import XCTest
@testable import HealthMd

@MainActor
final class OnboardingDestinationReadinessTests: XCTestCase {
    private func ready(
        _ target: ExportTargetSelection,
        folder: Bool = false,
        api: Bool = false,
        driveAvailable: Bool = true,
        drive: Bool = false
    ) -> Bool {
        OnboardingDestinationReadiness.isReady(
            target: target, folderReady: folder, apiReady: api,
            driveAvailable: driveAvailable, driveReady: drive
        )
    }

    func testLocalFolderNeedsAChosenFolderThatDoesNotNeedReselecting() {
        XCTAssertTrue(OnboardingDestinationReadiness.folderReady(hasFolder: true, requiresReselection: false))
        XCTAssertFalse(OnboardingDestinationReadiness.folderReady(hasFolder: false, requiresReselection: false))
        XCTAssertFalse(OnboardingDestinationReadiness.folderReady(hasFolder: true, requiresReselection: true))
        XCTAssertTrue(ready(.localIPhoneFolder, folder: true))
        XCTAssertFalse(ready(.localIPhoneFolder, folder: false))
    }

    func testAPIIsReadyOnlyWithABoundValidEndpoint() {
        XCTAssertTrue(ready(.apiEndpoint, api: true))
        XCTAssertFalse(ready(.apiEndpoint, folder: true, api: false))
    }

    func testDriveNeedsItsConnectedFolderOrFallsBackToTheLocalFolderRule() {
        XCTAssertTrue(ready(.googleDrive, drive: true))
        XCTAssertFalse(ready(.googleDrive, folder: true, drive: false))
        XCTAssertTrue(ready(.googleDrive, folder: true, driveAvailable: false))
        XCTAssertFalse(ready(.googleDrive, folder: false, driveAvailable: false, drive: true))
    }

    func testReadinessFollowsTheSavedTargetNotTheHighlightedOption() {
        // Choosing API or Drive and then skipping leaves the earlier target (the local folder).
        XCTAssertFalse(ready(.localIPhoneFolder, folder: false, api: true, drive: true))
        XCTAssertTrue(ready(.localIPhoneFolder, folder: true, api: false, drive: false))
    }

    func testSavedTargetMapsToTheSetupOption() {
        XCTAssertEqual(OnboardingDestinationReadiness.destination(for: .localIPhoneFolder, driveAvailable: true), .folder)
        XCTAssertEqual(OnboardingDestinationReadiness.destination(for: .apiEndpoint, driveAvailable: true), .api)
        XCTAssertEqual(OnboardingDestinationReadiness.destination(for: .googleDrive, driveAvailable: true), .drive)
        XCTAssertEqual(OnboardingDestinationReadiness.destination(for: .googleDrive, driveAvailable: false), .folder)
    }

    func testFinishingWithoutAFolderLeavesTheScheduleOff() {
        let suite = "OnboardingDestinationReadinessTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ScheduledExportEntryStore(userDefaults: defaults)
        let profileID = UUID()
        var switched = false

        let skipped = OnboardingScheduleActivation.enableIfPossible(
            enableDailySchedule: true, isUnlocked: true, destinationReady: false,
            profileID: profileID, entryStore: store, didSwitch: { _ in switched = true }
        )
        XCTAssertFalse(skipped)
        XCTAssertFalse(switched)
        XCTAssertNil(store.entry(profileID: profileID))

        let locked = OnboardingScheduleActivation.enableIfPossible(
            enableDailySchedule: true, isUnlocked: false, destinationReady: true,
            profileID: profileID, entryStore: store, didSwitch: { _ in switched = true }
        )
        XCTAssertFalse(locked)
        XCTAssertNil(store.entry(profileID: profileID))
    }

    func testFinishingWithAReadyDestinationSchedulesTheDailyNote() {
        let suite = "OnboardingDestinationReadinessTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ScheduledExportEntryStore(userDefaults: defaults)
        let profileID = UUID()
        var switched = false

        let scheduled = OnboardingScheduleActivation.enableIfPossible(
            enableDailySchedule: true, isUnlocked: true, destinationReady: true,
            profileID: profileID, entryStore: store, didSwitch: { _ in switched = true }
        )
        XCTAssertTrue(scheduled)
        XCTAssertTrue(switched)
        let entry = store.entry(profileID: profileID)
        XCTAssertEqual(entry?.isEnabled, true)
        XCTAssertEqual(entry?.preferredHour, 8)
        XCTAssertEqual(entry?.lookbackDays, 1)

        // Declining the schedule never enables it.
        let other = UUID()
        XCTAssertFalse(OnboardingScheduleActivation.enableIfPossible(
            enableDailySchedule: false, isUnlocked: true, destinationReady: true,
            profileID: other, entryStore: store, didSwitch: { _ in }
        ))
        XCTAssertNil(store.entry(profileID: other))
    }
}
#endif
