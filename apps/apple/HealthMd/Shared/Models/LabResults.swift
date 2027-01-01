import CryptoKit
import Foundation

/// One lab result read out of a FHIR lab record: what a clinic receives and the report shows. The raw
/// record names the patient, clinicians and record numbers; none of that can be represented here.
nonisolated struct LabResult: Encodable, Equatable, Sendable {
    struct Range: Encodable, Equatable, Sendable {
        var low: Double?
        var high: Double?
    }

    let id: String
    let status: String
    /// As the lab wrote it: a date, or a date and time with an offset.
    let collected: String
    var name: String?
    var loinc: String?
    var value: Double?
    var comparator: String?
    var unit: String?
    var text: String?
    /// True when the record holds something the phone will not repeat, usually free text.
    var valueOmitted: Bool?
    var referenceRange: Range?
    var flag: String?

    /// The lab took this result back; it carries no value.
    var isWithdrawn: Bool { status == "entered-in-error" }

    enum CodingKeys: String, CodingKey {
        case id, status, collected, name, loinc, value, comparator, unit, text, flag
        case valueOmitted = "value_omitted"
        case referenceRange = "reference_range"
    }
}

/// Reads lab results out of FHIR records. `packages/contracts/clinic-sponsorship/v1/lab-results.mjs` is the
/// reference and `lab-results-fixtures.json` the shared cases; change them first.
nonisolated enum LabResults {
    static let metricID = "clinical_lab_result_records"
    static let messageType = "clinic-lab-results.v1"
    static let windowDays = 90
    static let maxResults = 2000

    struct Record: Equatable, Sendable {
        /// The FHIR source URL, or "". It only feeds the hash.
        let source: String
        let json: Data
    }

    struct Window: Encodable, Equatable, Sendable {
        let start: String
        let end: String
    }

    struct Normalized: Equatable, Sendable {
        let window: Window
        let results: [LabResult]
        let truncated: Bool
    }

    struct Message: Encodable, Equatable, Sendable {
        let type = "healthmd.clinic_lab_results"
        let version = 1
        let exportedAt: String
        let source = "ios"
        let window: Window
        let results: [LabResult]
        let truncated: Bool

        enum CodingKeys: String, CodingKey {
            case type, version, source, window, results, truncated
            case exportedAt = "exported_at"
        }

        init(_ normalized: Normalized, exportedAt: Date) {
            self.exportedAt = exportedAt.formatted(.iso8601)
            window = normalized.window
            results = normalized.results
            truncated = normalized.truncated
        }

        func encoded() throws -> Data {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            return try encoder.encode(self)
        }
    }

    /// The window every clinic message carries: 90 days ending `today`.
    static func normalize(_ records: [Record], today: String, timeZone: TimeZone) -> Normalized {
        let start = epochDay(today).map { dayText($0 - (windowDays - 1)) } ?? today
        return normalize(records, window: Window(start: start, end: today), timeZone: timeZone, limit: maxResults)
    }

    /// Both window days are included. `limit` keeps the newest results.
    static func normalize(_ records: [Record], window: Window, timeZone: TimeZone, limit: Int = .max) -> Normalized {
        var results: [String: (result: LabResult, milliseconds: Int64)] = [:]
        for record in records {
            guard let resource = (try? JSONSerialization.jsonObject(with: record.json, options: .fragmentsAllowed))
                    as? [String: Any],
                  resource["resourceType"] as? String == "Observation",
                  let resourceID = resource["id"] as? String, label(resourceID, 200) != nil,
                  let status = resource["status"] as? String else { continue }
            let withdrawn = status == "entered-in-error"
            guard withdrawn || sentStatuses.contains(status) else { continue }
            let candidates = [resource["effectiveDateTime"], (resource["effectivePeriod"] as? [String: Any])?["start"],
                              resource["issued"]]
            guard let collected = candidates.lazy.compactMap({ $0 as? String }).first(where: { matches(dateForm, $0) }),
                  let milliseconds = milliseconds(collected) else { continue }
            let day = day(collected, milliseconds: milliseconds, timeZone: timeZone)
            guard day >= window.start, day <= window.end else { continue }

            func add(_ item: [String: Any], suffix: String) {
                let id = hash("healthmd-lab-result-v1\n\(record.source)\n\(resourceID)\(suffix)")
                var result = LabResult(id: id, status: status, collected: collected)
                if !withdrawn {
                    guard let test = test(item["code"]), apply(valueOf: item, to: &result) else { return }
                    result.name = test.name
                    result.loinc = test.loinc
                    result.referenceRange = range(item)
                    result.flag = flag(item)
                }
                results[id] = (result, milliseconds)
            }
            add(resource, suffix: "")
            for (index, component) in list(resource["component"]).enumerated() {
                if let component = component as? [String: Any] { add(component, suffix: "#\(index)") }
            }
        }
        let sorted = results.values
            .sorted { $0.milliseconds != $1.milliseconds ? $0.milliseconds > $1.milliseconds : $0.result.id < $1.result.id }
            .map(\.result)
        return Normalized(window: window, results: Array(sorted.prefix(limit)), truncated: sorted.count > limit)
    }

    /// "2026-12-30" for an instant in the patient's time zone.
    static func day(_ date: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// The day a result was collected in the patient's time zone; a date alone stays that date.
    static func day(collected: String, timeZone: TimeZone) -> String? {
        milliseconds(collected).map { day(collected, milliseconds: $0, timeZone: timeZone) }
    }

    // MARK: - Fields

    private static let sentStatuses: Set<String> = ["final", "amended", "corrected", "preliminary"]
    private static let flags: Set<String> =
        ["H", "L", "HH", "LL", "HU", "LU", "N", "A", "AA", "POS", "NEG", "IND", "DET", "ND", "R", "NR", "WR"]
    private static let comparators: Set<String> = ["<", "<=", ">=", ">"]
    /// Free text can name people, so only a number or one of these words is ever kept from it.
    private static let words: Set<String> = [
        "negative", "positive", "detected", "not detected", "reactive", "non-reactive", "nonreactive", "non reactive",
        "normal", "abnormal", "trace", "none", "none seen", "absent", "present", "indeterminate", "equivocal",
        "small", "moderate", "large",
    ]

    private static func test(_ code: Any?) -> (name: String, loinc: String?)? {
        guard let code = code as? [String: Any] else { return nil }
        let codings = list(code["coding"]).compactMap { $0 as? [String: Any] }
        let loinc = codings.first {
            $0["system"] as? String == "http://loinc.org" && matches(loincForm, $0["code"] as? String ?? "")
        }
        guard let name = label(loinc?["display"], 200) ?? codings.lazy.compactMap({ label($0["display"], 200) }).first
                ?? label(code["text"], 200) else { return nil }
        return (name, loinc?["code"] as? String)
    }

    /// False when the item has no value at all.
    private static func apply(valueOf item: [String: Any], to result: inout LabResult) -> Bool {
        if let quantity = item["valueQuantity"] as? [String: Any], let value = number(quantity["value"]) {
            result.value = value
            result.comparator = (quantity["comparator"] as? String).flatMap { comparators.contains($0) ? $0 : nil }
            result.unit = label(quantity["unit"], 40) ?? label(quantity["code"], 40)
        } else if let concept = item["valueCodeableConcept"] as? [String: Any] {
            let coded = list(concept["coding"]).lazy.compactMap { $0 as? [String: Any] }
                .filter { label($0["system"], 500) != nil && label($0["code"], 100) != nil }
                .compactMap { label($0["display"], 100) }.first
            if let coded { result.text = coded } else { applyWords(concept["text"], to: &result) }
        } else if let text = item["valueString"] as? String {
            applyWords(text, to: &result)
        } else if let value = number(item["valueInteger"]) {
            result.value = value
        } else if item.keys.contains(where: { matches(valueKey, $0) }) {
            result.valueOmitted = true
        } else {
            return false
        }
        return true
    }

    private static func applyWords(_ value: Any?, to result: inout LabResult) {
        let text = trimmed(value as? String ?? "")
        if let match = numberForm.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
           let digits = Range(match.range(at: 2), in: text), let value = Double(text[digits]) {
            result.value = value
            result.comparator = Range(match.range(at: 1), in: text).map { String(text[$0]) }
        } else if words.contains(text.lowercased()) {
            result.text = text.lowercased()
        } else {
            result.valueOmitted = true
        }
    }

    private static func range(_ item: [String: Any]) -> LabResult.Range? {
        let first = list(item["referenceRange"]).lazy.compactMap { $0 as? [String: Any] }.first
        let low = number((first?["low"] as? [String: Any])?["value"])
        let high = number((first?["high"] as? [String: Any])?["value"])
        return low == nil && high == nil ? nil : LabResult.Range(low: low, high: high)
    }

    /// R4 sends a list of concepts, DSTU2 a single one.
    private static func flag(_ item: [String: Any]) -> String? {
        let concepts = item["interpretation"] as? [Any] ?? [item["interpretation"] as Any]
        return concepts.lazy.compactMap { $0 as? [String: Any] }.flatMap { list($0["coding"]) }
            .compactMap { ($0 as? [String: Any])?["code"] as? String }.first(where: flags.contains)
    }

    // MARK: - JSON helpers, matching the reference's JavaScript

    private static let dateForm = form(#"\A[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:[0-9]{2}))?\z"#)
    private static let numberForm = form(#"\A(<=|>=|<|>)?[\s\x{FEFF}]*(-?[0-9]{1,12}(?:\.[0-9]{1,8})?)\z"#)
    private static let loincForm = form(#"\A[0-9]{1,7}-[0-9]\z"#)
    private static let valueKey = form(#"\Avalue[A-Z]"#)

    /// What JavaScript's `trim` removes.
    private static let space = CharacterSet(charactersIn:
        "\u{9}\u{A}\u{B}\u{C}\u{D} \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}")
        .union(CharacterSet(charactersIn: "\u{2000}"..."\u{200A}"))

    private static func form(_ pattern: String) -> NSRegularExpression {
        // Fixed patterns, covered by the fixture tests.
        try! NSRegularExpression(pattern: pattern)
    }

    private static func matches(_ form: NSRegularExpression, _ text: String) -> Bool {
        form.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    private static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: space) }
    private static func list(_ value: Any?) -> [Any] { value as? [Any] ?? [] }

    private static func label(_ value: Any?, _ limit: Int) -> String? {
        let text = trimmed(value as? String ?? "")
        guard !text.isEmpty, text.utf16.count <= limit,
              !text.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else { return nil }
        return text
    }

    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite else { return nil }
        return number.doubleValue
    }

    private static func hash(_ text: String) -> String {
        String(Data(SHA256.hash(data: Data(text.utf8))).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").prefix(22))
    }

    // MARK: - Dates

    private static func day(_ collected: String, milliseconds: Int64, timeZone: TimeZone) -> String {
        collected.count == 10 ? collected
            : day(Date(timeIntervalSince1970: Double(milliseconds) / 1_000), timeZone: timeZone)
    }

    /// `Date.parse` for the accepted form: nil for a date that can't exist, except that a day up to
    /// 31 rolls into the next month, as it does there.
    private static func milliseconds(_ text: String) -> Int64? {
        let parts = Array(text.utf8)
        func digits(_ from: Int, _ count: Int) -> Int { parts[from..<from + count].reduce(0) { $0 * 10 + Int($1) - 48 } }
        guard matches(dateForm, text), let days = epochDay(text) else { return nil }
        guard parts.count > 10 else { return Int64(days) * 86_400_000 }
        let hour = digits(11, 2), minute = digits(14, 2), second = digits(17, 2)
        var index = 19, fraction = 0
        if parts[index] == UInt8(ascii: ".") {
            index += 1
            var scale = 100
            while (48...57).contains(parts[index]) {
                fraction += Int(parts[index] - 48) * scale
                scale /= 10
                index += 1
            }
        }
        guard minute < 60, second < 60, hour < 24 || (hour == 24 && minute + second + fraction == 0) else { return nil }
        var offset = 0
        if parts[index] != UInt8(ascii: "Z") {
            let hours = digits(index + 1, 2), minutes = digits(index + 4, 2)
            guard hours < 24, minutes < 60 else { return nil }
            offset = (hours * 60 + minutes) * (parts[index] == UInt8(ascii: "-") ? -1 : 1)
        }
        let seconds = days * 86_400 + hour * 3_600 + (minute - offset) * 60 + second
        return Int64(seconds) * 1_000 + Int64(fraction)
    }

    /// Days since 1970-01-01 for the date a text starts with.
    private static func epochDay(_ text: String) -> Int? {
        let parts = text.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]), (1...31).contains(parts[2]) else { return nil }
        let year = parts[1] <= 2 ? parts[0] - 1 : parts[0]
        let era = (year >= 0 ? year : year - 399) / 400
        let yearOfEra = year - era * 400
        let dayOfYear = (153 * (parts[1] + (parts[1] > 2 ? -3 : 9)) + 2) / 5 + parts[2] - 1
        return era * 146_097 + yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear - 719_468
    }

    private static func dayText(_ epochDay: Int) -> String {
        day(Date(timeIntervalSince1970: Double(epochDay) * 86_400), timeZone: TimeZone(secondsFromGMT: 0)!)
    }
}
