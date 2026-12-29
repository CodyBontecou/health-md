import Foundation

// MARK: - Markdown Export

extension HealthData {
    func toMarkdown(includeMetadata: Bool = true, groupByCategory: Bool = true, customization: FormatCustomization? = nil) -> String {
        let config = customization ?? FormatCustomization()
        return toMarkdown(
            snapshot: exportSnapshot(customization: config),
            includeMetadata: includeMetadata,
            groupByCategory: groupByCategory,
            config: config
        )
    }

    func toMarkdown(
        snapshot: ExportDataSnapshot,
        includeMetadata: Bool = true,
        groupByCategory: Bool = true,
        config: FormatCustomization
    ) -> String {
        let template = config.markdownTemplate
        let bullet = template.bulletStyle.rawValue
        let headerPrefix = String(repeating: "#", count: template.sectionHeaderLevel)

        // Emoji prefixes based on settings
        let sleepEmoji = template.useEmoji ? "😴 " : ""
        let activityEmoji = template.useEmoji ? "🏃 " : ""
        let heartEmoji = template.useEmoji ? "❤️ " : ""
        let vitalsEmoji = template.useEmoji ? "🩺 " : ""
        let bodyEmoji = template.useEmoji ? "📏 " : ""
        let nutritionEmoji = template.useEmoji ? "🍎 " : ""
        let mindfulnessEmoji = template.useEmoji ? "🧘 " : ""
        let mobilityEmoji = template.useEmoji ? "🚶 " : ""
        let hearingEmoji = template.useEmoji ? "👂 " : ""
        let workoutsEmoji = template.useEmoji ? "💪 " : ""
        let medicationsEmoji = template.useEmoji ? "💊 " : ""

        var markdown = ""

        if includeMetadata {
            markdown += snapshot.frontmatterLines(using: config.frontmatterConfig).joined(separator: "\n")
            markdown += "\n"
        }

        if template.style == .custom {
            markdown += renderCustomMarkdown(
                snapshot: snapshot,
                template: template,
                bullet: bullet,
                headerPrefix: headerPrefix,
                sleepEmoji: sleepEmoji,
                activityEmoji: activityEmoji,
                heartEmoji: heartEmoji,
                vitalsEmoji: vitalsEmoji,
                bodyEmoji: bodyEmoji,
                nutritionEmoji: nutritionEmoji,
                mindfulnessEmoji: mindfulnessEmoji,
                mobilityEmoji: mobilityEmoji,
                hearingEmoji: hearingEmoji,
                workoutsEmoji: workoutsEmoji,
                medicationsEmoji: medicationsEmoji
            )
        } else {
            markdown += renderStandardMarkdown(
                snapshot: snapshot,
                template: template,
                bullet: bullet,
                headerPrefix: headerPrefix,
                sleepEmoji: sleepEmoji,
                activityEmoji: activityEmoji,
                heartEmoji: heartEmoji,
                vitalsEmoji: vitalsEmoji,
                bodyEmoji: bodyEmoji,
                nutritionEmoji: nutritionEmoji,
                mindfulnessEmoji: mindfulnessEmoji,
                mobilityEmoji: mobilityEmoji,
                hearingEmoji: hearingEmoji,
                workoutsEmoji: workoutsEmoji,
                medicationsEmoji: medicationsEmoji
            )
        }

        markdown += whoopProviderMarkdown(snapshot: snapshot, headerPrefix: headerPrefix)
        markdown += losslessHealthRecordsMarkdown(snapshot: snapshot, headerPrefix: headerPrefix)
        markdown += detailSamplesMarkdown(snapshot: snapshot, headerPrefix: headerPrefix)
        return markdown
    }

    /// apple-v12 only: one collapsed table per category, one row per HealthKit source sample.
    func detailSamplesMarkdown(snapshot: ExportDataSnapshot, headerPrefix: String) -> String {
        guard let expansion = snapshot.detailExpansion else { return "" }
        let groups = ExportDataSnapshot.DetailExpansion.orderedGroups.filter {
            !expansion.samples(for: $0.group).isEmpty
        }
        guard !groups.isEmpty else { return "" }

        var markdown = "\n\(headerPrefix) Detail Samples\n"
        for entry in groups {
            let samples = expansion.samples(for: entry.group)
            markdown += "\n<details>\n<summary>\(entry.title) Detail Samples (\(samples.count) samples)</summary>\n\n"
            markdown += "| Start | End | Metric | Value | Unit | Source |\n"
            markdown += "|-------|-----|--------|-------|------|--------|\n"
            for sample in samples {
                let label = AppleDetailSampleCatalog.entry(forHealthKitType: sample.healthKitType)?.label
                    ?? sample.metric
                let value = sample.value.map { String(describing: $0) } ?? sample.categoryValue ?? ""
                let cells = [
                    snapshot.formatCalendarTime(sample.startDate),
                    snapshot.formatCalendarTime(sample.endDate),
                    label,
                    value,
                    sample.unit ?? "",
                    sample.sourceName ?? sample.source ?? "",
                ].map(markdownTableCell)
                markdown += "| " + cells.joined(separator: " | ") + " |\n"
            }
            markdown += "\n</details>\n"
        }
        return markdown
    }

    func whoopProviderMarkdown(
        snapshot: ExportDataSnapshot,
        headerPrefix: String
    ) -> String {
        guard let whoop = snapshot.providers?.whoop else { return "" }

        func value(_ number: Double?) -> String {
            guard let number else { return "" }
            return number == 0 ? "0" : String(describing: number)
        }
        func integer(_ number: Int64?) -> String {
            number.map(String.init) ?? ""
        }
        func cell(_ value: String) -> String { markdownTableCell(value) }
        func endTime(_ value: WHOOPNullableTimestamp?) -> String {
            switch value {
            case .timestamp(let timestamp): timestamp
            case .null: "In progress"
            case nil: ""
            }
        }

        var lines: [String] = [
            "",
            "\(headerPrefix) WHOOP",
            "",
            "- **Capture:** \(whoop.captureStatus.rawValue.replacingOccurrences(of: "_", with: " ").capitalized)"
        ]

        if whoop.recoveries.count == 1, let recovery = whoop.recoveries.first {
            if let score = recovery.recoveryScorePercent { lines.append("- **Recovery score:** \(value(score))%") }
            if let hrv = recovery.hrvRMSSDMS { lines.append("- **HRV (RMSSD):** \(value(hrv)) ms") }
            if let heartRate = recovery.restingHeartRateBPM { lines.append("- **Resting heart rate:** \(value(heartRate)) bpm") }
        }

        if !whoop.cycles.isEmpty {
            lines += ["", "| Cycle ID | Start | End | Strain | Energy (kJ) | Avg HR | Max HR |", "|---|---|---|---:|---:|---:|---:|"]
            for cycle in whoop.cycles {
                lines.append("| \(cell(cycle.id)) | \(cell(cycle.startTime)) | \(cell(endTime(cycle.endTime))) | \(value(cycle.strainScore)) | \(value(cycle.energyKilojoules)) | \(value(cycle.averageHeartRateBPM)) | \(value(cycle.maxHeartRateBPM)) |")
            }
        }

        if !whoop.recoveries.isEmpty {
            lines += ["", "| Cycle ID | Sleep ID | Recovery | HRV (RMSSD) | Resting HR | SpO₂ | Skin temp (°C) |", "|---|---|---:|---:|---:|---:|---:|"]
            for recovery in whoop.recoveries {
                lines.append("| \(cell(recovery.cycleID)) | \(cell(recovery.sleepID ?? "")) | \(value(recovery.recoveryScorePercent)) | \(value(recovery.hrvRMSSDMS)) | \(value(recovery.restingHeartRateBPM)) | \(value(recovery.spo2Percent)) | \(value(recovery.skinTemperatureCelsius)) |")
            }
        }

        if !whoop.sleep.isEmpty {
            lines += ["", "| Sleep ID | Cycle ID | Start | End | Nap | Total sleep (ms) | In bed (ms) | Nap adjustment (ms) |", "|---|---|---|---|---|---:|---:|---:|"]
            for sleep in whoop.sleep {
                lines.append("| \(cell(sleep.id)) | \(cell(sleep.cycleID)) | \(cell(sleep.startTime)) | \(cell(sleep.endTime)) | \(sleep.isNap ? "Yes" : "No") | \(integer(sleep.totalSleepMilliseconds)) | \(integer(sleep.totalInBedMilliseconds)) | \(integer(sleep.recentNapAdjustmentMilliseconds)) |")
            }
        }

        if !whoop.workouts.isEmpty {
            lines += ["", "| Workout ID | Sport | Start | End | Strain | Avg HR | Max HR | Distance (m) |", "|---|---|---|---|---:|---:|---:|---:|"]
            for workout in whoop.workouts {
                lines.append("| \(cell(workout.id)) | \(cell(workout.sportName)) | \(cell(workout.startTime)) | \(cell(workout.endTime)) | \(value(workout.strainScore)) | \(value(workout.averageHeartRateBPM)) | \(value(workout.maxHeartRateBPM)) | \(value(workout.distanceMeters)) |")
            }
        }

        if let body = whoop.body {
            lines.append("")
            lines.append("**Current profile snapshot**")
            if let height = body.heightMeters { lines.append("- Height: \(value(height)) m") }
            if let weight = body.weightKilograms { lines.append("- Weight: \(value(weight)) kg") }
            if let maxHeartRate = body.maxHeartRateBPM { lines.append("- Maximum heart rate: \(value(maxHeartRate)) bpm") }
        }

        lines += ["", "| Resource | Status | Records | Details |", "|---|---|---:|---|"]
        for result in whoop.resources {
            lines.append("| \(result.resource.rawValue) | \(result.status.rawValue) | \(result.recordCount) | \(cell(result.error?.message ?? "")) |")
        }
        if !whoop.warnings.isEmpty {
            lines.append("")
            for warning in whoop.warnings {
                let resource = warning.resource.map { " (\($0.rawValue))" } ?? ""
                lines.append("- **Warning\(resource):** \(warning.message)")
            }
        }
        return "\n" + lines.joined(separator: "\n") + "\n"
    }

    func losslessHealthRecordsMarkdown(
        snapshot: ExportDataSnapshot,
        headerPrefix: String
    ) -> String {
        let diagnostics = snapshot.losslessArchiveDiagnostics
        guard diagnostics.isCaptureRequestedOrAvailable else { return "" }

        var lines: [String] = [
            "",
            "\(headerPrefix) Lossless Health Records",
            "",
            "- **Capture status:** \(diagnostics.captureStatus)",
            "- **Source records:** \(diagnostics.recordCount)",
            "- **External records:** \(diagnostics.externalRecordCount)",
            "- **Queries:** \(diagnostics.querySuccessCount) succeeded · \(diagnostics.queryEmptyCount) empty · \(diagnostics.queryFailureCount) failed · \(diagnostics.queryUnsupportedCount) unsupported · \(diagnostics.querySkippedCount) skipped",
            "- **Medication inventory:** \(diagnostics.medicationInventoryCount)",
            "- **Integrity warnings:** \(diagnostics.integrityWarningCount)"
        ]

        let failures = (snapshot.healthKitRecordArchive?.queryResults ?? [])
            .filter { $0.status == .failure || $0.status == .cancelled }
        let warnings = HealthKitRecordArchiveSerializer.sortedWarnings(
            snapshot.healthKitRecordArchive?.integrityWarnings ?? []
        )

        if !failures.isEmpty || !warnings.isEmpty {
            lines.append("")
            lines.append("| Type | Identifier | Details |")
            lines.append("|---|---|---|")
            for failure in HealthKitRecordArchiveSerializer.sortedQueryResults(failures) {
                let identifier = failure.objectTypeIdentifier ?? failure.identifier
                let detail: String
                if let error = failure.error {
                    detail = "\(error.domain) \(error.code): \(error.description)"
                } else {
                    detail = failure.statusDescription ?? "Query failed"
                }
                lines.append("| Query failure | \(markdownTableCell(identifier)) | \(markdownTableCell(detail)) |")
            }
            for warning in warnings {
                var context: [String] = []
                if !warning.metricIDs.isEmpty {
                    context.append("metrics: \(warning.metricIDs.joined(separator: ", "))")
                }
                if !warning.recordUUIDs.isEmpty {
                    context.append("records: \(warning.recordUUIDs.map(\.uuidString).joined(separator: ", "))")
                }
                let detail = ([warning.message] + context).joined(separator: "; ")
                lines.append("| Integrity warning | \(markdownTableCell(warning.code)) | \(markdownTableCell(detail)) |")
            }
        }

        return "\n" + lines.joined(separator: "\n") + "\n"
    }

    private func renderStandardMarkdown(
        snapshot: ExportDataSnapshot,
        template: MarkdownTemplateConfig,
        bullet: String,
        headerPrefix: String,
        sleepEmoji: String,
        activityEmoji: String,
        heartEmoji: String,
        vitalsEmoji: String,
        bodyEmoji: String,
        nutritionEmoji: String,
        mindfulnessEmoji: String,
        mobilityEmoji: String,
        hearingEmoji: String,
        workoutsEmoji: String,
        medicationsEmoji: String
    ) -> String {
        var markdown = "# Health Data — \(snapshot.dateString)\n"

        let summary = summaryText(snapshot: snapshot, template: template)
        if !summary.isEmpty {
            markdown += "\n\(summary)\n"
        }

        markdown += allSectionsMarkdown(
            snapshot: snapshot,
            template: template,
            bullet: bullet,
            headerPrefix: headerPrefix,
            sleepEmoji: sleepEmoji,
            activityEmoji: activityEmoji,
            heartEmoji: heartEmoji,
            vitalsEmoji: vitalsEmoji,
            bodyEmoji: bodyEmoji,
            nutritionEmoji: nutritionEmoji,
            mindfulnessEmoji: mindfulnessEmoji,
            mobilityEmoji: mobilityEmoji,
            hearingEmoji: hearingEmoji,
            workoutsEmoji: workoutsEmoji,
            medicationsEmoji: medicationsEmoji
        )

        return markdown
    }

    private func renderCustomMarkdown(
        snapshot: ExportDataSnapshot,
        template: MarkdownTemplateConfig,
        bullet: String,
        headerPrefix: String,
        sleepEmoji: String,
        activityEmoji: String,
        heartEmoji: String,
        vitalsEmoji: String,
        bodyEmoji: String,
        nutritionEmoji: String,
        mindfulnessEmoji: String,
        mobilityEmoji: String,
        hearingEmoji: String,
        workoutsEmoji: String,
        medicationsEmoji: String
    ) -> String {
        var rendered = template.customTemplate

        // Conditional blocks: {{#sleep}}...{{/sleep}}
        let sectionPresence: [(name: String, include: Bool)] = [
            ("sleep", snapshot.sleep.hasData),
            ("activity", snapshot.activity.hasData),
            ("heart", snapshot.heart.hasData),
            ("vitals", snapshot.vitals.hasData),
            ("body", snapshot.body.hasData),
            ("nutrition", snapshot.nutrition.hasData),
            ("mindfulness", snapshot.mindfulness.hasData),
            ("mobility", snapshot.mobility.hasData),
            ("hearing", snapshot.hearing.hasData),
            ("workouts", !snapshot.workouts.isEmpty),
            ("reproductiveHealth", snapshot.reproductiveHealth.hasData),
            ("cycling", snapshot.cyclingPerformance.hasData),
            ("vitamins", snapshot.vitamins.hasData),
            ("minerals", snapshot.minerals.hasData),
            ("symptoms", snapshot.symptoms.hasData),
            ("medications", snapshot.medications.hasData),
            ("other", snapshot.otherHealth.hasData)
        ]

        for section in sectionPresence {
            rendered = applyConditionalSection(in: rendered, section: section.name, include: section.include)
        }

        let summary = summaryText(snapshot: snapshot, template: template)
        let sleepMetrics = sleepMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let activityMetrics = activityMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let heartMetrics = heartMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let vitalsMetrics = vitalsMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let bodyMetrics = bodyMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let nutritionMetrics = nutritionMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let mindfulnessMetrics = mindfulnessMetricsMarkdown(snapshot: snapshot, bullet: bullet, template: template)
        let mobilityMetrics = mobilityMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let hearingMetrics = hearingMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        let workoutList = workoutsListMarkdown(snapshot: snapshot, bullet: bullet, template: template)
        let medicationMetrics = medicationsMarkdown(snapshot: snapshot, bullet: bullet)

        let allMetrics = allSectionsMarkdown(
            snapshot: snapshot,
            template: template,
            bullet: bullet,
            headerPrefix: headerPrefix,
            sleepEmoji: sleepEmoji,
            activityEmoji: activityEmoji,
            heartEmoji: heartEmoji,
            vitalsEmoji: vitalsEmoji,
            bodyEmoji: bodyEmoji,
            nutritionEmoji: nutritionEmoji,
            mindfulnessEmoji: mindfulnessEmoji,
            mobilityEmoji: mobilityEmoji,
            hearingEmoji: hearingEmoji,
            workoutsEmoji: workoutsEmoji,
            medicationsEmoji: medicationsEmoji
        )

        let replacements: [String: String] = [
            "date": snapshot.dateString,
            "summary": summary,
            "metrics": allMetrics,
            "sleep_metrics": sleepMetrics,
            "activity_metrics": activityMetrics,
            "heart_metrics": heartMetrics,
            "vitals_metrics": vitalsMetrics,
            "body_metrics": bodyMetrics,
            "nutrition_metrics": nutritionMetrics,
            "mindfulness_metrics": mindfulnessMetrics,
            "mobility_metrics": mobilityMetrics,
            "hearing_metrics": hearingMetrics,
            "medications_metrics": medicationMetrics,
            "medication_metrics": medicationMetrics,
            "workout_list": workoutList,
            "workouts_metrics": workoutList
        ]

        for (key, value) in replacements {
            rendered = rendered.replacingOccurrences(of: "{{\(key)}}", with: value)
        }

        return rendered
    }

    private func allSectionsMarkdown(
        snapshot: ExportDataSnapshot,
        template: MarkdownTemplateConfig,
        bullet: String,
        headerPrefix: String,
        sleepEmoji: String,
        activityEmoji: String,
        heartEmoji: String,
        vitalsEmoji: String,
        bodyEmoji: String,
        nutritionEmoji: String,
        mindfulnessEmoji: String,
        mobilityEmoji: String,
        hearingEmoji: String,
        workoutsEmoji: String,
        medicationsEmoji: String
    ) -> String {
        var markdown = ""

        if snapshot.sleep.hasData {
            markdown += "\n\(headerPrefix) \(sleepEmoji)Sleep\n\n"
            markdown += sleepMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.activity.hasData || snapshot.hasCategoryData(.activity) {
            markdown += "\n\(headerPrefix) \(activityEmoji)Activity\n\n"
            markdown += activityMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.heart.hasData || snapshot.hasCategoryData(.heart) {
            markdown += "\n\(headerPrefix) \(heartEmoji)Heart\n\n"
            markdown += heartMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.vitals.hasData || snapshot.hasCategoryData(.vitals) || snapshot.hasCategoryData(.respiratory) {
            markdown += "\n\(headerPrefix) \(vitalsEmoji)Vitals\n\n"
            markdown += vitalsMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.body.hasData {
            markdown += "\n\(headerPrefix) \(bodyEmoji)Body\n\n"
            markdown += bodyMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.nutrition.hasData || snapshot.hasCategoryData(.nutrition) {
            markdown += "\n\(headerPrefix) \(nutritionEmoji)Nutrition\n\n"
            markdown += nutritionMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.mindfulness.hasData {
            markdown += "\n\(headerPrefix) \(mindfulnessEmoji)Mindfulness\n\n"
            markdown += mindfulnessMetricsMarkdown(snapshot: snapshot, bullet: bullet, template: template)
        }

        if snapshot.mobility.hasData || snapshot.hasCategoryData(.mobility) {
            markdown += "\n\(headerPrefix) \(mobilityEmoji)Mobility\n\n"
            markdown += mobilityMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.hearing.hasData {
            markdown += "\n\(headerPrefix) \(hearingEmoji)Hearing\n\n"
            markdown += hearingMetricsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if !snapshot.workouts.isEmpty {
            markdown += "\n\(headerPrefix) \(workoutsEmoji)Workouts\n"
            markdown += workoutsListMarkdown(snapshot: snapshot, bullet: bullet, template: template)
        }

        if snapshot.reproductiveHealth.hasData {
            markdown += "\n\(headerPrefix) Reproductive Health\n\n"
            for m in snapshot.metricsForCategory(.reproductiveHealth) {
                markdown += "\(bullet) **\(m.label):** \(m.value)\n"
            }
        }

        if snapshot.cyclingPerformance.hasData {
            markdown += "\n\(headerPrefix) Cycling Performance\n\n"
            for m in snapshot.metricsForCategory(.cycling) {
                markdown += "\(bullet) **\(m.label):** \(m.value)\n"
            }
        }

        if snapshot.vitamins.hasData {
            markdown += "\n\(headerPrefix) Vitamins\n\n"
            for m in snapshot.metricsForCategory(.vitamins) {
                markdown += "\(bullet) **\(m.label):** \(m.value)\n"
            }
        }

        if snapshot.minerals.hasData {
            markdown += "\n\(headerPrefix) Minerals\n\n"
            for m in snapshot.metricsForCategory(.minerals) {
                markdown += "\(bullet) **\(m.label):** \(m.value)\n"
            }
        }

        if snapshot.symptoms.hasData {
            markdown += "\n\(headerPrefix) Symptoms\n\n"
            for (key, count) in snapshot.symptoms.counts.sorted(by: { $0.key < $1.key }) {
                let label = key.replacingOccurrences(of: "symptom_", with: "").replacingOccurrences(of: "_", with: " ").capitalized
                markdown += "\(bullet) **\(label):** \(count)\n"
            }
        }

        if snapshot.medications.hasData {
            markdown += "\n\(headerPrefix) \(medicationsEmoji)Medications\n\n"
            markdown += medicationsMarkdown(snapshot: snapshot, bullet: bullet)
        }

        if snapshot.otherHealth.hasData {
            markdown += "\n\(headerPrefix) Other\n\n"
            for m in snapshot.metricsForCategory(.other) {
                markdown += "\(bullet) **\(m.label):** \(m.value)\n"
            }
        }

        return markdown
    }

    private func medicationsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        let medications = snapshot.medications
        let isoFormatter = ExportDateFormatting.utcISO8601Formatter()
        var markdown = ""

        func tableCell(_ value: String) -> String {
            markdownEscapedControlCharacters(value)
                .replacingOccurrences(of: "|", with: "\\|")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
        }

        func markdownEscapedControlCharacters(_ value: String) -> String {
            var escaped = ""
            escaped.reserveCapacity(value.count)

            for scalar in value.unicodeScalars {
                switch scalar.value {
                case 0x0A, 0x0D:
                    escaped += " "
                case 0x00...0x08, 0x0B...0x0C, 0x0E...0x1F, 0x7F...0x9F, 0x2028, 0x2029:
                    escaped += String(format: "\\u%04X", scalar.value)
                default:
                    escaped.unicodeScalars.append(scalar)
                }
            }

            return escaped
        }

        func boolText(_ value: Bool) -> String {
            value ? "true" : "false"
        }

        func quantityText(_ quantity: Double?, unit: String) -> String {
            guard let quantity else { return "" }
            let formattedQuantity = quantity.truncatingRemainder(dividingBy: 1) == 0
                ? String(format: "%.0f", quantity)
                : String(format: "%.2f", quantity)
            return unit.isEmpty ? formattedQuantity : "\(formattedQuantity) \(unit)"
        }

        func codingSummary(_ codings: [MedicationCoding]) -> String {
            codings
                .sorted { lhs, rhs in
                    if lhs.system != rhs.system { return lhs.system < rhs.system }
                    if lhs.code != rhs.code { return lhs.code < rhs.code }
                    return (lhs.version ?? "") < (rhs.version ?? "")
                }
                .map { coding in
                    var value = "\(coding.system):\(coding.code)"
                    if let version = coding.version, !version.isEmpty {
                        value += "@\(version)"
                    }
                    return value
                }
                .joined(separator: "; ")
        }

        func metadataSummary(_ metadata: [String: String]) -> String {
            metadata
                .sorted(by: { $0.key < $1.key })
                .map { "\($0.key)=\($0.value)" }
                .joined(separator: "; ")
        }

        if !medications.medications.isEmpty {
            markdown += "\(bullet) **Authorized medications:** \(medications.medications.count)"
            let activeCount = medications.activeMedications.count
            let archivedCount = medications.archivedMedications.count
            if activeCount > 0 || archivedCount > 0 {
                markdown += " (\(activeCount) active, \(archivedCount) archived)"
            }
            markdown += "\n"

            let activeNames = medications.activeMedications.map(\.exportName).sorted()
            if !activeNames.isEmpty {
                markdown += "\(bullet) **Active:** \(activeNames.joined(separator: ", "))\n"
            }

            let archivedNames = medications.archivedMedications.map(\.exportName).sorted()
            if !archivedNames.isEmpty {
                markdown += "\(bullet) **Archived:** \(archivedNames.joined(separator: ", "))\n"
            }

            markdown += "\n<details>\n<summary>Medication Details (\(medications.medications.count) medications)</summary>\n\n"
            markdown += "| Name | Display Name | Nickname | Concept ID | Form | Archived | Has Schedule | Related Codings | RxNorm Codes |\n"
            markdown += "|------|--------------|----------|------------|------|----------|--------------|-----------------|--------------|\n"
            for medication in medications.medications.sorted(by: { lhs, rhs in
                if lhs.exportName == rhs.exportName {
                    return lhs.conceptIdentifier < rhs.conceptIdentifier
                }
                return lhs.exportName < rhs.exportName
            }) {
                let row = [
                    medication.exportName,
                    medication.displayName,
                    medication.nickname ?? "",
                    medication.conceptIdentifier,
                    medication.generalForm,
                    boolText(medication.isArchived),
                    boolText(medication.hasSchedule),
                    codingSummary(medication.relatedCodings),
                    medication.rxNormCodes.sorted().joined(separator: "; ")
                ].map(tableCell).joined(separator: " | ")
                markdown += "| \(row) |\n"
            }
            markdown += "\n</details>\n"
        }

        if !medications.doseEvents.isEmpty {
            markdown += "\(bullet) **Dose events:** \(medications.doseEvents.count)"
            if !medications.takenDoseEvents.isEmpty || !medications.skippedDoseEvents.isEmpty {
                markdown += " (\(medications.takenDoseEvents.count) taken, \(medications.skippedDoseEvents.count) skipped)"
            }
            markdown += "\n"

            let sortedEvents = medications.doseEvents.sorted { lhs, rhs in
                if lhs.startDate == rhs.startDate {
                    return lhs.id.uuidString < rhs.id.uuidString
                }
                return lhs.startDate < rhs.startDate
            }
            for event in sortedEvents {
                let time = snapshot.formatCalendarTime(event.startDate)
                var details: [String] = [event.logStatus.displayName]
                let dose = quantityText(event.doseQuantity, unit: event.unit)
                if !dose.isEmpty {
                    details.append(dose)
                }
                if let scheduledDate = event.scheduledDate {
                    details.append("scheduled \(snapshot.formatCalendarTime(scheduledDate))")
                }
                markdown += "\(bullet) \(time) **\(event.displayMedicationName):** \(details.joined(separator: "; "))\n"
            }

            markdown += "\n<details>\n<summary>Dose Event Details (\(medications.doseEvents.count) events)</summary>\n\n"
            markdown += "| Time | Name | Status | Dose | Scheduled Dose | Scheduled Time | Start | End | Schedule Type | ID | Concept ID | Metadata |\n"
            markdown += "|------|------|--------|------|----------------|----------------|-------|-----|---------------|----|------------|----------|\n"
            for event in sortedEvents {
                let row = [
                    snapshot.formatCalendarTime(event.startDate),
                    event.displayMedicationName,
                    event.logStatus.rawValue,
                    quantityText(event.doseQuantity, unit: event.unit),
                    quantityText(event.scheduledDoseQuantity, unit: event.unit),
                    event.scheduledDate.map { snapshot.formatCalendarTime($0) } ?? "",
                    isoFormatter.string(from: event.startDate),
                    isoFormatter.string(from: event.endDate),
                    event.scheduleType.rawValue,
                    event.id.uuidString,
                    event.medicationConceptIdentifier,
                    metadataSummary(event.metadata)
                ].map(tableCell).joined(separator: " | ")
                markdown += "| \(row) |\n"
            }
            markdown += "\n</details>\n"
        }

        return markdown
    }

    private func summaryText(snapshot: ExportDataSnapshot, template: MarkdownTemplateConfig) -> String {
        guard template.includeSummary else { return "" }

        var summaryParts: [String] = []
        if snapshot.sleep.totalDurationSeconds > 0 {
            summaryParts.append(formatDuration(snapshot.sleep.totalDurationSeconds) + " sleep")
        }
        if let steps = snapshot.activity.steps {
            summaryParts.append(formatNumber(steps) + " steps")
        }
        if !snapshot.workouts.isEmpty {
            summaryParts.append("\(snapshot.workouts.count) workout\(snapshot.workouts.count > 1 ? "s" : "")")
        }
        if snapshot.medications.hasData {
            if !snapshot.medications.doseEvents.isEmpty {
                summaryParts.append("\(snapshot.medications.doseEvents.count) medication dose\(snapshot.medications.doseEvents.count > 1 ? "s" : "")")
            } else if !snapshot.medications.medications.isEmpty {
                summaryParts.append("\(snapshot.medications.medications.count) medication\(snapshot.medications.medications.count > 1 ? "s" : "")")
            }
        }
        if let avgValence = snapshot.mindfulness.averageValence,
           let valencePercent = snapshot.mindfulness.averageValencePercent {
            let moodEmoji = template.useEmoji ? (avgValence >= 0.2 ? "🙂" : avgValence <= -0.2 ? "😔" : "😐") + " " : ""
            summaryParts.append("\(moodEmoji)mood \(valencePercent)%")
        }

        return summaryParts.joined(separator: " · ")
    }

    private func sleepMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if snapshot.sleep.totalDurationSeconds > 0 {
            markdown += "\(bullet) **Total:** \(formatDuration(snapshot.sleep.totalDurationSeconds))\n"
        }
        if let bedtime = snapshot.sleep.bedtime {
            markdown += "\(bullet) **Bedtime:** \(snapshot.formatCalendarTime(bedtime))\n"
        }
        if let wake = snapshot.sleep.wakeTime {
            markdown += "\(bullet) **Wake:** \(snapshot.formatCalendarTime(wake))\n"
        }
        if snapshot.sleep.inBedSeconds > 0 {
            markdown += "\(bullet) **In Bed:** \(formatDuration(snapshot.sleep.inBedSeconds))\n"
        }
        if snapshot.sleep.deepSleepSeconds > 0 {
            markdown += "\(bullet) **Deep:** \(formatDuration(snapshot.sleep.deepSleepSeconds))\n"
        }
        if snapshot.sleep.remSleepSeconds > 0 {
            markdown += "\(bullet) **REM:** \(formatDuration(snapshot.sleep.remSleepSeconds))\n"
        }
        if snapshot.sleep.coreSleepSeconds > 0 {
            markdown += "\(bullet) **Core:** \(formatDuration(snapshot.sleep.coreSleepSeconds))\n"
        }
        if snapshot.sleep.awakeSeconds > 0 {
            markdown += "\(bullet) **Awake:** \(formatDuration(snapshot.sleep.awakeSeconds))\n"
        }
        if !snapshot.sleep.stages.isEmpty {
            markdown += "\n<details>\n<summary>Sleep Stages Timeline (\(snapshot.sleep.stages.count) intervals)</summary>\n\n"
            // apple-v12 adds a Source column; the apple-v8 table is unchanged.
            let attributesSources = snapshot.detailExpansion != nil
            markdown += attributesSources
                ? "| Time | Stage | Duration | Source |\n|------|-------|----------|--------|\n"
                : "| Time | Stage | Duration |\n|------|-------|----------|\n"
            for stage in snapshot.sleep.stages {
                let time = snapshot.formatCalendarTime(stage.startDate)
                let duration = stage.endDate.timeIntervalSince(stage.startDate)
                if attributesSources {
                    let source = markdownTableCell(stage.sourceName ?? stage.source ?? "")
                    markdown += "| \(time) | \(stage.stage) | \(formatDuration(duration)) | \(source) |\n"
                } else {
                    markdown += "| \(time) | \(stage.stage) | \(formatDuration(duration)) |\n"
                }
            }
            markdown += "\n</details>\n"
        }
        if let session = snapshot.sleep.sessionSamples {
            for (title, header, samples, format) in [
                ("Overnight Heart Rate", "BPM", session.heartRateSamples, "%.0f"),
                ("Overnight HRV", "ms", session.hrvSamples, "%.1f"),
                ("Overnight Respiratory Rate", "breaths/min", session.respiratoryRateSamples, "%.1f"),
                ("Overnight Blood Oxygen", "ratio (0-1)", session.bloodOxygenSamples, "%.3f"),
            ] where !samples.isEmpty {
                markdown += "\n<details>\n<summary>\(title) Samples, bedtime to wake time (\(samples.count) readings)</summary>\n\n"
                markdown += "| Timestamp (UTC) | \(header) |\n|------|-----|\n"
                for sample in samples {
                    markdown += "| \(snapshot.formatUTCTimestamp(sample.timestamp)) | \(String(format: format, sample.value)) |\n"
                }
                markdown += "\n</details>\n"
            }
        }
        return markdown
    }

    private func activityMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let steps = snapshot.activity.steps {
            markdown += "\(bullet) **Steps:** \(formatNumber(steps))\n"
        }
        if let calories = snapshot.activity.activeCalories {
            markdown += "\(bullet) **Active Calories:** \(formatNumber(Int(calories))) kcal\n"
        }
        if let basal = snapshot.activity.basalEnergyBurned {
            markdown += "\(bullet) **Basal Energy:** \(formatNumber(Int(basal))) kcal\n"
        }
        if let exercise = snapshot.activity.exerciseMinutes {
            markdown += "\(bullet) **Exercise:** \(Int(exercise)) min\n"
        }
        if snapshot.activity.standTimeMinutes != nil,
           let standTime = snapshot.frontmatterMetrics["stand_time_minutes"] {
            markdown += "\(bullet) **Stand Time:** \(standTime) min\n"
        }
        if let standHours = snapshot.activity.standHours {
            markdown += "\(bullet) **Stand Hours:** \(standHours)\n"
        }
        if let flights = snapshot.activity.flightsClimbed {
            markdown += "\(bullet) **Flights Climbed:** \(flights)\n"
        }
        if let distance = snapshot.activity.walkingRunningDistanceMeters {
            markdown += "\(bullet) **Walking/Running Distance:** \(snapshot.converter.formatDistance(distance))\n"
        }
        if let cycling = snapshot.activity.cyclingDistanceMeters {
            markdown += "\(bullet) **Cycling Distance:** \(snapshot.converter.formatDistance(cycling))\n"
        }
        if let swimming = snapshot.activity.swimmingDistanceMeters {
            markdown += "\(bullet) **Swimming Distance:** \(snapshot.converter.formatDistance(swimming))\n"
        }
        if let strokes = snapshot.activity.swimmingStrokes {
            markdown += "\(bullet) **Swimming Strokes:** \(formatNumber(strokes))\n"
        }
        if let pushes = snapshot.activity.wheelchairPushes {
            markdown += "\(bullet) **Wheelchair Pushes:** \(formatNumber(pushes))\n"
        }
        if let vo2 = snapshot.activity.vo2Max {
            markdown += "\(bullet) **Cardio Fitness (VO2 Max):** \(String(format: "%.1f", vo2)) mL/kg/min\n"
            if let startDate = snapshot.activity.vo2MaxSourceStartDate {
                let sourceTimestamp = CanonicalRFC3339UTC.string(from: startDate)
                let provenance: String
                switch snapshot.activity.vo2MaxCarriedForward {
                case true: provenance = "carried forward"
                case false: provenance = "measured in this day"
                case nil: provenance = "carry-forward status unavailable"
                }
                markdown += "  - Source measurement: \(sourceTimestamp) (\(provenance))\n"
            } else {
                markdown += "  - Source measurement time unavailable (legacy record)\n"
            }
            if let endDate = snapshot.activity.vo2MaxSourceEndDate {
                markdown += "  - Source end: \(CanonicalRFC3339UTC.string(from: endDate))\n"
            }
            if let sourceUUID = snapshot.activity.vo2MaxSourceUUID {
                markdown += "  - Source UUID: \(sourceUUID.uuidString)\n"
            }
            if let ageSeconds = snapshot.activity.vo2MaxAgeSeconds {
                markdown += "  - Age at day start: \(String(format: "%.0f", ageSeconds)) seconds\n"
            }
        }
        let distanceUnit = snapshot.converter.distanceUnit()
        if let v = snapshot.frontmatterMetrics["wheelchair_\(distanceUnit)"] {
            markdown += "\(bullet) **Wheelchair Distance:** \(v) \(distanceUnit)\n"
        }
        if let v = snapshot.frontmatterMetrics["downhill_snow_\(distanceUnit)"] {
            markdown += "\(bullet) **Downhill Snow Distance:** \(v) \(distanceUnit)\n"
        }
        if let v = snapshot.frontmatterMetrics["move_minutes"] {
            markdown += "\(bullet) **Move Minutes:** \(v) min\n"
        }
        if let v = snapshot.frontmatterMetrics["physical_effort"] {
            markdown += "\(bullet) **Physical Effort:** \(v)\n"
        }
        return markdown
    }

    private func heartMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let hr = snapshot.heart.restingHeartRate {
            markdown += "\(bullet) **Resting HR:** \(Int(hr)) bpm\n"
        }
        if let walkingHR = snapshot.heart.walkingHeartRateAverage {
            markdown += "\(bullet) **Walking HR Average:** \(Int(walkingHR)) bpm\n"
        }
        if let avgHR = snapshot.heart.averageHeartRate {
            markdown += "\(bullet) **Average HR:** \(Int(avgHR)) bpm\n"
        }
        if let minHR = snapshot.heart.minHeartRate {
            markdown += "\(bullet) **Min HR:** \(Int(minHR)) bpm\n"
        }
        if let maxHR = snapshot.heart.maxHeartRate {
            markdown += "\(bullet) **Max HR:** \(Int(maxHR)) bpm\n"
        }
        if let hrv = snapshot.heart.hrvMilliseconds {
            markdown += "\(bullet) **HRV:** \(String(format: "%.1f", hrv)) ms\n"
        }
        if !snapshot.heart.heartRateSamples.isEmpty {
            markdown += "\n<details>\n<summary>Heart Rate Samples (\(snapshot.heart.heartRateSamples.count) readings)</summary>\n\n"
            markdown += "| Time | BPM |\n|------|-----|\n"
            for sample in snapshot.heart.heartRateSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.timestamp)) | \(Int(sample.value)) |\n"
            }
            markdown += "\n</details>\n"
        }
        if !snapshot.heart.hrvSamples.isEmpty {
            markdown += "\n<details>\n<summary>HRV Samples (\(snapshot.heart.hrvSamples.count) readings)</summary>\n\n"
            markdown += "| Time | ms |\n|------|----|\n"
            for sample in snapshot.heart.hrvSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.timestamp)) | \(String(format: "%.1f", sample.value)) |\n"
            }
            markdown += "\n</details>\n"
        }
        if let v = snapshot.frontmatterMetrics["heart_rate_recovery"] {
            markdown += "\(bullet) **Heart Rate Recovery:** \(v) bpm\n"
        }
        if let v = snapshot.frontmatterMetrics["afib_burden_percent"] {
            markdown += "\(bullet) **AFib Burden:** \(v)%\n"
        }
        return markdown
    }

    private func vitalsMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""

        if let rrAvg = snapshot.vitals.respiratoryRateAvg {
            var rrStr = "\(bullet) **Respiratory Rate:** \(String(format: "%.1f", rrAvg)) breaths/min"
            if let rrMin = snapshot.vitals.respiratoryRateMin,
               let rrMax = snapshot.vitals.respiratoryRateMax,
               rrMin != rrMax {
                rrStr += " (range: \(String(format: "%.1f", rrMin))–\(String(format: "%.1f", rrMax)))"
            }
            markdown += rrStr + "\n"
        }

        if let spo2Avg = snapshot.vitals.bloodOxygenAvg {
            var spo2Str = "\(bullet) **SpO2:** \(Int(spo2Avg * 100))%"
            if let spo2Min = snapshot.vitals.bloodOxygenMin,
               let spo2Max = snapshot.vitals.bloodOxygenMax,
               spo2Min != spo2Max {
                spo2Str += " (range: \(Int(spo2Min * 100))%–\(Int(spo2Max * 100))%)"
            }
            markdown += spo2Str + "\n"
        }

        if let tempAvg = snapshot.vitals.bodyTemperatureAvgCelsius {
            var tempStr = "\(bullet) **Body Temperature:** \(snapshot.converter.formatTemperature(tempAvg))"
            if let tempMin = snapshot.vitals.bodyTemperatureMinCelsius,
               let tempMax = snapshot.vitals.bodyTemperatureMaxCelsius,
               tempMin != tempMax {
                tempStr += " (range: \(snapshot.converter.formatTemperature(tempMin))–\(snapshot.converter.formatTemperature(tempMax)))"
            }
            markdown += tempStr + "\n"
        }

        if let systolicAvg = snapshot.vitals.bloodPressureSystolicAvg,
           let diastolicAvg = snapshot.vitals.bloodPressureDiastolicAvg {
            var bpStr = "\(bullet) **Blood Pressure:** \(Int(systolicAvg))/\(Int(diastolicAvg)) mmHg"
            if let sysMin = snapshot.vitals.bloodPressureSystolicMin,
               let sysMax = snapshot.vitals.bloodPressureSystolicMax,
               let diaMin = snapshot.vitals.bloodPressureDiastolicMin,
               let diaMax = snapshot.vitals.bloodPressureDiastolicMax,
               (sysMin != sysMax || diaMin != diaMax) {
                bpStr += " (range: \(Int(sysMin))/\(Int(diaMin))–\(Int(sysMax))/\(Int(diaMax)))"
            }
            markdown += bpStr + "\n"
        }

        if let glucoseAvg = snapshot.vitals.bloodGlucoseAvg {
            var glucoseStr = "\(bullet) **Blood Glucose:** \(String(format: "%.1f", glucoseAvg)) mg/dL"
            if let glucoseMin = snapshot.vitals.bloodGlucoseMin,
               let glucoseMax = snapshot.vitals.bloodGlucoseMax,
               glucoseMin != glucoseMax {
                glucoseStr += " (range: \(String(format: "%.1f", glucoseMin))–\(String(format: "%.1f", glucoseMax)))"
            }
            markdown += glucoseStr + "\n"
        }

        if !snapshot.vitals.bloodPressureSamples.isEmpty {
            markdown += "\n<details>\n<summary>Blood Pressure Samples (\(snapshot.vitals.bloodPressureSamples.count) readings)</summary>\n\n"
            markdown += "| Time | Systolic | Diastolic |\n|------|----------|-----------|\n"
            for sample in snapshot.vitals.bloodPressureSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.startDate)) | \(String(format: "%.1f", sample.systolic)) mmHg | \(String(format: "%.1f", sample.diastolic)) mmHg |\n"
            }
            markdown += "\n</details>\n"
        }

        if !snapshot.vitals.bloodOxygenSamples.isEmpty {
            markdown += "\n<details>\n<summary>Blood Oxygen Samples (\(snapshot.vitals.bloodOxygenSamples.count) readings)</summary>\n\n"
            markdown += "| Time | SpO2 |\n|------|------|\n"
            for sample in snapshot.vitals.bloodOxygenSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.timestamp)) | \(String(format: "%.1f", sample.value * 100))% |\n"
            }
            markdown += "\n</details>\n"
        }
        if !snapshot.vitals.bloodGlucoseSamples.isEmpty {
            markdown += "\n<details>\n<summary>Blood Glucose Samples (\(snapshot.vitals.bloodGlucoseSamples.count) readings)</summary>\n\n"
            markdown += "| Time | mg/dL |\n|------|-------|\n"
            for sample in snapshot.vitals.bloodGlucoseSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.timestamp)) | \(String(format: "%.1f", sample.value)) |\n"
            }
            markdown += "\n</details>\n"
        }
        if !snapshot.vitals.respiratoryRateSamples.isEmpty {
            markdown += "\n<details>\n<summary>Respiratory Rate Samples (\(snapshot.vitals.respiratoryRateSamples.count) readings)</summary>\n\n"
            markdown += "| Time | breaths/min |\n|------|-------------|\n"
            for sample in snapshot.vitals.respiratoryRateSamples {
                markdown += "| \(snapshot.formatCalendarTime(sample.timestamp)) | \(String(format: "%.1f", sample.value)) |\n"
            }
            markdown += "\n</details>\n"
        }
        if let v = snapshot.frontmatterMetrics["basal_body_temperature"] {
            markdown += "\(bullet) **Basal Body Temperature:** \(v)\n"
        }
        if let v = snapshot.frontmatterMetrics["wrist_temperature"] {
            markdown += "\(bullet) **Wrist Temperature:** \(v)\n"
        }
        if let v = snapshot.frontmatterMetrics["electrodermal_activity"] {
            markdown += "\(bullet) **Electrodermal Activity:** \(v)\n"
        }
        if let v = snapshot.frontmatterMetrics["forced_vital_capacity_l"] {
            markdown += "\(bullet) **Forced Vital Capacity:** \(v) L\n"
        }
        if let v = snapshot.frontmatterMetrics["fev1_l"] {
            markdown += "\(bullet) **FEV1:** \(v) L\n"
        }
        if let v = snapshot.frontmatterMetrics["peak_expiratory_flow"] {
            markdown += "\(bullet) **Peak Expiratory Flow:** \(v)\n"
        }
        if let v = snapshot.frontmatterMetrics["inhaler_usage"] {
            markdown += "\(bullet) **Inhaler Usage:** \(v)\n"
        }

        return markdown
    }

    private func bodyMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let weight = snapshot.body.weightKg {
            markdown += "\(bullet) **Weight:** \(snapshot.converter.formatWeight(weight))\n"
        }
        if let height = snapshot.body.heightMeters {
            markdown += "\(bullet) **Height:** \(snapshot.converter.formatHeight(height))\n"
        }
        if let bmi = snapshot.body.bmi {
            markdown += "\(bullet) **BMI:** \(String(format: "%.1f", bmi))\n"
        }
        if let bodyFat = snapshot.body.bodyFatRatio {
            markdown += "\(bullet) **Body Fat:** \(String(format: "%.1f", bodyFat * 100))%\n"
        }
        if let lean = snapshot.body.leanBodyMassKg {
            markdown += "\(bullet) **Lean Body Mass:** \(snapshot.converter.formatWeight(lean))\n"
        }
        if let waist = snapshot.body.waistCircumferenceMeters {
            markdown += "\(bullet) **Waist Circumference:** \(snapshot.converter.formatLength(waist))\n"
        }
        return markdown
    }

    private func nutritionMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let energy = snapshot.nutrition.dietaryEnergyKcal {
            markdown += "\(bullet) **Calories:** \(formatNumber(Int(energy))) kcal\n"
        }
        if let protein = snapshot.nutrition.proteinGrams {
            markdown += "\(bullet) **Protein:** \(String(format: "%.1f", protein)) g\n"
        }
        if let carbs = snapshot.nutrition.carbohydratesGrams {
            markdown += "\(bullet) **Carbohydrates:** \(String(format: "%.1f", carbs)) g\n"
        }
        if let fat = snapshot.nutrition.fatGrams {
            markdown += "\(bullet) **Fat:** \(String(format: "%.1f", fat)) g\n"
        }
        if let saturatedFat = snapshot.nutrition.saturatedFatGrams {
            markdown += "\(bullet) **Saturated Fat:** \(String(format: "%.1f", saturatedFat)) g\n"
        }
        if let fiber = snapshot.nutrition.fiberGrams {
            markdown += "\(bullet) **Fiber:** \(String(format: "%.1f", fiber)) g\n"
        }
        if let sugar = snapshot.nutrition.sugarGrams {
            markdown += "\(bullet) **Sugar:** \(String(format: "%.1f", sugar)) g\n"
        }
        if let sodium = snapshot.nutrition.sodiumMg {
            markdown += "\(bullet) **Sodium:** \(formatNumber(Int(sodium))) mg\n"
        }
        if let cholesterol = snapshot.nutrition.cholesterolMg {
            markdown += "\(bullet) **Cholesterol:** \(String(format: "%.1f", cholesterol)) mg\n"
        }
        if let water = snapshot.nutrition.waterLiters {
            markdown += "\(bullet) **Water:** \(snapshot.converter.formatVolume(water))\n"
        }
        if let caffeine = snapshot.nutrition.caffeineMg {
            markdown += "\(bullet) **Caffeine:** \(String(format: "%.1f", caffeine)) mg\n"
        }
        if let v = snapshot.frontmatterMetrics["monounsaturated_fat_g"] {
            markdown += "\(bullet) **Monounsaturated Fat:** \(v) g\n"
        }
        if let v = snapshot.frontmatterMetrics["polyunsaturated_fat_g"] {
            markdown += "\(bullet) **Polyunsaturated Fat:** \(v) g\n"
        }
        return markdown
    }

    private func mindfulnessMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String, template: MarkdownTemplateConfig) -> String {
        var markdown = ""

        if let minutes = snapshot.mindfulness.mindfulMinutes {
            markdown += "\(bullet) **Mindful Minutes:** \(Int(minutes)) min\n"
        }
        if let sessions = snapshot.mindfulness.mindfulSessions {
            markdown += "\(bullet) **Sessions:** \(sessions)\n"
        }

        let hasStateOfMindView = !snapshot.mindfulness.stateOfMindEntries.isEmpty ||
            !snapshot.mindfulness.dailyMoods.isEmpty ||
            !snapshot.mindfulness.momentaryEmotions.isEmpty ||
            snapshot.mindfulness.averageValence != nil
        if hasStateOfMindView {
            markdown += "\n"
        }

        if let avgValence = snapshot.mindfulness.averageValence,
           let valencePercent = snapshot.mindfulness.averageValencePercent {
            markdown += "\(bullet) **Average Mood:** \(valencePercent)% (\(valenceDescription(avgValence)))\n"
        }

        if !snapshot.mindfulness.dailyMoods.isEmpty {
            markdown += "\(bullet) **Daily Mood Entries:** \(snapshot.mindfulness.dailyMoods.count)"
            if let dailyAverage = snapshot.mindfulness.averageDailyMoodValence {
                let dailyPercent = Int(((dailyAverage + 1.0) / 2.0) * 100)
                markdown += " (\(dailyPercent)% average)"
            }
            markdown += "\n"
        }

        if !snapshot.mindfulness.momentaryEmotions.isEmpty {
            markdown += "\(bullet) **Momentary Emotions:** \(snapshot.mindfulness.momentaryEmotions.count)\n"
        }

        if !snapshot.mindfulness.stateOfMindEntries.isEmpty {
            markdown += "\(bullet) **State of Mind Entries:** \(snapshot.mindfulness.stateOfMindEntries.count)\n"
            if !snapshot.mindfulness.emotionLabels.isEmpty {
                markdown += "\(bullet) **Emotions/Moods:** \(snapshot.mindfulness.emotionLabels.joined(separator: ", "))\n"
            }

            if !snapshot.mindfulness.associations.isEmpty {
                markdown += "\(bullet) **Associated With:** \(snapshot.mindfulness.associations.joined(separator: ", "))\n"
            }

            if template.includeSummary && snapshot.mindfulness.stateOfMindEntries.count <= 5 {
                let subHeaderPrefix = String(repeating: "#", count: template.sectionHeaderLevel + 1)
                markdown += "\n\(subHeaderPrefix) Mood Entries\n\n"

                for entry in snapshot.mindfulness.stateOfMindEntries {
                    let timeStr = snapshot.formatCalendarTime(entry.timestamp)
                    let emoji = template.useEmoji ? entry.valenceEmoji + " " : ""
                    markdown += "\(bullet) **\(timeStr)** \(emoji)(\(entry.kind.rawValue)): \(entry.valencePercent)%"
                    if !entry.labels.isEmpty {
                        markdown += " — \(entry.labels.joined(separator: ", "))"
                    }
                    markdown += "\n"
                }
            }
        }

        return markdown
    }

    private func mobilityMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let speed = snapshot.mobility.walkingSpeedMps {
            markdown += "\(bullet) **Walking Speed:** \(snapshot.converter.formatSpeed(speed))\n"
        }
        if let stepLength = snapshot.mobility.walkingStepLengthMeters {
            markdown += "\(bullet) **Step Length:** \(snapshot.converter.formatLength(stepLength))\n"
        }
        if let doubleSupport = snapshot.mobility.walkingDoubleSupportRatio {
            markdown += "\(bullet) **Double Support:** \(String(format: "%.1f", doubleSupport * 100))%\n"
        }
        if let asymmetry = snapshot.mobility.walkingAsymmetryRatio {
            markdown += "\(bullet) **Walking Asymmetry:** \(String(format: "%.1f", asymmetry * 100))%\n"
        }
        if let ascent = snapshot.mobility.stairAscentSpeedMps {
            markdown += "\(bullet) **Stair Ascent Speed:** \(snapshot.converter.formatSpeed(ascent))\n"
        }
        if let descent = snapshot.mobility.stairDescentSpeedMps {
            markdown += "\(bullet) **Stair Descent Speed:** \(snapshot.converter.formatSpeed(descent))\n"
        }
        if let sixMin = snapshot.mobility.sixMinuteWalkDistanceMeters {
            markdown += "\(bullet) **6-Min Walk Distance:** \(snapshot.converter.formatDistance(sixMin))\n"
        }
        if let v = snapshot.frontmatterMetrics["walking_steadiness_percent"] {
            markdown += "\(bullet) **Walking Steadiness:** \(v)%\n"
        }
        if let v = snapshot.frontmatterMetrics["running_speed"] {
            markdown += "\(bullet) **Running Speed:** \(v)\n"
        }
        if let v = snapshot.frontmatterMetrics["running_stride_length_m"] {
            markdown += "\(bullet) **Running Stride Length:** \(v) m\n"
        }
        if let v = snapshot.frontmatterMetrics["running_ground_contact_ms"] {
            markdown += "\(bullet) **Running Ground Contact:** \(v) ms\n"
        }
        if let v = snapshot.frontmatterMetrics["running_vertical_oscillation_cm"] {
            markdown += "\(bullet) **Running Vertical Oscillation:** \(v) cm\n"
        }
        if let v = snapshot.frontmatterMetrics["running_power_w"] {
            markdown += "\(bullet) **Running Power:** \(v) W\n"
        }
        return markdown
    }

    private func hearingMetricsMarkdown(snapshot: ExportDataSnapshot, bullet: String) -> String {
        var markdown = ""
        if let headphone = snapshot.hearing.headphoneAudioLevelDb {
            markdown += "\(bullet) **Headphone Audio Level:** \(String(format: "%.1f", headphone)) dB\n"
        }
        if let environmental = snapshot.hearing.environmentalSoundLevelDb {
            markdown += "\(bullet) **Environmental Sound Level:** \(String(format: "%.1f", environmental)) dB\n"
        }
        return markdown
    }

    private func workoutsListMarkdown(snapshot: ExportDataSnapshot, bullet: String, template: MarkdownTemplateConfig) -> String {
        var markdown = ""
        let subHeaderPrefix = String(repeating: "#", count: template.sectionHeaderLevel + 1)
        let detailHeaderPrefix = String(repeating: "#", count: template.sectionHeaderLevel + 2)

        for (index, workout) in snapshot.workouts.enumerated() {
            markdown += "\n\(subHeaderPrefix) \(index + 1). \(workout.workoutTypeName)\n\n"
            markdown += "\(bullet) **Time:** \(snapshot.formatCalendarTime(workout.startTime))\n"
            if let isIndoor = workout.isIndoor {
                markdown += "\(bullet) **Location:** \(isIndoor ? "Indoor" : "Outdoor")\n"
            }
            markdown += "\(bullet) **Duration:** \(formatDurationShort(workout.duration))\n"
            if let distance = workout.distance, distance > 0 {
                markdown += "\(bullet) **Distance:** \(snapshot.converter.formatDistance(distance))\n"
                if let rate = workout.paceOrSpeed(using: snapshot.converter) {
                    markdown += "\(bullet) **\(rate.label):** \(rate.value)\n"
                }
            }
            if let calories = workout.calories, calories > 0 {
                markdown += "\(bullet) **Calories:** \(Int(calories)) kcal\n"
            }
            if let avgHR = workout.avgHeartRate {
                markdown += "\(bullet) **Avg Heart Rate:** \(Int(avgHR.rounded())) bpm\n"
            }
            if let maxHR = workout.maxHeartRate {
                markdown += "\(bullet) **Max Heart Rate:** \(Int(maxHR.rounded())) bpm\n"
            }
            if let minHR = workout.minHeartRate {
                markdown += "\(bullet) **Min Heart Rate:** \(Int(minHR.rounded())) bpm\n"
            }
            if let cadence = workout.avgRunningCadence {
                markdown += "\(bullet) **Avg Cadence:** \(Int(cadence.rounded())) spm\n"
            }
            if let stride = workout.avgStrideLength {
                markdown += "\(bullet) **Avg Stride Length:** \(String(format: "%.2f", stride)) m\n"
            }
            if let gct = workout.avgGroundContactTime {
                markdown += "\(bullet) **Avg Ground Contact:** \(Int(gct.rounded())) ms\n"
            }
            if let vertOsc = workout.avgVerticalOscillation {
                markdown += "\(bullet) **Avg Vertical Oscillation:** \(String(format: "%.1f", vertOsc)) cm\n"
            }
            if let cyclingCadence = workout.avgCyclingCadence {
                markdown += "\(bullet) **Avg Cadence:** \(Int(cyclingCadence.rounded())) rpm\n"
            }
            if let avgPow = workout.avgPower {
                markdown += "\(bullet) **Avg Power:** \(Int(avgPow.rounded())) W\n"
            }
            if let maxPow = workout.maxPower {
                markdown += "\(bullet) **Max Power:** \(Int(maxPow.rounded())) W\n"
            }
            if let effort = workout.effortScore {
                markdown += "\(bullet) **Effort Score:** \(formatEffortScore(effort))\n"
            }
            if let estimated = workout.estimatedEffortScore {
                markdown += "\(bullet) **Estimated Effort:** \(formatEffortScore(estimated))\n"
            }
            if let elevation = workout.elevationGainMeters {
                markdown += "\(bullet) **Elevation Gain:** \(formatElevation(elevation, converter: snapshot.converter))\n"
            }
            if let elevationLoss = workout.elevationLossMeters {
                markdown += "\(bullet) **Elevation Loss:** \(formatElevation(elevationLoss, converter: snapshot.converter))\n"
            }
            if !workout.route.isEmpty {
                markdown += "\(bullet) **GPS Route:** \(workout.route.count) points\n"
            }

            if template.includeWorkoutDetailsAndMetadata {
                markdown += workoutDetailsTableMarkdown(
                    for: workout,
                    converter: snapshot.converter,
                    headerPrefix: detailHeaderPrefix
                )
            }

            let zones = workout.heartRateZones()
            if !zones.isEmpty {
                let nonZeroZones = zones.filter { $0.seconds > 0 }
                if !nonZeroZones.isEmpty {
                    let summary = nonZeroZones
                        .map { "\($0.label) \($0.durationClock)" }
                        .joined(separator: " · ")
                    markdown += "\(bullet) **Heart Rate Zones:** \(summary)\n"
                }
                markdown += "\n\(bullet) **Heart Rate Zones:**\n\n"
                markdown += "| Zone | Label | Range | Time |\n"
                markdown += "|---|---|---|---|\n"
                for zone in zones {
                    let time = zone.seconds > 0 ? zone.durationClock : "—"
                    markdown += "| Zone \(zone.index) | \(zone.label) | \(zone.rangeDescription) bpm | \(time) |\n"
                }
            }
            if !workout.laps.isEmpty {
                markdown += "\n\(bullet) **Laps:**\n\n"
                markdown += intervalTableHeader(for: workout.workoutType)
                for (i, lap) in workout.laps.enumerated() {
                    let stats = intervalStats(for: workout, start: lap.startDate, end: lap.endDate)
                    markdown += intervalTableRow(
                        index: i + 1,
                        startDate: lap.startDate,
                        endDate: lap.endDate,
                        distanceMeters: lap.distanceMeters,
                        duration: lap.duration,
                        stats: stats,
                        fallbackAvgHeartRate: nil,
                        workoutType: workout.workoutType,
                        converter: snapshot.converter,
                        timeZone: snapshot.calendarTimeZone
                    )
                }
            }
            if !workout.splits.isEmpty {
                markdown += "\n\(bullet) **Splits:**\n\n"
                markdown += intervalTableHeader(for: workout.workoutType)
                for split in workout.splits {
                    let start = split.startDate
                    let end = split.startDate.addingTimeInterval(split.duration)
                    let stats = intervalStats(for: workout, start: start, end: end)
                    markdown += intervalTableRow(
                        index: split.index,
                        startDate: start,
                        endDate: end,
                        distanceMeters: split.distanceMeters,
                        duration: split.duration,
                        stats: stats,
                        fallbackAvgHeartRate: split.avgHeartRate,
                        workoutType: workout.workoutType,
                        converter: snapshot.converter,
                        timeZone: snapshot.calendarTimeZone
                    )
                }
            }
            markdown += sampleCountsTableMarkdown(
                for: workout,
                headerPrefix: detailHeaderPrefix
            )

            if template.includeWorkoutDetailsAndMetadata && !workout.metadata.isEmpty {
                markdown += "\n\(detailHeaderPrefix) Metadata\n\n"
                markdown += "| Key | Value |\n"
                markdown += "|---|---|\n"
                for (key, value) in workout.metadata.sorted(by: { $0.key < $1.key }) {
                    markdown += "| \(markdownTableCell(key)) | \(markdownTableCell(value)) |\n"
                }
                markdown += "\n"
            }
        }

        return markdown
    }

    private func workoutDetailsTableMarkdown(
        for workout: WorkoutData,
        converter: UnitConverter,
        headerPrefix: String
    ) -> String {
        var rows: [(String, String)] = [
            ("Source", "Health.md"),
            ("Activity Type", workout.workoutTypeName),
            ("Sport", workout.workoutSportName),
        ]
        if let healthKitActivityType = workout.healthKitActivityType {
            rows.append(("HealthKit Activity Type", healthKitActivityType))
        }
        if let rawValue = workout.healthKitActivityTypeRawValue {
            rows.append(("HealthKit Activity Type Raw Value", "\(rawValue)"))
        }
        rows.append(contentsOf: [
            ("Start", formatWorkoutDateTime(workout.startTime)),
            ("End", formatWorkoutDateTime(workout.endTime)),
            ("Duration", formatDurationClock(workout.duration)),
        ])

        if let isIndoor = workout.isIndoor {
            rows.append(("Location", isIndoor ? "Indoor" : "Outdoor"))
        }
        if let distance = workout.distance, distance > 0 {
            rows.append(("Distance", "\(converter.formatDistance(distance)) (\(String(format: "%.2f", distance / 1000.0)) km / \(String(format: "%.2f", distance / 1609.344)) mi)"))
            if let rate = formattedIntervalRate(for: workout.workoutType, meters: distance, duration: workout.duration, converter: converter) {
                rows.append((rate.label == "Speed" ? "Average Speed" : "Average Pace", rate.value))
            }
            rows.append(("Speed", "\(String(format: "%.1f", speedKmh(meters: distance, duration: workout.duration))) km/h / \(String(format: "%.1f", speedMph(meters: distance, duration: workout.duration))) mph"))
        }
        if let calories = workout.calories, calories > 0 {
            rows.append(("Calories", "\(Int(calories.rounded())) kcal"))
        }
        if let avgHR = workout.avgHeartRate {
            rows.append(("Avg Heart Rate", "\(Int(avgHR.rounded())) bpm"))
        }
        if let maxHR = workout.maxHeartRate {
            rows.append(("Max Heart Rate", "\(Int(maxHR.rounded())) bpm"))
        }
        if let minHR = workout.minHeartRate {
            rows.append(("Min Heart Rate", "\(Int(minHR.rounded())) bpm"))
        }
        if let cadence = workout.avgRunningCadence {
            rows.append(("Avg Running Cadence", "\(Int(cadence.rounded())) spm"))
        }
        if let stride = workout.avgStrideLength {
            rows.append(("Avg Stride Length", "\(String(format: "%.2f", stride)) m"))
        }
        if let groundContact = workout.avgGroundContactTime {
            rows.append(("Avg Ground Contact", "\(Int(groundContact.rounded())) ms"))
        }
        if let verticalOscillation = workout.avgVerticalOscillation {
            rows.append(("Avg Vertical Oscillation", "\(String(format: "%.1f", verticalOscillation)) cm"))
        }
        if let cadence = workout.avgCyclingCadence {
            rows.append(("Avg Cycling Cadence", "\(Int(cadence.rounded())) rpm"))
        }
        if let avgPower = workout.avgPower {
            rows.append(("Avg Power", "\(Int(avgPower.rounded())) W"))
        }
        if let maxPower = workout.maxPower {
            rows.append(("Max Power", "\(Int(maxPower.rounded())) W"))
        }
        if let effort = workout.effortScore {
            rows.append(("Effort Score", formatEffortScore(effort)))
        }
        if let estimated = workout.estimatedEffortScore {
            rows.append(("Estimated Effort", formatEffortScore(estimated)))
        }
        if let elevation = workout.elevationGainMeters {
            rows.append(("Elevation Gain", formatElevation(elevation, converter: converter)))
        }
        if let elevationLoss = workout.elevationLossMeters {
            rows.append(("Elevation Loss", formatElevation(elevationLoss, converter: converter)))
        }
        if !workout.route.isEmpty {
            rows.append(("GPS Route Points", "\(workout.route.count)"))
        }
        if !workout.laps.isEmpty {
            rows.append(("Laps", "\(workout.laps.count)"))
        }
        if !workout.splits.isEmpty {
            rows.append(("Splits", "\(workout.splits.count)"))
        }

        guard !rows.isEmpty else { return "" }
        var markdown = "\n\(headerPrefix) Details\n\n"
        markdown += "| Field | Value |\n"
        markdown += "|---|---|\n"
        for row in rows {
            markdown += "| \(markdownTableCell(row.0)) | \(markdownTableCell(row.1)) |\n"
        }
        return markdown + "\n"
    }

    private func sampleCountsTableMarkdown(for workout: WorkoutData, headerPrefix: String) -> String {
        let series = workout.timeSeries
        let rows: [(String, Int)] = [
            ("Heart Rate",            series.heartRate.count),
            ("Speed",                 series.speed.count),
            ("Power",                 series.power.count),
            ("Cadence",               series.cadence.count),
            ("Stride Length",         series.strideLength.count),
            ("Ground Contact",        series.groundContactTime.count),
            ("Vertical Oscillation",  series.verticalOscillation.count),
            ("Altitude",              series.altitude.count),
        ].filter { $0.1 > 0 }

        guard !rows.isEmpty else { return "" }
        var markdown = "\n\(headerPrefix) Samples\n\n"
        markdown += "| Metric | Samples |\n"
        markdown += "|---|---:|\n"
        for (label, count) in rows {
            markdown += "| \(markdownTableCell(label)) | \(count) |\n"
        }
        return markdown + "\n"
    }

    private func markdownTableCell(_ value: String) -> String {
        let normalizedNewlines = value
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var escaped = ""
        escaped.reserveCapacity(normalizedNewlines.count)

        for scalar in normalizedNewlines.unicodeScalars {
            switch scalar.value {
            case 0x0A:
                escaped += "<br>"
            case 0x3C:
                escaped += "&lt;"
            case 0x3E:
                escaped += "&gt;"
            case 0x7C:
                escaped += "\\|"
            case 0x00...0x08, 0x0B...0x0C, 0x0E...0x1F, 0x7F...0x9F, 0x2028, 0x2029:
                escaped += String(format: "\\u%04X", scalar.value)
            default:
                escaped.unicodeScalars.append(scalar)
            }
        }

        return escaped
    }

    private struct WorkoutIntervalStats {
        let avgHeartRate: Double?
        let maxHeartRate: Double?
        let avgPower: Double?
        let avgCadence: Double?
    }

    private func intervalTableHeader(for workoutType: WorkoutType) -> String {
        let rateLabel: String
        switch workoutType {
        case .cycling, .skatingSports, .snowSports, .waterSports:
            rateLabel = "Rate"
        default:
            rateLabel = "Pace"
        }
        return "| # | Start | End | Distance | Time | \(rateLabel) | Speed | Avg HR | Max HR | Avg Power | Avg Cadence |\n|---|---|---|---|---|---|---|---|---|---|---|\n"
    }

    private func intervalTableRow(
        index: Int,
        startDate: Date,
        endDate: Date,
        distanceMeters: Double?,
        duration: TimeInterval,
        stats: WorkoutIntervalStats,
        fallbackAvgHeartRate: Double?,
        workoutType: WorkoutType,
        converter: UnitConverter,
        timeZone: TimeZone
    ) -> String {
        let distance = distanceMeters.map { converter.formatDistance($0) } ?? "—"
        let rate: String
        let speed: String
        if let meters = distanceMeters {
            rate = formattedIntervalRate(for: workoutType, meters: meters, duration: duration, converter: converter)?.value ?? "—"
            speed = "\(String(format: "%.1f", speedKmh(meters: meters, duration: duration))) km/h / \(String(format: "%.1f", speedMph(meters: meters, duration: duration))) mph"
        } else {
            rate = "—"
            speed = "—"
        }

        let avgHR = (fallbackAvgHeartRate ?? stats.avgHeartRate).map { "\(Int($0.rounded())) bpm" } ?? "—"
        let maxHR = stats.maxHeartRate.map { "\(Int($0.rounded())) bpm" } ?? "—"
        let power = stats.avgPower.map { "\(Int($0.rounded())) W" } ?? "—"
        let cadence = stats.avgCadence.map { "\(Int($0.rounded())) \(cadenceUnit(for: workoutType))" } ?? "—"

        let cells = [
            "\(index)",
            formatWorkoutClock(startDate, timeZone: timeZone),
            formatWorkoutClock(endDate, timeZone: timeZone),
            distance,
            formatLapTime(duration),
            rate,
            speed,
            avgHR,
            maxHR,
            power,
            cadence
        ]
        return "| \(cells.map(markdownTableCell).joined(separator: " | ")) |\n"
    }

    private func intervalStats(for workout: WorkoutData, start: Date, end: Date) -> WorkoutIntervalStats {
        WorkoutIntervalStats(
            avgHeartRate: averageSampleValue(workout.timeSeries.heartRate, start: start, end: end),
            maxHeartRate: maxSampleValue(workout.timeSeries.heartRate, start: start, end: end),
            avgPower: averageSampleValue(workout.timeSeries.power, start: start, end: end),
            avgCadence: averageSampleValue(workout.timeSeries.cadence, start: start, end: end)
        )
    }

    private func averageSampleValue(_ samples: [TimeSeriesSample], start: Date, end: Date) -> Double? {
        let values = samples
            .filter { $0.timestamp >= start && $0.timestamp < end }
            .map(\.value)
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    private func maxSampleValue(_ samples: [TimeSeriesSample], start: Date, end: Date) -> Double? {
        samples
            .filter { $0.timestamp >= start && $0.timestamp < end }
            .map(\.value)
            .max()
    }

    private func formattedIntervalRate(
        for workoutType: WorkoutType,
        meters: Double,
        duration: TimeInterval,
        converter: UnitConverter
    ) -> (label: String, value: String)? {
        switch workoutType {
        case .swimming:
            guard let value = converter.formatSwimPace(meters: meters, duration: duration) else { return nil }
            return ("Pace", value)
        case .cycling, .skatingSports, .snowSports, .waterSports:
            guard let value = converter.formatSpeed(meters: meters, duration: duration) else { return nil }
            return ("Speed", value)
        default:
            guard let value = converter.formatPace(meters: meters, duration: duration) else { return nil }
            return ("Pace", value)
        }
    }

    private func cadenceUnit(for workoutType: WorkoutType) -> String {
        workoutType == .cycling ? "rpm" : "spm"
    }

    private func speedKmh(meters: Double, duration: TimeInterval) -> Double {
        guard meters > 0, duration > 0 else { return 0 }
        return (meters / 1000.0) / (duration / 3600.0)
    }

    private func speedMph(meters: Double, duration: TimeInterval) -> Double {
        guard meters > 0, duration > 0 else { return 0 }
        return (meters / 1609.344) / (duration / 3600.0)
    }

    private func formatWorkoutClock(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "HH:mm:ss"
        formatter.timeZone = timeZone
        return formatter.string(from: date)
    }

    private func formatWorkoutDateTime(_ date: Date) -> String {
        ExportDateFormatting.utcTimestamp(date)
    }

    private func formatDurationClock(_ seconds: TimeInterval) -> String {
        WorkoutHeartRateZone.clockDuration(seconds)
    }

    /// Renders a lap/split duration as "M:SS" (e.g. 360s → "6:00") for table cells.
    private func formatLapTime(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    /// Effort scores are on Apple's 1–10 scale; whole numbers print without a decimal.
    private func formatEffortScore(_ value: Double) -> String {
        String(format: "%g", (value * 10).rounded() / 10)
    }

    /// Renders an elevation in meters to a string in the user's preferred unit
    /// without converting to km/mi. e.g. 152 m → "152 m" / "499 ft".
    private func formatElevation(_ meters: Double, converter: UnitConverter) -> String {
        switch converter.preference {
        case .metric:
            return "\(Int(meters.rounded())) m"
        case .imperial:
            return "\(Int((meters * 3.28084).rounded())) ft"
        }
    }

    private func applyConditionalSection(in template: String, section: String, include: Bool) -> String {
        let escaped = NSRegularExpression.escapedPattern(for: section)
        let pattern = "\\{\\{#\(escaped)\\}\\}([\\s\\S]*?)\\{\\{/\(escaped)\\}\\}"

        guard let regex = try? NSRegularExpression(pattern: pattern, options: []) else {
            return template
        }

        var output = template
        let range = NSRange(output.startIndex..<output.endIndex, in: output)
        let matches = regex.matches(in: output, options: [], range: range)

        for match in matches.reversed() {
            guard let fullRange = Range(match.range, in: output) else { continue }

            if include, let innerRange = Range(match.range(at: 1), in: output) {
                let inner = String(output[innerRange])
                output.replaceSubrange(fullRange, with: inner)
            } else {
                output.replaceSubrange(fullRange, with: "")
            }
        }

        return output
    }
}
