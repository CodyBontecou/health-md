import XCTest
@testable import HealthMd

/// #353: in "Morning ends" Bases notes each native frontmatter block follows the Format → Custom
/// switches of the fields that own its records. The records stay in the body formats. Android
/// applies the same table in `HealthMdRenderInputAdapter.kt`.
final class WakeDateNativeFrontmatterOwnershipTests: XCTestCase {
    private let owner = ExportFixtures.referenceDate
    private let context = AppleSleepCaptureContext(timeZone: .gmt, sleepDayAttribution: .morningEnds)

    private func frontmatter(_ write: (ExportByteSink) throws -> Void) rethrows -> String {
        let sink = MemoryExportByteSink(mediaType: "text/markdown")
        try write(sink)
        return String(decoding: sink.data, as: UTF8.self)
    }

    private func allOn(_: String) -> Bool { true }
    private func off(_ keys: [String]) -> (String) -> Bool { { !keys.contains($0) } }

    private var workoutKeys: [String] {
        FrontmatterConfiguration.defaultFields.map(\.originalKey).filter(WakeDateNativeFrontmatterOwners.isWorkoutField)
    }

    /// The workout rule picks exactly the Workouts group: the "workouts" metric's keys plus
    /// `workout_details`, and no field from another group.
    func testWorkoutRuleMatchesTheWorkoutsGroup() {
        XCTAssertEqual(Set(workoutKeys), Set(HealthMetricExportMapping.frontmatterKeys(for: "workouts") + ["workout_details"]))
        XCTAssertEqual(Set(workoutKeys.map(FrontmatterFieldGroup.group(for:))), [.workouts])
    }

    /// A workout field added later owns the block without an edit to the owner table.
    func testANewWorkoutFieldOwnsTheBlockAutomatically() {
        let keys = workoutKeys + ["workout_future_metric"]
        XCTAssertTrue(WakeDateNativeFrontmatterOwners.showsWorkouts(fieldKeys: keys) { $0 == "workout_future_metric" })
        XCTAssertFalse(WakeDateNativeFrontmatterOwners.showsWorkouts(fieldKeys: keys) { _ in false })
        // Keys from other groups never own it.
        XCTAssertFalse(WakeDateNativeFrontmatterOwners.showsWorkouts(fieldKeys: ["steps", "active_calories"]) { _ in true })
    }

    /// Apple and Android tables share packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json.
    func testOwnerTablesMatchTheSharedContractAndNameRealFields() throws {
        let contract = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json")
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: contract)) as? [String: Any])
        let shared = try XCTUnwrap(root["shared"] as? [String: Any])
        let apple = try XCTUnwrap(root["apple"] as? [String: Any])
        XCTAssertEqual(shared["quantity"] as? [String: [String]], WakeDateNativeFrontmatterOwners.quantity)
        XCTAssertEqual(shared["correlation"] as? [String], WakeDateNativeFrontmatterOwners.correlation)
        XCTAssertEqual(apple["sleep_stage"] as? [String: String], WakeDateNativeFrontmatterOwners.sleepStage)
        XCTAssertEqual(apple["mindfulness"] as? [String], WakeDateNativeFrontmatterOwners.mindfulness)
        XCTAssertEqual(apple["workouts"] as? [String], ["workouts", "workout_*"])

        // Every owner is a field Format → Custom lists, so its switch exists.
        let listed = Set(FrontmatterConfiguration.defaultFields.map(\.originalKey))
        let owners = WakeDateNativeFrontmatterOwners.quantity.values.flatMap { $0 } + WakeDateNativeFrontmatterOwners.correlation
            + Array(WakeDateNativeFrontmatterOwners.sleepStage.values) + WakeDateNativeFrontmatterOwners.mindfulness
            + workoutKeys
        XCTAssertEqual(Set(owners).subtracting(listed), [])
    }

    func testQuantityLinesFollowEachSeriesOwners() throws {
        var data = HealthData(date: owner)
        data.heart.heartRateSamples = [TimeSample(timestamp: owner, value: 61.5)]
        data.vitals.bloodOxygenSamples = [TimeSample(timestamp: owner, value: 0.75)]
        let heartRate = WakeDateNativeFrontmatterOwners.quantity["heartRateSamples"]!

        let shown = AppleWakeDateQuantityProjection(data: data, isFrontmatterFieldEnabled: allOn)
        let text = try frontmatter(shown.writeFrontmatterBlock)
        XCTAssertTrue(text.contains("native_quantity_details:"))
        XCTAssertTrue(text.contains("61.5"))
        XCTAssertTrue(text.contains("0.75"))

        // One heart rate field still on keeps the series.
        let oneOn = AppleWakeDateQuantityProjection(data: data, isFrontmatterFieldEnabled: off(Array(heartRate.dropFirst())))
        XCTAssertTrue(try frontmatter(oneOn.writeFrontmatterBlock).contains("61.5"))

        // Every heart rate field off drops only the heart rate lines.
        let heartOff = AppleWakeDateQuantityProjection(data: data, isFrontmatterFieldEnabled: off(heartRate))
        let partial = try frontmatter(heartOff.writeFrontmatterBlock)
        XCTAssertFalse(partial.contains("61.5"))
        XCTAssertTrue(partial.contains("0.75"))

        // Every owner off drops the block; the records stay for JSON, CSV and the body.
        let allOff = AppleWakeDateQuantityProjection(data: data, isFrontmatterFieldEnabled: { _ in false })
        XCTAssertFalse(allOff.writesFrontmatterBlock)
        XCTAssertEqual(try frontmatter(allOff.writeFrontmatterBlock), "")
        XCTAssertTrue(allOff.hasRecords)
        XCTAssertTrue(try frontmatter { try allOff.writeMarkdown(headerPrefix: "##", to: $0) }.contains("61.5"))
    }

    func testSleepStageLinesFollowTheirStageField() throws {
        var data = HealthData(date: owner)
        data.sleep.sessionStart = owner
        data.sleep.sessionEnd = owner.addingTimeInterval(3600)
        data.sleep.stages = [
            SleepStageSample(stage: "deep", startDate: owner, endDate: owner.addingTimeInterval(600)),
            SleepStageSample(stage: "rem", startDate: owner.addingTimeInterval(600), endDate: owner.addingTimeInterval(1200)),
        ]
        let shown = try frontmatter(AppleWakeDateSleepStageProjection(data: data, isFrontmatterFieldEnabled: allOn).writeFrontmatterBlock)
        XCTAssertTrue(shown.contains("\"stage\":\"deep\""))
        XCTAssertTrue(shown.contains("\"stage\":\"rem\""))

        let deepOff = try frontmatter(AppleWakeDateSleepStageProjection(data: data,
            isFrontmatterFieldEnabled: off(["sleep_deep_hours"])).writeFrontmatterBlock)
        XCTAssertTrue(deepOff.contains("sleep_stage_details:"))
        XCTAssertFalse(deepOff.contains("\"stage\":\"deep\""))
        XCTAssertTrue(deepOff.contains("\"stage\":\"rem\""))

        let bothOff = AppleWakeDateSleepStageProjection(data: data,
            isFrontmatterFieldEnabled: off(["sleep_deep_hours", "sleep_rem_hours"]))
        XCTAssertFalse(bothOff.writesFrontmatterBlock)
        XCTAssertEqual(try frontmatter(bothOff.writeFrontmatterBlock), "")
    }

    func testBloodPressurePairNeedsBothFields() throws {
        var data = HealthData(date: owner)
        data.vitals.bloodPressureSamples = [BloodPressureSample(systolic: 118, diastolic: 76, startDate: owner, endDate: owner)]
        XCTAssertTrue(try frontmatter(AppleWakeDateCorrelationProjection(data: data, isFrontmatterFieldEnabled: allOn)
            .writeFrontmatterBlock).contains("native_correlation_details:"))
        for key in WakeDateNativeFrontmatterOwners.correlation {
            let projection = AppleWakeDateCorrelationProjection(data: data, isFrontmatterFieldEnabled: off([key]))
            XCTAssertFalse(projection.writesFrontmatterBlock, key)
            XCTAssertEqual(try frontmatter(projection.writeFrontmatterBlock), "", key)
            XCTAssertTrue(try frontmatter { try projection.writeMarkdown(headerPrefix: "##", to: $0) }.contains("118"))
        }
    }

    func testMindfulnessAndWorkoutBlocksShowWhileAnyOwnerIsOn() {
        var data = HealthData(date: owner)
        data.workouts = [WorkoutData(workoutType: .running, startTime: owner, duration: 1800, calories: nil, distance: nil)]
        data.mindfulness.stateOfMind = [StateOfMindEntry(timestamp: owner, kind: .dailyMood, valence: 0.5,
            labels: [], associations: [], metadata: [:])]
        let selected: Set<String> = ["workout_count", "mood_entries"]
        func workouts(_ enabled: @escaping (String) -> Bool) -> AppleWakeDateWorkoutProjection {
            AppleWakeDateWorkoutProjection(data: data, captureContext: context, timeFormatIdentifier: TimeFormatPreference.hour24.rawValue,
                selectedOutputKeys: selected, frontmatterFieldKeys: workoutKeys, isFrontmatterFieldEnabled: enabled)
        }
        func mood(_ enabled: @escaping (String) -> Bool) -> AppleWakeDateMindfulnessProjection {
            AppleWakeDateMindfulnessProjection(data: data, captureContext: context, timeFormatIdentifier: TimeFormatPreference.hour24.rawValue,
                selectedOutputKeys: selected, isFrontmatterFieldEnabled: enabled)
        }
        // One rule on both platforms: any Workouts field on keeps the block; all off drops it.
        XCTAssertTrue(workouts(allOn).writesFrontmatterBlock)
        XCTAssertTrue(workouts(off(["workout_details"])).writesFrontmatterBlock)
        XCTAssertTrue(workouts(off(workoutKeys.filter { $0 != "workout_count" })).writesFrontmatterBlock)
        XCTAssertFalse(workouts(off(workoutKeys)).writesFrontmatterBlock)
        XCTAssertTrue(workouts(off(workoutKeys)).hasRecords)

        XCTAssertTrue(mood(allOn).writesFrontmatterBlock)
        XCTAssertTrue(mood(off(["mood_entries", "mood_labels"])).writesFrontmatterBlock)
        XCTAssertFalse(mood(off(WakeDateNativeFrontmatterOwners.mindfulness)).writesFrontmatterBlock)
    }

    // MARK: - Workout record properties (#465)

    private typealias Projection = WorkoutRecordFrontmatterProjection

    /// Properties of a workout record that describe the workout itself and have no Workouts
    /// field. Any other property the JSON mapper writes must have an owner in the contract.
    private static let unownedWorkoutProperties: Set<String> = [
        "id", "index", "type", "sport", "startTime", "startTimeISO", "endTimeISO", "duration",
        "elapsedDuration", "durationFormatted", "sourceRevision", "device", "healthKitActivityType",
        "healthKitActivityTypeRawValue", "isIndoor", "locationType", "metadata", "elevationGainMeters",
        "elevationLossMeters", "laps", "splits", "route", "timeSeries",
    ]

    private func richWorkoutDay() -> HealthData {
        let start = owner.addingTimeInterval(-3600)
        func samples(_ value: Double) -> [TimeSeriesSample] { [TimeSeriesSample(timestamp: start.addingTimeInterval(60), value: value)] }
        let workout = WorkoutData(sourceUUID: UUID(uuidString: "00000000-0000-4000-8000-000000000465"),
            workoutType: .running, startTime: start, isIndoor: false, metadata: ["synthetic": "465"],
            duration: 1800, calories: 300, distance: 5000, avgHeartRate: 150, maxHeartRate: 170, minHeartRate: 120,
            avgRunningCadence: 172, avgStrideLength: 1.1, avgGroundContactTime: 240, avgVerticalOscillation: 8.5,
            avgPower: 250, maxPower: 400, elevationGainMeters: 40, elevationLossMeters: 38,
            laps: [WorkoutLap(startDate: start, endDate: start.addingTimeInterval(900), duration: 900, distanceMeters: 2500)],
            splits: [WorkoutSplit(index: 1, startDate: start, duration: 360, distanceMeters: 1000, avgHeartRate: 148)],
            timeSeries: WorkoutTimeSeries(heartRate: samples(150), speed: samples(2.8), power: samples(250),
                cadence: samples(172), strideLength: samples(1.1), groundContactTime: samples(240),
                verticalOscillation: samples(8.5), altitude: samples(12)))
        return HealthData(date: owner, timeContext: ExportTimeContext(timeZone: .gmt, sleepDayAttribution: .morningEnds),
            workouts: [workout])
    }

    private func workoutProjection(_ data: HealthData, _ enabled: @escaping (String) -> Bool) -> AppleWakeDateWorkoutProjection {
        AppleWakeDateWorkoutProjection(data: data, captureContext: context, timeFormatIdentifier: TimeFormatPreference.hour24.rawValue,
            selectedOutputKeys: ["workout_count"], frontmatterFieldKeys: workoutKeys, isFrontmatterFieldEnabled: enabled)
    }

    private func frontmatterRecord(_ projection: AppleWakeDateWorkoutProjection) throws -> [String: Any] {
        let text = try frontmatter(projection.writeFrontmatterBlock)
        let line = try XCTUnwrap(text.components(separatedBy: "\n").first { $0.hasPrefix("  - ") })
        let record = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(line.dropFirst(4).utf8)) as? [String: Any])
        return try XCTUnwrap(record["sample"] as? [String: Any])
    }

    func testWorkoutRecordTablesMatchTheSharedContractAndNameRealFields() throws {
        let contract = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/contracts/sleep-attribution/v1/native-frontmatter-owners.json")
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: contract)) as? [String: Any])
        let record = try XCTUnwrap(root["workout_record"] as? [String: Any])
        XCTAssertEqual(record["properties"] as? [String: [String]], Projection.recordProperties)
        XCTAssertEqual(record["time_series"] as? [String: [String]], Projection.timeSeries)
        XCTAssertEqual(Set(record["interval_arrays"] as? [String] ?? []), Projection.intervalArrays)
        // Every owner is a Workouts field Format → Custom lists on Apple.
        let owners = Projection.recordProperties.values.flatMap { $0 } + Projection.timeSeries.values.flatMap { $0 }
        XCTAssertEqual(Set(owners).subtracting(workoutKeys), [])
        // The workout_details block's own field never owns a property inside it.
        XCTAssertFalse(owners.contains("workout_details"))
    }

    /// Every property the native mapper writes either has an owner or describes the workout, so a
    /// new metric property cannot reach frontmatter without a Workouts field switching it.
    func testEveryNativeWorkoutPropertyHasAnOwnerOrDescribesTheWorkout() throws {
        let records = try richWorkoutDay().wakeDateWorkoutJSONArray(captureContext: context, timeFormat: .hour24).materialized()
        let sample = try XCTUnwrap(records.first as? [String: Any])
        var keys = Set(sample.keys)
        for array in Projection.intervalArrays {
            let entries = try XCTUnwrap(sample[array] as? FoundationJSONLazyArray, array).materialized()
            for case let entry as [String: Any] in entries { keys.formUnion(entry.keys) }
        }
        let unknown = keys.subtracting(Projection.recordProperties.keys).subtracting(Self.unownedWorkoutProperties)
        XCTAssertEqual(unknown, [], "Give these properties an owner in native-frontmatter-owners.json")
        let series = try XCTUnwrap(sample["timeSeries"] as? [String: Any])
        XCTAssertEqual(Set(series.keys).subtracting(Projection.timeSeries.keys), ["altitude"])
    }

    func testDefaultConfigurationWritesEachWorkoutRecordWhole() throws {
        let data = richWorkoutDay()
        let whole = try XCTUnwrap(try data.wakeDateWorkoutJSONArray(captureContext: context, timeFormat: .hour24)
            .materialized().first as? [String: Any])
        let written = try frontmatterRecord(workoutProjection(data, allOn))
        XCTAssertEqual(Set(written.keys), Set(whole.keys))
        XCTAssertTrue(Projection.Gate(fieldKeys: workoutKeys, isEnabled: allOn).keepsEverything)
    }

    /// The reported case: one Workouts field off keeps the block and every other property, and
    /// removes only what that field owns. The Markdown body keeps the whole record.
    func testOneWorkoutFieldOffRemovesOnlyItsPropertiesFromEachRecord() throws {
        let data = richWorkoutDay()
        let projection = workoutProjection(data, off(["workout_calories"]))
        XCTAssertTrue(projection.writesFrontmatterBlock)
        let record = try frontmatterRecord(projection)
        XCTAssertNil(record["calories"])
        for key in ["avgHeartRate", "distance", "avgPower", "type", "duration", "startTimeISO", "laps", "timeSeries"] {
            XCTAssertNotNil(record[key], key)
        }
        let body = try frontmatter { try projection.writeMarkdown(headerPrefix: "##", to: $0) }
        XCTAssertTrue(body.contains("\"calories\":300"), "The body table keeps the whole record")
    }

    func testEachWorkoutFieldRemovesItsOwnPropertiesEverywhereInTheRecord() throws {
        let data = richWorkoutDay()
        // Heart rate: the flat values, the per-split value, and the series once every owner is off.
        var record = try frontmatterRecord(workoutProjection(data, off(["workout_avg_heart_rate"])))
        XCTAssertNil(record["avgHeartRate"])
        XCTAssertNotNil(record["maxHeartRate"])
        let splits = try XCTUnwrap(record["splits"] as? [[String: Any]])
        XCTAssertNil(splits.first?["avgHeartRate"], "The split's heart rate is the same property")
        XCTAssertNotNil((record["timeSeries"] as? [String: Any])?["heartRate"], "Max and min still own the series")

        record = try frontmatterRecord(workoutProjection(data, off(Projection.heartRate)))
        XCTAssertNil((record["timeSeries"] as? [String: Any])?["heartRate"])

        // Distance: every distance, pace and speed property, at the record and in each lap.
        record = try frontmatterRecord(workoutProjection(data, off(Projection.distance)))
        for key in Projection.recordProperties.filter({ $0.value == Projection.distance }).keys {
            XCTAssertNil(record[key], key)
        }
        let laps = try XCTUnwrap(record["laps"] as? [[String: Any]])
        XCTAssertEqual(Set(laps.first.map { Array($0.keys) } ?? []), ["index", "startTimeISO", "endTimeISO", "duration"])
        XCTAssertNil((record["timeSeries"] as? [String: Any])?["speed"])
        // One of km/mi still on keeps them.
        record = try frontmatterRecord(workoutProjection(data, off(["workout_distance_mi"])))
        XCTAssertNotNil(record["distanceMi"])

        // Every Workouts field off but workout_count: only the workout's description is left.
        record = try frontmatterRecord(workoutProjection(data, off(workoutKeys.filter { $0 != "workout_count" })))
        XCTAssertEqual(Set(record.keys).subtracting(Self.unownedWorkoutProperties), [])
        XCTAssertEqual(Set((record["timeSeries"] as? [String: Any]).map { Array($0.keys) } ?? []), ["altitude"])
    }

    func testGateIgnoresOwnersThePlatformDoesNotList() {
        let androidLike = workoutKeys.filter { $0 != "workout_distance_mi" }
        XCTAssertFalse(Projection.Gate(fieldKeys: androidLike, isEnabled: off(["workout_distance_km"])).keeps(Projection.distance))
        XCTAssertTrue(Projection.Gate(fieldKeys: workoutKeys, isEnabled: off(["workout_distance_km"])).keeps(Projection.distance))
        XCTAssertTrue(Projection.Gate(fieldKeys: workoutKeys, isEnabled: { _ in false }).keeps([]))
        XCTAssertTrue(Projection.Gate.all.keepsEverything)
    }
}
