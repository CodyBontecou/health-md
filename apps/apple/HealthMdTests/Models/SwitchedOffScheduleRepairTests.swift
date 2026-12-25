import XCTest
@testable import HealthMd

/// 4.1.2 switched off schedules whose profiles it could not read. Only those come back.
@MainActor
final class SwitchedOffScheduleRepairTests: XCTestCase {
    // STATIC RETENTION JUSTIFICATION: see ScheduledExportEntryStoreTests.
    private static var retained: [AnyObject] = []
    private var defaults: UserDefaults!
    private var suiteName: String!
    private var calendar: Calendar!

    override func setUp() {
        super.setUp()
        suiteName = "SwitchedOffScheduleRepairTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
        calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        calendar = nil
        super.tearDown()
    }

    private func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    /// Daily 08:00 schedule, last run on Dec 22, switched off at `switchedOffAt`.
    private func makeCase(
        switchedOffAt: Date,
        lastExport: Date?,
        enabledEvent: Date? = nil,
        hasProfile: Bool = true
    ) -> (id: UUID, entries: ScheduledExportEntryStore, profiles: ExportProfileStore, ledger: CoverageLedgerStore) {
        let profiles = ExportProfileStore(userDefaults: defaults)
        let settings = AdvancedExportSettings(userDefaults: defaults)
        let id = hasProfile
            ? profiles.add(name: "Daily", settings: ExportSettingsSnapshot.from(settings), target: .localIPhoneFolder).id
            : UUID()
        let entries = ScheduledExportEntryStore(userDefaults: defaults)
        XCTAssertTrue(entries.upsert(ScheduledExportEntry(
            profileID: id, isEnabled: false, preferredHour: 8, lastExportDate: lastExport)))
        var clock = enabledEvent ?? switchedOffAt
        let ledger = CoverageLedgerStore(fileURL: nil, now: { clock })
        if enabledEvent != nil { ledger.recordScheduleTransition(profileID: id, isEnabled: true) }
        clock = switchedOffAt
        ledger.recordScheduleTransition(profileID: id, isEnabled: false)
        Self.retained += [profiles, settings, entries, ledger]
        return (id, entries, profiles, ledger)
    }

    private func repair(
        _ c: (id: UUID, entries: ScheduledExportEntryStore, profiles: ExportProfileStore, ledger: CoverageLedgerStore),
        now: Date
    ) -> [UUID] {
        SwitchedOffScheduleRepair.run(entryStore: c.entries, profileStore: c.profiles, ledgerStore: c.ledger,
                                      userDefaults: defaults, now: now, calendar: calendar)
    }

    func testFirstAffectedDateIsTheCommitThatHidProfiles() {
        XCTAssertEqual(SwitchedOffScheduleRepair.firstAffectedDate, at(22, 17, 20).addingTimeInterval(34))
    }

    func testScheduleSwitchedOffWithARunDueComesBack() {
        let c = makeCase(switchedOffAt: at(24, 8, 5), lastExport: at(23, 8), enabledEvent: at(1, 10))
        let generation = c.entries.entry(profileID: c.id)?.recoveryGeneration

        XCTAssertEqual(repair(c, now: at(26, 12)), [c.id])

        let entry = c.entries.entry(profileID: c.id)
        XCTAssertEqual(entry?.isEnabled, true)
        XCTAssertEqual(entry?.enabledAt, at(1, 10))
        XCTAssertEqual(entry?.recoveryGeneration, generation)
        XCTAssertEqual(entry?.lastExportDate, at(23, 8))
        XCTAssertEqual(c.ledger.ledger.scheduleEvents[c.id]?.map(\.isEnabled), [true])
        XCTAssertFalse(c.entries.dueOccurrences(now: at(26, 12), calendar: calendar).isEmpty)
        XCTAssertEqual(repair(c, now: at(27, 12)), [], "nothing left to repair")
    }

    func testScheduleEnabledBeforeTheLedgerExistedComesBack() {
        let c = makeCase(switchedOffAt: at(24, 8, 5), lastExport: at(23, 8))
        XCTAssertEqual(repair(c, now: at(26, 12)), [c.id])
        XCTAssertNil(c.ledger.ledger.scheduleEvents[c.id])
    }

    func testPauseWithNothingDueStaysPaused() {
        let c = makeCase(switchedOffAt: at(24, 15), lastExport: at(24, 8))
        XCTAssertEqual(repair(c, now: at(26, 12)), [])
        XCTAssertEqual(c.entries.entry(profileID: c.id)?.isEnabled, false)
    }

    func testPauseBeforeTheBugStaysPaused() {
        let c = makeCase(switchedOffAt: at(20, 9), lastExport: at(18, 8))
        XCTAssertEqual(repair(c, now: at(26, 12)), [])
    }

    func testPauseAfterThisBuildFirstRanStaysPaused() {
        let c = makeCase(switchedOffAt: at(28, 9), lastExport: at(25, 8))
        defaults.set(at(26, 12), forKey: SwitchedOffScheduleRepair.firstRunKey)
        XCTAssertEqual(repair(c, now: at(29, 12)), [])
    }

    func testEntryWithoutAReadableProfileIsLeftAlone() {
        let c = makeCase(switchedOffAt: at(24, 8, 5), lastExport: at(23, 8), hasProfile: false)
        XCTAssertEqual(repair(c, now: at(26, 12)), [])
        XCTAssertEqual(c.entries.entry(profileID: c.id)?.isEnabled, false)
    }
}
