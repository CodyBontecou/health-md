import Foundation

/// Canonical export snapshot built once per export operation.
///
/// All format exporters (Markdown/JSON/CSV/Obsidian) should read metric data
/// from this structure so metric extraction lives in one place.
struct ExportDataSnapshot {

    struct Sleep {
        let totalDurationSeconds: TimeInterval
        let deepSleepSeconds: TimeInterval
        let remSleepSeconds: TimeInterval
        let coreSleepSeconds: TimeInterval
        let awakeSeconds: TimeInterval
        let inBedSeconds: TimeInterval
        let bedtime: Date?
        let wakeTime: Date?
        let stages: [SleepStageSample]
        let sessionSamples: SleepSessionSamples?
        let sourceSessionBounds: SleepData.SourceSessionBounds?

        var hasData: Bool {
            totalDurationSeconds > 0 || deepSleepSeconds > 0 || remSleepSeconds > 0 ||
            coreSleepSeconds > 0 || awakeSeconds > 0 || inBedSeconds > 0
        }
    }

    struct Activity {
        let steps: Int?
        let activeCalories: Double?
        let basalEnergyBurned: Double?
        let exerciseMinutes: Double?
        let standTimeMinutes: Double?
        let standHours: Int?
        let flightsClimbed: Int?
        let walkingRunningDistanceMeters: Double?
        let cyclingDistanceMeters: Double?
        let swimmingDistanceMeters: Double?
        let swimmingStrokes: Int?
        let wheelchairPushes: Int?
        let wheelchairDistanceMeters: Double?
        let downhillSnowSportsDistanceMeters: Double?
        let vo2Max: Double?
        let vo2MaxSourceUUID: UUID?
        let vo2MaxSourceStartDate: Date?
        let vo2MaxSourceEndDate: Date?
        let vo2MaxCarriedForward: Bool?
        let vo2MaxAgeSeconds: TimeInterval?

        var hasData: Bool {
            steps != nil || activeCalories != nil || basalEnergyBurned != nil ||
            exerciseMinutes != nil || standTimeMinutes != nil || standHours != nil || flightsClimbed != nil ||
            walkingRunningDistanceMeters != nil || cyclingDistanceMeters != nil ||
            swimmingDistanceMeters != nil || swimmingStrokes != nil ||
            wheelchairPushes != nil || wheelchairDistanceMeters != nil ||
            downhillSnowSportsDistanceMeters != nil || vo2Max != nil
        }
    }

    struct Heart {
        let restingHeartRate: Double?
        let walkingHeartRateAverage: Double?
        let averageHeartRate: Double?
        let minHeartRate: Double?
        let maxHeartRate: Double?
        let hrvMilliseconds: Double?
        let heartRateSamples: [TimeSample]
        let hrvSamples: [TimeSample]

        var hasData: Bool {
            restingHeartRate != nil || walkingHeartRateAverage != nil ||
            averageHeartRate != nil || minHeartRate != nil ||
            maxHeartRate != nil || hrvMilliseconds != nil
        }
    }

    struct Vitals {
        let respiratoryRateAvg: Double?
        let respiratoryRateMin: Double?
        let respiratoryRateMax: Double?

        let bloodOxygenAvg: Double?
        let bloodOxygenMin: Double?
        let bloodOxygenMax: Double?

        let bodyTemperatureAvgCelsius: Double?
        let bodyTemperatureMinCelsius: Double?
        let bodyTemperatureMaxCelsius: Double?

        let bloodPressureSystolicAvg: Double?
        let bloodPressureSystolicMin: Double?
        let bloodPressureSystolicMax: Double?

        let bloodPressureDiastolicAvg: Double?
        let bloodPressureDiastolicMin: Double?
        let bloodPressureDiastolicMax: Double?

        let bloodGlucoseAvg: Double?
        let bloodGlucoseMin: Double?
        let bloodGlucoseMax: Double?

        let bloodOxygenSamples: [TimeSample]
        let bloodGlucoseSamples: [TimeSample]
        let respiratoryRateSamples: [TimeSample]
        let bloodPressureSamples: [BloodPressureSample]

        var hasData: Bool {
            respiratoryRateAvg != nil || bloodOxygenAvg != nil ||
            bodyTemperatureAvgCelsius != nil || bloodPressureSystolicAvg != nil ||
            bloodPressureDiastolicAvg != nil || bloodGlucoseAvg != nil ||
            !bloodPressureSamples.isEmpty
        }
    }

    struct Body {
        let weightKg: Double?
        let heightMeters: Double?
        let bmi: Double?
        let bodyFatRatio: Double?
        let leanBodyMassKg: Double?
        let waistCircumferenceMeters: Double?

        var hasData: Bool {
            weightKg != nil || heightMeters != nil || bmi != nil || bodyFatRatio != nil ||
            leanBodyMassKg != nil || waistCircumferenceMeters != nil
        }
    }

    struct Nutrition {
        let dietaryEnergyKcal: Double?
        let proteinGrams: Double?
        let carbohydratesGrams: Double?
        let fatGrams: Double?
        let saturatedFatGrams: Double?
        let fiberGrams: Double?
        let sugarGrams: Double?
        let sodiumMg: Double?
        let cholesterolMg: Double?
        let waterLiters: Double?
        let caffeineMg: Double?

        var hasData: Bool {
            dietaryEnergyKcal != nil || proteinGrams != nil || carbohydratesGrams != nil ||
            fatGrams != nil || saturatedFatGrams != nil || fiberGrams != nil ||
            sugarGrams != nil || sodiumMg != nil || cholesterolMg != nil ||
            waterLiters != nil || caffeineMg != nil
        }
    }

    struct Mindfulness {
        let mindfulMinutes: Double?
        let mindfulSessions: Int?
        let stateOfMindEntries: [StateOfMindEntry]

        let averageValence: Double?
        let averageValencePercent: Int?

        let dailyMoods: [StateOfMindEntry]
        let momentaryEmotions: [StateOfMindEntry]

        let averageDailyMoodValence: Double?
        let emotionLabels: [String]
        let associations: [String]

        var hasData: Bool {
            mindfulMinutes != nil || mindfulSessions != nil || !stateOfMindEntries.isEmpty ||
            averageValence != nil || !dailyMoods.isEmpty || !momentaryEmotions.isEmpty
        }
    }

    struct Mobility {
        let walkingSpeedMps: Double?
        let walkingStepLengthMeters: Double?
        let walkingDoubleSupportRatio: Double?
        let walkingAsymmetryRatio: Double?
        let stairAscentSpeedMps: Double?
        let stairDescentSpeedMps: Double?
        let sixMinuteWalkDistanceMeters: Double?

        var hasData: Bool {
            walkingSpeedMps != nil || walkingStepLengthMeters != nil ||
            walkingDoubleSupportRatio != nil || walkingAsymmetryRatio != nil ||
            stairAscentSpeedMps != nil || stairDescentSpeedMps != nil ||
            sixMinuteWalkDistanceMeters != nil
        }
    }

    struct Hearing {
        let headphoneAudioLevelDb: Double?
        let environmentalSoundLevelDb: Double?

        var hasData: Bool {
            headphoneAudioLevelDb != nil || environmentalSoundLevelDb != nil
        }
    }

    /// apple-v12 per-category source samples. `nil` for every apple-v8/apple-v11 day, which
    /// keeps their bytes unchanged; non-nil (possibly with empty groups) for an apple-v12 day.
    struct DetailExpansion {
        let groups: [(group: ExportDetailGroup, samples: [DetailSample])]

        /// Writer order and JSON category keys.
        static let orderedGroups: [(group: ExportDetailGroup, jsonKey: String, title: String)] = [
            (.activity, "activity", "Activity"),
            (.vitals, "vitals", "Vitals"),
            (.body, "body", "Body"),
            (.nutrition, "nutrition", "Nutrition"),
            (.mindfulness, "mindfulness", "Mindfulness"),
            (.mobility, "mobility", "Mobility"),
            (.reproductiveHealth, "reproductiveHealth", "Reproductive Health"),
        ]

        func samples(for group: ExportDetailGroup) -> [DetailSample] {
            groups.first { $0.group == group }?.samples ?? []
        }
    }

    let date: Date
    let dateString: String
    let timeContext: ExportTimeContext
    let calendarTimeZone: TimeZone
    let unitPreference: UnitPreference
    let converter: UnitConverter
    let timeFormat: TimeFormatPreference

    /// Canonical structured frontmatter metric values keyed by original snake_case key.
    /// Unit display preferences must not change these values or key presence.
    let frontmatterMetrics: [String: String]

    let sleep: Sleep
    let activity: Activity
    let heart: Heart
    let vitals: Vitals
    let body: Body
    let nutrition: Nutrition
    let mindfulness: Mindfulness
    let mobility: Mobility
    let hearing: Hearing
    let workouts: [WorkoutData]
    let providers: HealthProviderSections?

    /// Lossless capture state and diagnostics are carried alongside, without changing summary meaning.
    let healthKitRecordCaptureStatus: HealthKitRecordCaptureStatus
    let healthKitRecordArchive: HealthKitRecordArchive?
    let partialFailures: [ExportPartialFailure]

    // Raw HealthData for new categories not yet in the typed snapshot structs.
    // Exporters use frontmatterMetrics for formatted values and these for hasData checks.
    let reproductiveHealth: ReproductiveHealthData
    let cyclingPerformance: CyclingPerformanceData
    let vitamins: VitaminsData
    let minerals: MineralsData
    let symptoms: SymptomsData
    let medications: MedicationsData
    let otherHealth: OtherHealthData
    let detailExpansion: DetailExpansion?
    /// Version stamped when neither apple-v11 nor apple-v12 applies.
    let dailySchemaVersion: Int
}

// MARK: - Structured Metric Rendering Helpers

extension ExportDataSnapshot {

    func formatCalendarTime(_ date: Date) -> String {
        timeFormat.format(date: date, timeZone: calendarTimeZone)
    }

    func formatUTCTimestamp(_ date: Date) -> String {
        ExportDateFormatting.utcTimestamp(date)
    }

    /// Returns true if a category has any data, checking frontmatterMetrics.
    /// Use this alongside snapshot struct hasData checks to ensure sections aren't
    /// skipped when only new/extended fields have data.
    func hasCategoryData(_ category: HealthMetricCategory) -> Bool {
        !metricsForCategory(category).isEmpty
    }

    /// Returns the canonical structured metrics for a given category, using frontmatterMetrics as the source.
    /// Each entry is (displayLabel, frontmatterKey, canonicalValue).
    func metricsForCategory(_ category: HealthMetricCategory) -> [(label: String, key: String, value: String)] {
        let definitions = HealthMetrics.byCategory[category] ?? []
        var results: [(label: String, key: String, value: String)] = []
        for metric in definitions {
            let keys = HealthMetricExportMapping.frontmatterKeys(for: metric.id)
            for key in keys {
                if let value = frontmatterMetrics[key] {
                    results.append((label: metric.name, key: key, value: value))
                    break // Use first available key per metric
                }
            }
        }
        return results
    }
}

extension HealthData {
    func exportSnapshot(customization: FormatCustomization) -> ExportDataSnapshot {
        let converter = customization.unitConverter
        let calendarTimeZone = timeContext.calendarTimeZone
        let dateString = customization.formatDate(date, timeZone: calendarTimeZone)

        let mindfulnessDerivation = ExportFrontmatterMetricBuilder.deriveMindfulness(from: mindfulness)

        return ExportDataSnapshot(
            date: date,
            dateString: dateString,
            timeContext: timeContext,
            calendarTimeZone: calendarTimeZone,
            unitPreference: customization.unitPreference,
            converter: converter,
            timeFormat: customization.timeFormat,
            frontmatterMetrics: ExportFrontmatterMetricBuilder.build(
                from: self,
                converter: converter,
                timeFormat: customization.timeFormat,
                timeZone: calendarTimeZone,
                mindfulness: mindfulnessDerivation
            ),
            sleep: .init(
                totalDurationSeconds: sleep.totalDuration,
                deepSleepSeconds: sleep.deepSleep,
                remSleepSeconds: sleep.remSleep,
                coreSleepSeconds: sleep.coreSleep,
                awakeSeconds: sleep.awakeTime,
                inBedSeconds: sleep.inBedTime,
                bedtime: sleep.sessionStart,
                wakeTime: sleep.sessionEnd,
                stages: sleep.stages,
                sessionSamples: exportsSleepSessionSamples ? sleep.sessionSamples : nil,
                sourceSessionBounds: sleep.sourceSessionBounds
            ),
            activity: .init(
                steps: activity.steps,
                activeCalories: activity.activeCalories,
                basalEnergyBurned: activity.basalEnergyBurned,
                exerciseMinutes: activity.exerciseMinutes,
                standTimeMinutes: activity.standTimeMinutes,
                standHours: activity.standHours,
                flightsClimbed: activity.flightsClimbed,
                walkingRunningDistanceMeters: activity.walkingRunningDistance,
                cyclingDistanceMeters: activity.cyclingDistance,
                swimmingDistanceMeters: activity.swimmingDistance,
                swimmingStrokes: activity.swimmingStrokes,
                wheelchairPushes: activity.pushCount,
                wheelchairDistanceMeters: activity.wheelchairDistance,
                downhillSnowSportsDistanceMeters: activity.downhillSnowSportsDistance,
                vo2Max: activity.vo2Max,
                vo2MaxSourceUUID: activity.vo2MaxSourceUUID,
                vo2MaxSourceStartDate: activity.vo2MaxSourceStartDate,
                vo2MaxSourceEndDate: activity.vo2MaxSourceEndDate,
                vo2MaxCarriedForward: activity.vo2MaxCarriedForward,
                vo2MaxAgeSeconds: activity.vo2MaxAgeSeconds
            ),
            heart: .init(
                restingHeartRate: heart.restingHeartRate,
                walkingHeartRateAverage: heart.walkingHeartRateAverage,
                averageHeartRate: heart.averageHeartRate,
                minHeartRate: heart.heartRateMin,
                maxHeartRate: heart.heartRateMax,
                hrvMilliseconds: heart.hrv,
                heartRateSamples: heart.heartRateSamples,
                hrvSamples: heart.hrvSamples
            ),
            vitals: .init(
                respiratoryRateAvg: vitals.respiratoryRateAvg,
                respiratoryRateMin: vitals.respiratoryRateMin,
                respiratoryRateMax: vitals.respiratoryRateMax,
                bloodOxygenAvg: vitals.bloodOxygenAvg,
                bloodOxygenMin: vitals.bloodOxygenMin,
                bloodOxygenMax: vitals.bloodOxygenMax,
                bodyTemperatureAvgCelsius: vitals.bodyTemperatureAvg,
                bodyTemperatureMinCelsius: vitals.bodyTemperatureMin,
                bodyTemperatureMaxCelsius: vitals.bodyTemperatureMax,
                bloodPressureSystolicAvg: vitals.bloodPressureSystolicAvg,
                bloodPressureSystolicMin: vitals.bloodPressureSystolicMin,
                bloodPressureSystolicMax: vitals.bloodPressureSystolicMax,
                bloodPressureDiastolicAvg: vitals.bloodPressureDiastolicAvg,
                bloodPressureDiastolicMin: vitals.bloodPressureDiastolicMin,
                bloodPressureDiastolicMax: vitals.bloodPressureDiastolicMax,
                bloodGlucoseAvg: vitals.bloodGlucoseAvg,
                bloodGlucoseMin: vitals.bloodGlucoseMin,
                bloodGlucoseMax: vitals.bloodGlucoseMax,
                bloodOxygenSamples: vitals.bloodOxygenSamples,
                bloodGlucoseSamples: vitals.bloodGlucoseSamples,
                respiratoryRateSamples: vitals.respiratoryRateSamples,
                bloodPressureSamples: vitals.bloodPressureSamples
            ),
            body: .init(
                weightKg: body.weight,
                heightMeters: body.height,
                bmi: body.bmi,
                bodyFatRatio: body.bodyFatPercentage,
                leanBodyMassKg: body.leanBodyMass,
                waistCircumferenceMeters: body.waistCircumference
            ),
            nutrition: .init(
                dietaryEnergyKcal: nutrition.dietaryEnergy,
                proteinGrams: nutrition.protein,
                carbohydratesGrams: nutrition.carbohydrates,
                fatGrams: nutrition.fat,
                saturatedFatGrams: nutrition.saturatedFat,
                fiberGrams: nutrition.fiber,
                sugarGrams: nutrition.sugar,
                sodiumMg: nutrition.sodium,
                cholesterolMg: nutrition.cholesterol,
                waterLiters: nutrition.water,
                caffeineMg: nutrition.caffeine
            ),
            mindfulness: .init(
                mindfulMinutes: mindfulness.mindfulMinutes,
                mindfulSessions: mindfulness.mindfulSessions,
                stateOfMindEntries: mindfulnessDerivation.entries,
                averageValence: mindfulnessDerivation.averageValence,
                averageValencePercent: mindfulnessDerivation.averageValencePercent,
                dailyMoods: mindfulnessDerivation.dailyMoods,
                momentaryEmotions: mindfulnessDerivation.momentaryEmotions,
                averageDailyMoodValence: mindfulnessDerivation.averageDailyMoodValence,
                emotionLabels: mindfulnessDerivation.labels,
                associations: mindfulnessDerivation.associations
            ),
            mobility: .init(
                walkingSpeedMps: mobility.walkingSpeed,
                walkingStepLengthMeters: mobility.walkingStepLength,
                walkingDoubleSupportRatio: mobility.walkingDoubleSupportPercentage,
                walkingAsymmetryRatio: mobility.walkingAsymmetryPercentage,
                stairAscentSpeedMps: mobility.stairAscentSpeed,
                stairDescentSpeedMps: mobility.stairDescentSpeed,
                sixMinuteWalkDistanceMeters: mobility.sixMinuteWalkDistance
            ),
            hearing: .init(
                headphoneAudioLevelDb: hearing.headphoneAudioLevel,
                environmentalSoundLevelDb: hearing.environmentalSoundLevel
            ),
            workouts: exportsWorkoutEffortScores ? workouts : workouts.map { $0.withoutEffortScores() },
            providers: providers,
            healthKitRecordCaptureStatus: healthKitRecordCaptureStatus,
            healthKitRecordArchive: healthKitRecordArchive,
            partialFailures: partialFailures,
            reproductiveHealth: reproductiveHealth,
            cyclingPerformance: cyclingPerformance,
            vitamins: vitamins,
            minerals: minerals,
            symptoms: symptoms,
            medications: medications ?? MedicationsData(),
            otherHealth: other,
            detailExpansion: exportsAppleV12DetailExpansion
                ? ExportDataSnapshot.DetailExpansion(groups: ExportDataSnapshot.DetailExpansion.orderedGroups.map {
                    ($0.group, DetailSample.sortedForExport(detailSamples(for: $0.group)))
                })
                : nil,
            dailySchemaVersion: dailySchemaVersion
        )
    }
}
