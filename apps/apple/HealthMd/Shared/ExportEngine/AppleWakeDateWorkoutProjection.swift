import Foundation

/// Full selected workout records use the established native field mapper on the
/// composition worker. SDK-derived summaries retain their separate core authority.
nonisolated struct AppleWakeDateWorkoutProjection: Sendable {
    enum ProjectionError: Error { case invalidSelection, invalidAggregate }
    let source: HealthData
    let captureContext: AppleSleepCaptureContext
    let timeFormatIdentifier: String
    let hasSelectedOwner: Bool
    /// The Bases block shows while any Workouts field is on in Format → Custom (#353).
    let includesFrontmatterBlock: Bool
    /// Its records keep only the properties whose Workouts field is on (#465).
    let frontmatterGate: WorkoutRecordFrontmatterProjection.Gate
    /// Records need an accepted Workouts owner; without one they are left out of every format (#353).
    var hasRecords: Bool { hasSelectedOwner && !source.workouts.isEmpty }
    var writesFrontmatterBlock: Bool { hasRecords && includesFrontmatterBlock }

    init(data: HealthData, captureContext: AppleSleepCaptureContext, timeFormatIdentifier: String,
        selectedOutputKeys: Set<String>, frontmatterFieldKeys: [String]? = nil,
        isFrontmatterFieldEnabled: (String) -> Bool = { _ in true }) {
        source = HealthData(date: data.date, timeContext: data.timeContext, workouts: data.workouts)
        self.captureContext = captureContext
        self.timeFormatIdentifier = timeFormatIdentifier
        hasSelectedOwner = selectedOutputKeys.contains { $0 == "workouts" || $0.hasPrefix("workout_") }
        // nil keeps the block (callers without a Format → Custom configuration, such as the API).
        includesFrontmatterBlock = frontmatterFieldKeys.map {
            WakeDateNativeFrontmatterOwners.showsWorkouts(fieldKeys: $0, isFrontmatterFieldEnabled)
        } ?? true
        frontmatterGate = frontmatterFieldKeys.map {
            WorkoutRecordFrontmatterProjection.Gate(fieldKeys: $0, isEnabled: isFrontmatterFieldEnabled)
        } ?? .all
    }

    static func selectedOutputKeys(from semanticResult: Data) throws -> Set<String> {
        guard let root = try JSONSerialization.jsonObject(with: semanticResult) as? [String: Any],
              let keys = root["selected_output_keys"] as? [String], Set(keys).count == keys.count else {
            throw ProjectionError.invalidSelection
        }
        return Set(keys)
    }

    func records() throws -> FoundationJSONLazyArray {
        try Task.checkCancellation()
        guard hasSelectedOwner, let timeFormat = TimeFormatPreference(rawValue: timeFormatIdentifier) else {
            throw ProjectionError.invalidSelection
        }
        return try source.wakeDateWorkoutJSONArray(captureContext: captureContext, timeFormat: timeFormat)
    }

    func addJSON(to root: inout [String: Any]) throws {
        guard hasRecords else { return }
        guard root["workouts"] == nil else { throw ProjectionError.invalidAggregate }
        root["workouts"] = try records()
    }

    func writeMarkdown(headerPrefix: String, to sink: ExportByteSink) throws {
        guard hasRecords else { return }
        try sink.write(Data("\n\(headerPrefix) Workout Details\n\n| Native Record (JSON) |\n|---|\n".utf8))
        try records().forEach { value in
            try Task.checkCancellation()
            try sink.write(Data("| `".utf8))
            let escaped = MarkdownJSONCodeCellSink(output: sink)
            try HealthKitRecordArchiveSerializer.writeDailyJSONObject(["metric": "workout", "sample": value],
                archive: nil, to: escaped, outputFormatting: [.sortedKeys, .withoutEscapingSlashes])
            _ = try escaped.finish()
            try sink.write(Data("` |\n".utf8))
        }
    }

    func writeFrontmatterBlock(to sink: ExportByteSink) throws {
        guard writesFrontmatterBlock else { return }
        try sink.write(Data("\nnative_workout_details:\n".utf8))
        let gate = frontmatterGate
        try records().forEach { value in
            try Task.checkCancellation()
            try sink.write(Data("  - ".utf8))
            let sample = WorkoutRecordFrontmatterProjection.project(value, gate: gate)
            try HealthKitRecordArchiveSerializer.writeDailyJSONObject(["metric": "workout", "sample": sample],
                archive: nil, to: sink, outputFormatting: [.sortedKeys, .withoutEscapingSlashes])
            try sink.write(Data("\n".utf8))
        }
    }
}
