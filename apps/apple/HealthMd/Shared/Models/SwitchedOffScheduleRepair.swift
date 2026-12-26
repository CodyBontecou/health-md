import Foundation

/// 4.1.2 could not read profiles saved by 4.1.1. When such a profile's schedule came due, the
/// scheduler took the profile for deleted and switched the schedule off. 4.1.4 reads those
/// profiles again but leaves their schedules off.
///
/// Nothing marks a switch-off as automatic, so this looks for its signature in the coverage
/// ledger: it happened after the first build with the bug and before this build first ran, and
/// a run was due and not yet done at that moment. A schedule paused with nothing due stays paused.
enum SwitchedOffScheduleRepair {
    /// 2026-12-22 17:20:34 UTC, the commit that first hid 4.1.1 profiles (#947).
    static let firstAffectedDate = Date(timeIntervalSince1970: 1_797_960_034)
    static let firstRunKey = "scheduledExportEntries.switchedOffRepair.firstRunAt"

    /// Returns the profiles whose schedules were turned back on. Safe to call on every launch:
    /// switch-offs after this build first ran are never touched.
    static func run(
        entryStore: ScheduledExportEntryStore,
        profileStore: ExportProfileStore,
        ledgerStore: CoverageLedgerStore,
        userDefaults: UserDefaults,
        now: Date,
        calendar: Calendar = .current
    ) -> [UUID] {
        let firstRun: Date
        if let stored = userDefaults.object(forKey: firstRunKey) as? Date {
            firstRun = stored
        } else {
            firstRun = now
            userDefaults.set(now, forKey: firstRunKey)
        }

        var restored: [UUID] = []
        for entry in entryStore.allEntries() where !entry.isEnabled {
            let events = ledgerStore.ledger.scheduleEvents[entry.profileID] ?? []
            guard let switchOff = events.last, !switchOff.isEnabled,
                  switchOff.date >= firstAffectedDate, switchOff.date < firstRun,
                  profileStore.profile(id: entry.profileID) != nil else { continue }

            var before = entry
            before.isEnabled = true
            before.enabledAt = events.dropLast().last { $0.isEnabled }?.date
            guard !ScheduledExportEntryStore.dueOccurrences(
                for: before, now: switchOff.date, calendar: calendar
            ).isEmpty else { continue }

            guard entryStore.resumeEnabledPeriod(
                profileID: entry.profileID, enabledAt: before.enabledAt
            ) else { continue }
            ledgerStore.removeLatestScheduleTransition(switchOff, profileID: entry.profileID)
            restored.append(entry.profileID)
        }
        return restored
    }
}
