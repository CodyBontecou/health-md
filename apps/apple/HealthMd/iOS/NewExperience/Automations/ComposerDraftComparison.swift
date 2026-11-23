#if os(iOS)
import Foundation

/// The comparison carries only the currently staged Boolean choices and the saved value for one action.
struct ComposerDraftComparison {
    let request: String
    let expected: String

    static func project(
        before: ComposerDraft,
        after: ComposerDraft,
        metricID: String?,
        saved: ExportSettingsSnapshot
    ) -> Self? {
        guard before.fields.count <= 512, after.fields.count <= 512 else { return nil }
        var nativeKeys = Set(before.fields.keys)
        if let metricID { nativeKeys.insert(metricID) }
        guard nativeKeys.isSuperset(of: after.fields.keys) else { return nil }
        let keys = nativeKeys.sorted()
        func fields(_ draft: ComposerDraft) -> [[Any]] {
            keys.enumerated().compactMap { key, id in
                draft.fields[id].map { [key, $0] }
            }
        }

        let action = metricID.flatMap { keys.firstIndex(of: $0) }
        let savedChoice = metricID.map { saved.metricSelection.enabledMetricIDs.contains($0) }
            ?? saved.dailyNoteInjection.enabled
        let request: [Any] = [
            fields(before), before.note.map { $0 as Any } ?? NSNull(),
            action.map { $0 as Any } ?? NSNull(), savedChoice,
        ]
        let expected: [Any] = [fields(after), after.note.map { $0 as Any } ?? NSNull(), after.isEmpty]
        guard let requestBytes = try? JSONSerialization.data(withJSONObject: request),
              requestBytes.count <= 1024,
              let expectedBytes = try? JSONSerialization.data(withJSONObject: expected) else { return nil }
        return Self(
            request: String(decoding: requestBytes, as: UTF8.self),
            expected: String(decoding: expectedBytes, as: UTF8.self)
        )
    }
}
#endif
