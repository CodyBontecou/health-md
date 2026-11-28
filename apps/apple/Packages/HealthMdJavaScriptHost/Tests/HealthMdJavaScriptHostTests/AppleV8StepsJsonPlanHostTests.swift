import CryptoKit
import Foundation
import JavaScriptCore
import Testing
import os
@testable import HealthMdJavaScriptHost

private enum AppleV8PlanHostFailure: Error, Equatable {
    case invalidBundle
    case requestTooLarge
    case resultTooLarge
    case promiseRejected
    case pendingPromise
    case invalidResponse
    case invalidHashExchange
    case corruptHashRejected(exchange: Int)
    case cancelledAtHash(exchange: Int)
}

private func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private enum AppleV8HashCustodyProbe {
    case corruptDigest(exchange: Int)
    case interleavedExecution
    case cancelOutstandingHash(exchange: Int)
    case staleHashCompletion(token: Int)
}

private enum AppleV8PlanTestRoute {
    case json
    case fallbackV8Bases
    case savedV8BasesOverwrite
    case savedV8AllFourUTCDateOverwrite
    case jsonAndMarkdown
    case historicalV7Json
    case wakeDateV11Range
    case wakeDateV11RangeCsv
    case wakeDateV11RangeMarkdown
    case wakeDateV11RangeBases
    case wakeDateV11RangeCombined
    case wakeDateV11FullPlan
    case wakeDateV11FRangeJson
    case wakeDateV11FDailyJson
    case wakeDateV11FFullJson
    case wakeDateV11FSleepSemantics
    case wakeDateV11SleepRangeSession
    case wakeDateV11DailyJson
    case wakeDateV11DailyCsv
    case wakeDateV11DailyMarkdown
    case wakeDateV11DailyBases
    case historicalV7JsonMarkdown
    case wakeDateV11Workout
    case historicalV7WeeklySteps
    case historicalV7Csv
    case historicalV7FourFormats
    case historicalV7StructuralFourFormats
    case maintainedV7StepsJson
    case maintainedV7StepsJsonRange

    var global: String {
        switch self {
        case .json: "HealthMdAppleV8StepsJsonPlanHost"
        case .fallbackV8Bases: "HealthMdAppleV8FallbackBasesPlanHost"
        case .savedV8BasesOverwrite: "HealthMdAppleV8SavedBasesOverwritePlanHost"
        case .savedV8AllFourUTCDateOverwrite: "HealthMdAppleV8SavedAllFourOverwriteUTCDateProbe"
        case .jsonAndMarkdown: "HealthMdAppleV8StepsJsonMarkdownPlanHost"
        case .historicalV7Json: "HealthMdAppleV7HistoricalJsonPlanHost"
        case .wakeDateV11Range: "HealthMdAppleV11SleepRangeJsonPlanHost"
        case .wakeDateV11RangeCsv: "HealthMdAppleV11SleepRangeCsvPlanHost"
        case .wakeDateV11RangeMarkdown: "HealthMdAppleV11SleepRangeMarkdownPlanHost"
        case .wakeDateV11RangeBases: "HealthMdAppleV11SleepRangeBasesPlanHost"
        case .wakeDateV11RangeCombined: "HealthMdAppleV11SleepRangeCombinedPlanHost"
        case .wakeDateV11FullPlan: "HealthMdAppleV11SleepFullPlanHost"
        case .wakeDateV11FRangeJson: "HealthMdAppleV11FRangeJsonShadowHost"
        case .wakeDateV11FDailyJson: "HealthMdAppleV11FDailyJsonShadowHost"
        case .wakeDateV11FFullJson: "HealthMdAppleV11FFullJsonShadowHost"
        case .wakeDateV11FSleepSemantics: "HealthMdAppleV11FSleepSemanticsHost"
        case .wakeDateV11SleepRangeSession: "HealthMdAppleV11SleepRangeSessionHost"
        case .wakeDateV11DailyJson: "HealthMdAppleV11SleepDailyJsonPlanHost"
        case .wakeDateV11DailyCsv: "HealthMdAppleV11SleepDailyCsvPlanHost"
        case .wakeDateV11DailyMarkdown: "HealthMdAppleV11SleepDailyMarkdownPlanHost"
        case .wakeDateV11DailyBases: "HealthMdAppleV11SleepDailyBasesPlanHost"
        case .historicalV7JsonMarkdown: "HealthMdAppleV7HistoricalJsonMarkdownPlanHost"
        case .wakeDateV11Workout: "HealthMdAppleV11WorkoutRangeSemanticsHost"
        case .historicalV7WeeklySteps: "HealthMdAppleV7WeeklyStepsPlanHost"
        case .historicalV7Csv: "HealthMdAppleV7HistoricalCsvPlanHost"
        case .historicalV7FourFormats: "HealthMdAppleV7HistoricalFourFormatPlanHost"
        case .historicalV7StructuralFourFormats: "HealthMdAppleV7HistoricalStructuralFourFormatPlanHost"
        case .maintainedV7StepsJson: "HealthMdAppleV7MaintainedStepsJsonPlanHost"
        case .maintainedV7StepsJsonRange: "HealthMdAppleV7MaintainedStepsJsonRangePlanHost"
        }
    }

    var rejectionMessage: String {
        switch self {
        case .json: "apple_daily_plan_request_rejected"
        case .fallbackV8Bases: "apple_v8_fallback_bases_request_rejected"
        case .savedV8BasesOverwrite: "apple_v8_saved_bases_overwrite_request_rejected"
        case .savedV8AllFourUTCDateOverwrite: "apple_v8_date_probe_request_rejected"
        case .jsonAndMarkdown: "apple_daily_mixed_plan_request_rejected"
        case .historicalV7Json: "apple_historical_json_request_rejected"
        case .wakeDateV11Range: "apple_v11_range_json_request_rejected"
        case .wakeDateV11RangeCsv: "apple_v11_range_csv_request_rejected"
        case .wakeDateV11RangeMarkdown: "apple_v11_range_markdown_request_rejected"
        case .wakeDateV11RangeBases: "apple_v11_range_bases_request_rejected"
        case .wakeDateV11RangeCombined: "apple_v11_range_combined_request_rejected"
        case .wakeDateV11FullPlan: "apple_v11_full_plan_request_rejected"
        case .wakeDateV11FRangeJson: "apple_v11_f_range_json_request_rejected"
        case .wakeDateV11FDailyJson: "apple_v11_f_daily_json_request_rejected"
        case .wakeDateV11FFullJson: "apple_v11_f_full_json_request_rejected"
        case .wakeDateV11FSleepSemantics: "apple_v11_f_sleep_semantics_request_rejected"
        case .wakeDateV11SleepRangeSession: "apple_v11_sleep_range_session_request_rejected"
        case .wakeDateV11DailyJson: "apple_v11_daily_json_request_rejected"
        case .wakeDateV11DailyCsv: "apple_v11_daily_csv_request_rejected"
        case .wakeDateV11DailyMarkdown: "apple_v11_daily_markdown_request_rejected"
        case .wakeDateV11DailyBases: "apple_v11_daily_bases_request_rejected"
        case .historicalV7JsonMarkdown: "apple_v7_mixed_json_markdown_request_rejected"
        case .wakeDateV11Workout: "apple_v11_workout_range_request_rejected"
        case .historicalV7WeeklySteps: "apple_v7_weekly_steps_request_rejected"
        case .historicalV7Csv: "apple_v7_historical_csv_request_rejected"
        case .historicalV7FourFormats: "apple_v7_historical_four_format_request_rejected"
        case .historicalV7StructuralFourFormats: "apple_v7_historical_structural_four_format_request_rejected"
        case .maintainedV7StepsJson: "apple_v7_maintained_steps_json_request_rejected"
        case .maintainedV7StepsJsonRange: "apple_v7_maintained_steps_json_range_request_rejected"
        }
    }

    var forbiddenGlobals: [String] {
        [Self.json, .fallbackV8Bases, .savedV8BasesOverwrite, .savedV8AllFourUTCDateOverwrite, .jsonAndMarkdown, .historicalV7Json, .wakeDateV11Range, .wakeDateV11RangeCsv, .wakeDateV11RangeMarkdown, .wakeDateV11RangeBases, .wakeDateV11RangeCombined, .wakeDateV11FullPlan, .wakeDateV11FRangeJson, .wakeDateV11FDailyJson, .wakeDateV11FFullJson, .wakeDateV11FSleepSemantics, .wakeDateV11SleepRangeSession, .wakeDateV11DailyJson, .wakeDateV11DailyCsv, .wakeDateV11DailyMarkdown, .wakeDateV11DailyBases, .historicalV7JsonMarkdown, .wakeDateV11Workout, .historicalV7WeeklySteps, .historicalV7Csv, .historicalV7FourFormats, .historicalV7StructuralFourFormats, .maintainedV7StepsJson, .maintainedV7StepsJsonRange].filter { $0 != self }.map(\.global)
    }

    var supportsHashCancellation: Bool {
        self == .wakeDateV11RangeCombined || self == .wakeDateV11FullPlan || self == .wakeDateV11FRangeJson || self == .wakeDateV11FDailyJson || self == .wakeDateV11FFullJson || self == .wakeDateV11FSleepSemantics || self == .savedV8AllFourUTCDateOverwrite
    }
    var cancellationMessage: String {
        if self == .savedV8AllFourUTCDateOverwrite { return "apple_v8_date_probe_cancelled" }
        if self == .wakeDateV11FSleepSemantics { return "apple_v11_f_sleep_semantics_cancelled" }
        if self == .wakeDateV11FFullJson { return "apple_v11_f_full_json_cancelled" }
        if self == .wakeDateV11FDailyJson { return "apple_v11_f_daily_json_cancelled" }
        if self == .wakeDateV11FRangeJson { return "apple_v11_f_range_json_cancelled" }
        return self == .wakeDateV11FullPlan ? "apple_v11_full_plan_cancelled" : "apple_v11_range_combined_cancelled"
    }
    var maximumPromiseTurns: Int {
        if self == .wakeDateV11FSleepSemantics { return 64 }
        if self == .wakeDateV11FFullJson { return 64 }
        return self == .wakeDateV11FullPlan ? 96 : 32
    }
    var usesTokenizedHashes: Bool {
        supportsHashCancellation || self == .wakeDateV11DailyJson || self == .wakeDateV11DailyCsv ||
            self == .wakeDateV11DailyMarkdown || self == .wakeDateV11DailyBases
    }

    var hashCount: Int {
        if self == .wakeDateV11FSleepSemantics { return 11 }
        if self == .wakeDateV11FFullJson { return 11 }
        if self == .wakeDateV11FDailyJson { return 6 }
        if self == .wakeDateV11FRangeJson { return 5 }
        if self == .wakeDateV11FullPlan { return 24 }
        if supportsHashCancellation || self == .historicalV7FourFormats ||
            self == .historicalV7StructuralFourFormats { return 8 }
        if self == .wakeDateV11Workout || self == .wakeDateV11SleepRangeSession { return 0 }
        if self == .historicalV7WeeklySteps || self == .maintainedV7StepsJsonRange { return 4 }
        return self == .jsonAndMarkdown || self == .historicalV7JsonMarkdown ? 4 : 2
    }
    var maximumBytes: Int {
        if self == .savedV8AllFourUTCDateOverwrite { return 4_096 }
        if self == .fallbackV8Bases || self == .savedV8BasesOverwrite { return 2_048 }
        if self == .wakeDateV11FSleepSemantics { return 16_384 }
        if self == .wakeDateV11FFullJson { return 8_192 }
        if self == .wakeDateV11FDailyJson { return 4_096 }
        if self == .wakeDateV11FRangeJson { return 8_192 }
        if self == .wakeDateV11FullPlan { return 32_768 }
        if supportsHashCancellation { return 16_384 }
        if self == .historicalV7WeeklySteps { return 8_192 }
        if self == .historicalV7FourFormats || self == .historicalV7StructuralFourFormats { return 6_144 }
        return self == .historicalV7Json || self == .historicalV7Csv || self == .maintainedV7StepsJson || self == .maintainedV7StepsJsonRange ? 2_048 : 4_096
    }
    var maximumHashBytes: Int {
        if self == .historicalV7FourFormats || self == .historicalV7StructuralFourFormats { return 2_048 }
        if supportsHashCancellation { return 4_096 }
        if self == .wakeDateV11DailyJson || self == .wakeDateV11DailyCsv ||
            self == .wakeDateV11DailyMarkdown || self == .wakeDateV11DailyBases { return 2_048 }
        if self == .wakeDateV11RangeCsv || self == .wakeDateV11RangeMarkdown || self == .wakeDateV11RangeBases {
            return 2_048
        }
        return self == .historicalV7WeeklySteps ? 4_096 : maximumBytes
    }
    var maximumRequestBytes: Int {
        if self == .savedV8AllFourUTCDateOverwrite { return 8_192 }
        if self == .fallbackV8Bases || self == .savedV8BasesOverwrite { return 8_192 }
        if self == .maintainedV7StepsJson || self == .maintainedV7StepsJsonRange { return 8_192 }
        if self == .wakeDateV11FSleepSemantics { return 12_288 }
        if self == .wakeDateV11FFullJson { return 12_288 }
        if self == .wakeDateV11FDailyJson { return 8_192 }
        if self == .wakeDateV11FRangeJson { return 12_288 }
        if usesTokenizedHashes { return 2_048 }
        if self == .wakeDateV11Workout { return 12_288 }
        if self == .historicalV7WeeklySteps { return 6_144 }
        if self == .wakeDateV11Range || self == .wakeDateV11RangeCsv ||
            self == .wakeDateV11RangeMarkdown || self == .wakeDateV11RangeBases || self == .historicalV7JsonMarkdown {
            return 2_048
        }
        return maximumBytes
    }
}

private struct AppleV8PlanTestHost {
    private let maximumBytes: Int
    private let maximumRequestBytes: Int
    private let maximumHashBytes: Int
    private let maximumPromiseTurns: Int

    private struct HashOffer {
        let input: Data
        let token: Int?
    }

    struct Result {
        let plan: Data
        let hashedInputs: [Data]
    }

    private let context: JSContext
    private let host: JSValue
    private let begin: JSValue
    private let expectedHashCount: Int
    private let usesTokenizedHashes: Bool
    private let supportsHashCancellation: Bool

    init(script: String, route: AppleV8PlanTestRoute = .json) throws {
        guard let context = JSContext() else { throw AppleV8PlanHostFailure.invalidBundle }
        context.exceptionHandler = { context, exception in
            context?.exception = exception
        }
        context.evaluateScript(script)
        let forbiddenPlanGlobals = route.forbiddenGlobals
            .map { "typeof globalThis.\($0) === 'undefined' &&" }.joined(separator: "\n")
        let cancellationType = route.supportsHashCancellation ? "function" : "undefined"
        guard context.exception == nil,
              context.evaluateScript("""
              (() => {
                const host = globalThis.\(route.global);
                return typeof host?.execute === "function" &&
                  typeof host?.takeHashRequest === "function" &&
                  typeof host?.finishHash === "function" &&
                  typeof host?.cancel === "\(cancellationType)" &&
                  \(forbiddenPlanGlobals)
                  typeof globalThis.HealthMdRegistryHost === "undefined" &&
                  typeof globalThis.__healthmdRegistryComplete === "undefined" &&
                  typeof globalThis.fetch === "undefined" &&
                  typeof globalThis.XMLHttpRequest === "undefined" &&
                  typeof globalThis.require === "undefined" &&
                  typeof globalThis.crypto === "undefined";
              })()
              """)?.toBool() == true,
              let host = context.objectForKeyedSubscript(route.global),
              let begin = context.evaluateScript(Self.promiseDriver(for: route)),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidBundle
        }
        self.context = context
        self.host = host
        self.begin = begin
        self.expectedHashCount = route.hashCount
        self.usesTokenizedHashes = route.usesTokenizedHashes
        self.supportsHashCancellation = route.supportsHashCancellation
        self.maximumBytes = route.maximumBytes
        self.maximumRequestBytes = route.maximumRequestBytes
        self.maximumHashBytes = route.maximumHashBytes
        self.maximumPromiseTurns = route.maximumPromiseTurns
    }

    // Only JS owns the Promise and its callbacks. Swift polls using fixed methods.
    private static func promiseDriver(for route: AppleV8PlanTestRoute) -> String {
        """
        ((input, limit) => {
          const state = { status: "pending" };
          const promise = globalThis.\(route.global).execute(input);
          if (!(promise instanceof Promise)) return { status: "invalid" };
          promise.then(value => {
            if (typeof value !== "string") {
              state.status = "invalid";
            } else if (value.length > limit) {
              state.status = "tooLarge";
            } else {
              state.value = value;
              state.status = "fulfilled";
            }
          }, error => {
            if (\(route.supportsHashCancellation) && error?.message === "\(route.cancellationMessage)") {
              state.status = "cancelled";
            } else {
              state.status = error?.message === "\(route.rejectionMessage)" ? "rejected" : "invalid";
            }
          });
          return state;
        })
        """
    }

    func execute(
        _ request: String,
        custody: AppleV8HashCustodyProbe? = nil,
        expectedRejectedHashCount: Int = 0
    ) throws -> Result {
        guard request.utf8.prefix(maximumRequestBytes + 1).count <= maximumRequestBytes else {
            throw AppleV8PlanHostFailure.requestTooLarge
        }
        context.exception = nil
        defer { context.exception = nil }
        guard let state = begin.call(withArguments: [request, maximumBytes]),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidResponse
        }

        var hashedInputs: [Data] = []
        var lastToken = 0
        for _ in 0..<maximumPromiseTurns {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
            switch status {
            case "pending":
                guard let offer = try takeHashRequest() else {
                    // Permit another JS microtask turn without a timer or callback bridge.
                    context.evaluateScript("void 0")
                    continue
                }
                guard hashedInputs.count < expectedHashCount else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                if let token = offer.token {
                    guard token > lastToken else { throw AppleV8PlanHostFailure.invalidHashExchange }
                    lastToken = token
                }
                hashedInputs.append(offer.input)
                if custody != nil, try takeHashRequest() != nil {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                if case .some(.interleavedExecution) = custody, hashedInputs.count == 1 {
                    try verifyCompetingRequestRejected(request)
                }
                if case let .some(.cancelOutstandingHash(exchange)) = custody, hashedInputs.count == exchange {
                    guard supportsHashCancellation, let token = offer.token else {
                        throw AppleV8PlanHostFailure.invalidHashExchange
                    }
                    try invokeTokenMethod("cancel", arguments: [token + 1], expected: false)
                    try invokeTokenMethod("cancel", arguments: [token], expected: true)
                    try invokeTokenMethod("cancel", arguments: [token], expected: false)
                    guard try takeHashRequest() == nil,
                          state.objectForKeyedSubscript("status")?.toString() == "pending" else {
                        throw AppleV8PlanHostFailure.invalidHashExchange
                    }
                }
                let digest: String
                if case let .some(.corruptDigest(exchange)) = custody, hashedInputs.count == exchange {
                    // A plausible 64-hex digest plus LF must be rejected as an entire string.
                    digest = String(repeating: "a", count: 64) + "\n"
                } else {
                    digest = sha256Hex(offer.input)
                }
                if let token = offer.token {
                    if case let .some(.staleHashCompletion(staleToken)) = custody, hashedInputs.count == 1 {
                        guard staleToken != token else { throw AppleV8PlanHostFailure.invalidHashExchange }
                        if supportsHashCancellation {
                            try invokeTokenMethod("cancel", arguments: [staleToken], expected: false)
                        }
                        try invokeTokenMethod("finishHash", arguments: [staleToken, digest], expected: false)
                        guard state.objectForKeyedSubscript("status")?.toString() == "pending" else {
                            throw AppleV8PlanHostFailure.invalidHashExchange
                        }
                    }
                    try invokeTokenMethod("finishHash", arguments: [token, digest], expected: true)
                    try invokeTokenMethod("finishHash", arguments: [token, digest], expected: false)
                } else {
                    host.invokeMethod("finishHash", withArguments: [digest])
                    guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
                }
            case "cancelled":
                guard case let .some(.cancelOutstandingHash(exchange)) = custody,
                      hashedInputs.count == exchange, try takeHashRequest() == nil,
                      state.objectForKeyedSubscript("value")?.isUndefined == true else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                throw AppleV8PlanHostFailure.cancelledAtHash(exchange: exchange)
            case "rejected":
                guard try takeHashRequest() == nil,
                      state.objectForKeyedSubscript("value")?.isUndefined == true else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                if case let .some(.corruptDigest(exchange)) = custody, hashedInputs.count == exchange {
                    throw AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)
                }
                guard hashedInputs.count == expectedRejectedHashCount else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                throw AppleV8PlanHostFailure.promiseRejected
            case "tooLarge":
                throw AppleV8PlanHostFailure.resultTooLarge
            case "fulfilled":
                guard hashedInputs.count == expectedHashCount, try takeHashRequest() == nil else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                guard let value = state.objectForKeyedSubscript("value"),
                      value.isString, let text = value.toString(), context.exception == nil else {
                    throw AppleV8PlanHostFailure.invalidResponse
                }
                guard text.utf8.prefix(maximumBytes + 1).count <= maximumBytes else {
                    throw AppleV8PlanHostFailure.resultTooLarge
                }
                return Result(plan: Data(text.utf8), hashedInputs: hashedInputs)
            default:
                throw AppleV8PlanHostFailure.invalidResponse
            }
        }
        throw AppleV8PlanHostFailure.pendingPromise
    }

    private func verifyCompetingRequestRejected(_ request: String) throws {
        // Enter while the first Promise holds one offered but unfinished hash.
        guard let competitor = begin.call(withArguments: [request, maximumBytes]),
              context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
        for _ in 0..<8 {
            let status = competitor.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
            switch status {
            case "pending":
                context.evaluateScript("void 0")
            case "rejected":
                guard try takeHashRequest() == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
                return
            default:
                throw AppleV8PlanHostFailure.invalidHashExchange
            }
        }
        throw AppleV8PlanHostFailure.pendingPromise
    }

    private func invokeTokenMethod(_ name: String, arguments: [Any], expected: Bool) throws {
        guard let value = host.invokeMethod(name, withArguments: arguments),
              context.exception == nil, value.isBoolean, value.toBool() == expected else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
    }

    private func takeHashRequest() throws -> HashOffer? {
        guard let value = host.invokeMethod("takeHashRequest", withArguments: []),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        if value.isNull { return nil }
        let token: Int?
        let raw: JSValue
        if usesTokenizedHashes {
            guard value.isObject, let offered = value.objectForKeyedSubscript("token"), offered.isNumber,
                  let hex = value.objectForKeyedSubscript("hex") else {
                throw AppleV8PlanHostFailure.invalidHashExchange
            }
            let number = offered.toDouble()
            guard number > 0, number <= Double(Int32.max), number.rounded(.towardZero) == number else {
                throw AppleV8PlanHostFailure.invalidHashExchange
            }
            token = Int(number)
            raw = hex
        } else {
            token = nil
            raw = value
        }
        let maximumHexLength = 2 * maximumHashBytes
        guard raw.isString, let length = raw.objectForKeyedSubscript("length"),
              length.toDouble() < Double(maximumHexLength), let text = raw.toString(),
              context.exception == nil, text.utf8.count < maximumHexLength else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        let hex = Array(text.utf8)
        guard !hex.isEmpty, hex.count.isMultiple(of: 2) else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        var bytes = Data(capacity: hex.count / 2)
        for index in stride(from: 0, to: hex.count, by: 2) {
            guard let high = Self.nibble(hex[index]), let low = Self.nibble(hex[index + 1]) else {
                throw AppleV8PlanHostFailure.invalidHashExchange
            }
            bytes.append((high << 4) | low)
        }
        return HashOffer(input: bytes, token: token)
    }

    private static func nibble(_ byte: UInt8) -> UInt8? {
        switch byte {
        case 48...57: byte - 48
        case 97...102: byte - 87
        default: nil
        }
    }
}

private struct AppleV8PlanOracle: Decodable {
    let semantic_configuration_utf8: String
    let semantic_batch_utf8: String
    let request_id: String
    let folder: String
    let expected_plan_sha256: String
    let expected_plan_utf8: String

    func request(folder override: String? = nil) throws -> String {
        let input = ["config": semantic_configuration_utf8, "batch": semantic_batch_utf8,
                     "requestId": request_id, "folder": override ?? folder]
        return String(decoding: try JSONEncoder().encode(input), as: UTF8.self)
    }
}

private struct AppleV8PlanBody: Decodable {
    struct Item: Decodable {
        let artifact_id: String
        let relative_path: String
        let media_type: String
        let write_mode: String
        let content_base64: String
        let byte_count: Int
        let sha256: String
    }

    let request_id: String
    let session_id: String
    let profile: String
    let items: [Item]
    let total_byte_count: Int
}

@Test(arguments: [
    ("apple-v11-daily-json-render-oracle-v1", "e2584b2ed605b8eb18b8638e387fd2c8b7150914d48525bdb2be37b0be66f2cb", 3),
    ("apple-v11-daily-formats-oracle-v1", "87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2", 4),
])
func packagedAppleV11DailyPlanMatchesNativePresentationAndClosesHashOffers(
    resource: String, digest: String, caseCount: Int
) throws {
    let url = try #require(Bundle.module.url(
        forResource: resource, withExtension: "json", subdirectory: "Fixtures"
    ))
    let bytes = try Data(contentsOf: url)
    try #require(sha256Hex(bytes) == digest)
    let root = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    let cases = try #require(root["cases"] as? [[String: Any]])
    try #require(cases.count == caseCount)
    let host = try HealthMdAppleV11DailyJSONPlanHost()
    defer { host.close() }
    let first = try #require(cases[0]["request_utf8"] as? String)
    let probes = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: first, checkingCancellation: { probes.withLock { $0 += 1; return $0 >= 3 } })
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try host.plan(requestJSON: "{}")
    }
    for scenario in cases {
        let input = try #require(scenario["request_utf8"] as? String)
        let expected = try #require(scenario["native"] as? NSDictionary)
        let result = try host.plan(requestJSON: input)
        let actual = try #require(JSONSerialization.jsonObject(with: result) as? NSDictionary)
        #expect(actual == expected)
        let decoded = try JSONDecoder().decode(AppleV8PlanBody.self, from: result)
        for item in decoded.items {
            let content = try #require(Data(base64Encoded: item.content_base64))
            #expect(content.count == item.byte_count)
            #expect(sha256Hex(content) == item.sha256)
        }
    }
}

@Test func packagedAppleV8StepsJsonPlanMatchesExactRustPlanWithNativeSha256() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(HealthMdAppleV8StepsJSONShadowHost.packagedBundleURL)
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
    let oracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: fixture)
    let request = try oracle.request()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let first = try AppleV8PlanTestHost(script: script)
    let second = try AppleV8PlanTestHost(script: script)

    for host in [first, second] {
        let result = try host.execute(request)
        #expect(result.plan == expected)
        #expect(result.plan.count == 953)
        #expect(sha256Hex(result.plan) == oracle.expected_plan_sha256)

        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body.count == 358)
        #expect(body.count == item.byte_count)
        #expect(body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == item.sha256)
        #expect(result.hashedInputs.count == 2)
        #expect(result.hashedInputs.first == body)
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 2_049))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let unsupported = try oracle.request(folder: "../Health")
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(unsupported) }
    #expect(try first.execute(request).plan == expected)
}

private struct AppleV8IncumbentRegistryWitness: Decodable {
    struct Vector: Decodable {
        let request_utf8: String
        let response_length: Int
        let response_sha256: String
    }

    let cases: [Vector]
}

@Test func packagedAppleV8StepsJsonPlanFailsClosedOnHashCustodyFaults() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
    let oracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: fixture)
    let request = try oracle.request()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 953)
    try #require(sha256Hex(expected) == "3444cc4f2a3f2ad4c6b7fdd22ee2ad75c8e64d3f7e425fc054aa1e1bd142c491")
    let expectedPlan = try JSONDecoder().decode(AppleV8PlanBody.self, from: expected)
    let expectedItem = try #require(expectedPlan.items.first)
    let expectedBody = try #require(Data(base64Encoded: expectedItem.content_base64))
    try #require(expectedBody.count == 358)
    try #require(sha256Hex(expectedBody) == "6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d")

    let registryURL = try #require(Bundle.module.url(
        forResource: "registry-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let registryFixture = try Data(contentsOf: registryURL)
    try #require(sha256Hex(registryFixture) == "9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217")
    let registryVectors = try JSONDecoder().decode(AppleV8IncumbentRegistryWitness.self, from: registryFixture)
    let registryVector = try #require(registryVectors.cases.first)
    let registry = try HealthMdJavaScriptHost()
    defer { registry.dispose() }
    let registryOutput = try registry.evaluateRegistryRequest(registryVector.request_utf8)
    #expect(registryOutput.utf8.count == registryVector.response_length)
    #expect(sha256Hex(Data(registryOutput.utf8)) == registryVector.response_sha256)
    #expect(HealthMdJavaScriptHost.maximumRequestBytes == 1_024)
    #expect(throws: HealthMdJavaScriptHostError.requestTooLarge) {
        try registry.evaluateRegistryRequest(String(repeating: "x", count: 1_025))
    }

    let currentURL = try #require(HealthMdAppleV8StepsJSONShadowHost.packagedBundleURL)
    var bundles = [(currentURL, "ebaebfff6548ef9dea2ac54b3ee9a99adfe95b1e9246e77cbec4c6d8b6c4cf9a")]
    if let path = ProcessInfo.processInfo.environment["HEALTHMD_APPLE_V8_ARCHIVED_PLAN_TEST_ASSET"] {
        try #require(path.hasPrefix("/") && path.hasSuffix(
            "/HealthMdJavaScriptHost_HealthMdJavaScriptHostTests.bundle/Contents/Resources/Fixtures/apple-v8-steps-json-plan-host.js"
        ))
        bundles.append((URL(fileURLWithPath: path),
                        "9e589741828f68dd70bbab1299c700f0ec150670f3d02e6bd58074972dec8743"))
    }
    for (url, pin) in bundles {
        let source = try FileHandle(forReadingFrom: url)
        defer { try? source.close() }
        let boundedRead = try source.read(upToCount: 2_097_153)
        let scriptBytes = try #require(boundedRead)
        try #require(scriptBytes.count <= 2_097_152)
        try #require(sha256Hex(scriptBytes) == pin)
        let script = try #require(String(data: scriptBytes, encoding: .utf8))
        let host = try AppleV8PlanTestHost(script: script)
        for exchange in [1, 2] {
            #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
                try host.execute(request, custody: .corruptDigest(exchange: exchange))
            }
            #expect(try host.execute(request).plan == expected)
        }
        let overlapped = try host.execute(request, custody: .interleavedExecution)
        #expect(overlapped.plan == expected)
        #expect(overlapped.hashedInputs.count == 2)
        #expect(overlapped.hashedInputs.first == expectedBody)
    }

    #expect(try registry.evaluateRegistryRequest(registryVector.request_utf8) == registryOutput)
}

private struct AppleV8MixedPlanOracle: Decodable {
    struct Document: Codable {
        let lines: [String]
        let trailing_newline: Bool
    }

    struct Actual: Decodable {
        let semantic_configuration_utf8: String
        let semantic_batch_utf8: String
        let request_id: String
        let folder: String
        let native_document: Document
        let expected_plan_utf8: String
        let expected_plan_sha256: String

        func request(document: Document? = nil, folder: String? = nil, batch: String? = nil) throws -> String {
            struct Request: Encodable {
                let config: String
                let batch: String
                let requestId: String
                let folder: String
                let document: Document
            }

            let input = Request(config: semantic_configuration_utf8, batch: batch ?? semantic_batch_utf8,
                                requestId: request_id, folder: folder ?? self.folder,
                                document: document ?? native_document)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            return String(decoding: try encoder.encode(input), as: UTF8.self)
        }
    }

    struct Control: Decodable {
        let native_document: Document
        let expected_plan_utf8: String
        let expected_plan_sha256: String
    }

    let actual: Actual
    let synthetic_controls: [Control]

    static func load() throws -> (oracle: Self, script: String) {
        let fixtureURL = try #require(Bundle.module.url(
            forResource: "apple-v8-steps-json-markdown-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let scriptURL = try #require(Bundle.module.url(
            forResource: "apple-v8-steps-json-markdown-plan-host", withExtension: "js", subdirectory: "Fixtures"
        ))
        let fixture = try Data(contentsOf: fixtureURL)
        try #require(sha256Hex(fixture) == "46e8fa8d24bfadc032c1dd2a7f9f84cd19baff36db0e9c3dfa6857b8db5a68e0")
        let oracle = try JSONDecoder().decode(Self.self, from: fixture)
        let handle = try FileHandle(forReadingFrom: scriptURL)
        defer { try? handle.close() }
        let boundedRead = try handle.read(upToCount: 2_097_153)
        let bytes = try #require(boundedRead)
        try #require(bytes.count <= 2_097_152)
        return (oracle, try #require(String(data: bytes, encoding: .utf8)))
    }
}

private func assertAppleV8MixedPlan(
    _ result: AppleV8PlanTestHost.Result,
    expected: Data,
    digest: String
) throws {
    #expect(result.plan == expected)
    #expect(sha256Hex(result.plan) == digest)
    let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: expected)
    try #require(plan.items.count == 2)
    #expect(plan.items.map(\.relative_path) == ["Health/2026-03-15.json", "Health/2026-03-15.md"])
    #expect(plan.items.map(\.media_type) == ["application/json", "text/markdown; charset=utf-8"])
    #expect(plan.items.map(\.write_mode) == ["overwrite", "overwrite"])
    #expect(plan.total_byte_count == plan.items.reduce(0) { $0 + $1.byte_count })

    var expectedInputs: [Data] = []
    for item in plan.items {
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body.count == item.byte_count)
        #expect(sha256Hex(body) == item.sha256)
        var identity = Data("healthmd.artifact_id.v1\0".utf8)
        for field in [plan.request_id, plan.session_id, plan.profile, item.relative_path,
                      item.media_type, item.write_mode, item.sha256] {
            let bytes = Data(field.utf8)
            var count = UInt64(bytes.count).bigEndian
            Swift.withUnsafeBytes(of: &count) { identity.append(contentsOf: $0) }
            identity.append(bytes)
        }
        #expect(sha256Hex(identity) == item.artifact_id)
        expectedInputs.append(contentsOf: [body, identity])
    }
    #expect(result.hashedInputs == expectedInputs)
}

@Test func packagedAppleV8StepsJsonMarkdownPlanMatchesExactNativeAndRustBytes() throws {
    let (oracle, script) = try AppleV8MixedPlanOracle.load()
    let request = try oracle.actual.request()
    try #require((1_025...4_096).contains(request.utf8.count))
    let expected = Data(oracle.actual.expected_plan_utf8.utf8)
    let digest = "33243de990d2eb236b66761ed735326b43f3e0e23725b8f90fce76901104248b"
    try #require(expected.count == 1_897)
    try #require(oracle.actual.expected_plan_sha256 == digest)

    let first = try AppleV8PlanTestHost(script: script, route: .jsonAndMarkdown)
    let second = try AppleV8PlanTestHost(script: script, route: .jsonAndMarkdown)
    for host in [first, second] {
        let result = try host.execute(request)
        try assertAppleV8MixedPlan(result, expected: expected, digest: digest)
        #expect(result.hashedInputs.map(\.count) == [358, 231, 480, 241])
    }
    try #require(oracle.synthetic_controls.count == 3)
    for control in oracle.synthetic_controls {
        let result = try first.execute(oracle.actual.request(document: control.native_document))
        try assertAppleV8MixedPlan(result, expected: Data(control.expected_plan_utf8.utf8),
                                   digest: control.expected_plan_sha256)
    }
}

@Test func packagedAppleV8StepsJsonMarkdownPlanRefusesInvalidFramesAndRecoversCustody() throws {
    let (oracle, script) = try AppleV8MixedPlanOracle.load()
    let request = try oracle.actual.request()
    let expected = Data(oracle.actual.expected_plan_utf8.utf8)
    let host = try AppleV8PlanTestHost(script: script, route: .jsonAndMarkdown)
    let splitLine = AppleV8MixedPlanOracle.Document(lines: ["not\na single line"], trailing_newline: false)
    let wrongDocumentType = request.replacingOccurrences(
        of: "\"document\":{", with: "\"document\":[{"
    ).replacingOccurrences(of: "\"trailing_newline\":true},", with: "\"trailing_newline\":true}],")
    let wrongNestedType = request.replacingOccurrences(of: "\"trailing_newline\":true",
                                                       with: "\"trailing_newline\":\"true\"")
    let duplicateOuter = request.replacingOccurrences(of: "\"folder\":", with: "\"config\":")
    let duplicateNested = request.replacingOccurrences(of: "\"trailing_newline\":", with: "\"lines\":")
    let missingOuter = request.replacingOccurrences(of: ",\"folder\":\"Health\"", with: "")
    let missingNested = request.replacingOccurrences(of: ",\"trailing_newline\":true", with: "")
    let extraOuter = "{\"format\":\"json\"," + String(request.dropFirst())
    let extraNested = request.replacingOccurrences(of: "\"document\":{", with: "\"document\":{\"extra\":1,")
    let altered = [
        wrongDocumentType, wrongNestedType, duplicateOuter, duplicateNested,
        missingOuter, missingNested, extraOuter, extraNested,
    ]
    try #require(altered.allSatisfy { $0 != request })
    let invalid = try ["{", "{}", #"{"config":0,"batch":"","requestId":"","folder":"Health","document":{}}"#,
                       oracle.actual.request(folder: "../Health"), oracle.actual.request(batch: "{"),
                       oracle.actual.request(document: splitLine)] + altered
    for frame in invalid {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try host.execute(frame) }
    }
    for frame in [String(repeating: "x", count: 4_097), String(repeating: "é", count: 2_048) + "x"] {
        #expect(frame.utf8.count == 4_097)
        #expect(throws: AppleV8PlanHostFailure.requestTooLarge) { try host.execute(frame) }
    }
    let large = AppleV8MixedPlanOracle.Document(lines: [String(repeating: "a", count: 2_200)], trailing_newline: false)
    let largeRequest = try oracle.actual.request(document: large)
    try #require(largeRequest.utf8.count <= 4_096)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
        try host.execute(largeRequest, expectedRejectedHashCount: 4)
    }
    #expect(try host.execute(request).plan == expected)

    for exchange in 1...4 {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try host.execute(request, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try host.execute(request).plan == expected)
    }
    let overlapped = try host.execute(request, custody: .interleavedExecution)
    try assertAppleV8MixedPlan(overlapped, expected: expected, digest: oracle.actual.expected_plan_sha256)
}

@Test func packagedAppleV8MixedOwnerMatchesCapturedNativeAndRustPlan() throws {
    let (oracle, _) = try AppleV8MixedPlanOracle.load()
    let resource = try #require(HealthMdAppleV8StepsJSONMarkdownShadowHost.packagedBundleURL)
    let asset = try Data(contentsOf: resource)
    try #require(asset.count == 1_501_152)
    try #require(sha256Hex(asset) == "7f956e8c1b56093a5b7a8692db58d2840d5bd76c22b8568350c698ce1f6e15f8")
    let request = try oracle.actual.request()
    let expected = Data(oracle.actual.expected_plan_utf8.utf8)
    try #require(expected.count == 1_897)
    try #require(sha256Hex(expected) == "33243de990d2eb236b66761ed735326b43f3e0e23725b8f90fce76901104248b")
    let first = try HealthMdAppleV8StepsJSONMarkdownShadowHost()
    let second = try HealthMdAppleV8StepsJSONMarkdownShadowHost()
    defer {
        first.close()
        second.close()
    }
    for owner in [first, second] {
        let plan = try owner.plan(requestJSON: request)
        #expect(plan == expected)
        let decoded = try JSONDecoder().decode(AppleV8PlanBody.self, from: plan)
        #expect(decoded.items.map(\.relative_path) == ["Health/2026-03-15.json", "Health/2026-03-15.md"])
        #expect(decoded.items.map(\.write_mode) == ["overwrite", "overwrite"])
        #expect(decoded.items.map(\.byte_count) == [358, 480])
        #expect(decoded.total_byte_count == 838)
        for item in decoded.items {
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(sha256Hex(body) == item.sha256)
        }
    }
    try #require(oracle.synthetic_controls.count == 3)
    for control in oracle.synthetic_controls {
        let controlRequest = try oracle.actual.request(document: control.native_document)
        let plan = try first.plan(requestJSON: controlRequest)
        #expect(plan == Data(control.expected_plan_utf8.utf8))
        #expect(sha256Hex(plan) == control.expected_plan_sha256)
    }
}

@Test func packagedAppleV8MixedOwnerKeepsRouteBoundsAndHashCustody() throws {
    let (oracle, _) = try AppleV8MixedPlanOracle.load()
    let mixed = try HealthMdAppleV8StepsJSONMarkdownShadowHost()
    let json = try HealthMdAppleV8StepsJSONShadowHost()
    defer {
        mixed.close()
        json.close()
    }
    let request = try oracle.actual.request()
    let expected = Data(oracle.actual.expected_plan_utf8.utf8)
    let jsonURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let jsonFixture = try Data(contentsOf: jsonURL)
    try #require(sha256Hex(jsonFixture) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
    let jsonOracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: jsonFixture)
    let jsonRequest = try jsonOracle.request()
    let duplicateDocument = request.replacingOccurrences(of: "\"folder\":", with: "\"document\":")
    let extraField = "{\"format\":\"json\"," + String(request.dropFirst())
    try #require(duplicateDocument != request && extraField != request)
    for refused in try ["{", "{}",
                        oracle.actual.request(folder: "../Health"),
                        duplicateDocument, extraField, jsonRequest] {
        #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
            try mixed.plan(requestJSON: refused)
        }
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try json.plan(requestJSON: request)
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try mixed.plan(requestJSON: String(repeating: "é", count: 2_048) + "x")
    }
    #expect(try mixed.plan(requestJSON: request) == expected)
    #expect(try json.plan(requestJSON: jsonRequest) == Data(jsonOracle.expected_plan_utf8.utf8))

    // The qualified script refuses this oversized plan after four hash offers. A
    // late refusal leaves no result bytes and retires the public host's context.
    let longDocument = AppleV8MixedPlanOracle.Document(
        lines: [String(repeating: "a", count: 2_200)], trailing_newline: false
    )
    let oversizedResult = try oracle.actual.request(document: longDocument)
    try #require(oversizedResult.utf8.count <= HealthMdAppleV8StepsJSONMarkdownShadowHost.maximumRequestBytes)
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange) {
        try mixed.plan(requestJSON: oversizedResult)
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try mixed.plan(requestJSON: request)
    }
    let recovered = try HealthMdAppleV8StepsJSONMarkdownShadowHost()
    defer { recovered.close() }
    #expect(try recovered.plan(requestJSON: request) == expected)
}

private struct AppleV7HistoricalPlanOracle: Decodable {
    let request_utf8: String
    let expected_plan_utf8: String
    let expected_plan_sha256: String
    let hash_offer_sha256: [String]
    let hash_offer_bytes: [Int]
}

@Test func packagedAppleV7HistoricalJsonPlanMatchesNativeSingleton() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "41dd0951cfb0097efd937db1bb91e55c4c26fd3db4eb3571cc7fabe02a287817")
    let oracle = try JSONDecoder().decode(AppleV7HistoricalPlanOracle.self, from: fixture)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(oracle.request_utf8.utf8.count == 692)
    try #require(expected.count == 1126)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 47338)
    try #require(sha256Hex(scriptBytes) == "7ea37cdfb757d5a4d3ecff3aa1652c724bc674c96b8ed4ece18888795d01ae34")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let retainedURL = try #require(HealthMdAppleV8StepsJSONShadowHost.packagedBundleURL)
    let retainedBytes = try Data(contentsOf: retainedURL)
    try #require(sha256Hex(retainedBytes) == "ebaebfff6548ef9dea2ac54b3ee9a99adfe95b1e9246e77cbec4c6d8b6c4cf9a")

    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7Json)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7Json)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(body.count == 452)
        #expect(body.count == item.byte_count && body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == "590b1db38baba50378aef3c6ea30c2d0038cabfdded74c79fb7d9c3ae88f2872")
        #expect(item.artifact_id == "ede3303a2699f62173d15d089b838a13f31e775cd315dca151991d5e825f6c92")
        #expect(item.relative_path == "Health/JSON/2026-07-25.json")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "application/json")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let refused = "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst())
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(refused) }
    #expect(try first.execute(oracle.request_utf8).plan == expected)

    let retainedFixture = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let retainedOracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: Data(contentsOf: retainedFixture))
    let retained = try HealthMdAppleV8StepsJSONShadowHost()
    defer { retained.close() }
    #expect(try retained.plan(requestJSON: retainedOracle.request()) == Data(retainedOracle.expected_plan_utf8.utf8))
}

private struct AppleV11RangePlanOracle: Decodable {
    let request_utf8: String
    let request_sha256: String
    let expected_plan_utf8: String
    let expected_plan_sha256: String
    let hash_offer_sha256: [String]
    let hash_offer_bytes: [Int]
}

@Test func packagedAppleV11RangeJsonMatchesRetainedNativeItem() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "1a0fb7f0ca48ded2a9d06977c47aba4b7d1672333fcee24c3c08665f2332809a")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 896)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 3_355)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 50545)
    try #require(sha256Hex(scriptBytes) == "c639d70669a427cad3ddbe5de885472605d4f761b1d0b214ccbf8452e7d97fb8")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11Range)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11Range)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let header = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(header["artifact_plan_version"] as? Int == 2)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(body.count == 2_112)
        #expect(body.count == item.byte_count && body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == "cf6ee5f811c9bebc602c850fe396dda6f4e769a69aa62b8253c416d0a856ddfe")
        #expect(item.artifact_id == "1e57995a9b0ca24c49b171f0473d4c047ed7dcf4ebd4ed5e87747cdd5ec1daff")
        #expect(item.relative_path == "health/rollups/Range/2026-10-31_to_2026-11-03.json")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "application/json")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let refused = "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst())
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(refused) }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let retainedURL = try #require(HealthMdAppleV8StepsJSONShadowHost.packagedBundleURL)
    let retainedScript = try Data(contentsOf: retainedURL)
    #expect(sha256Hex(retainedScript) == "ebaebfff6548ef9dea2ac54b3ee9a99adfe95b1e9246e77cbec4c6d8b6c4cf9a")
    let retainedFixture = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let retainedOracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: Data(contentsOf: retainedFixture))
    let retained = try HealthMdAppleV8StepsJSONShadowHost()
    defer { retained.close() }
    #expect(try retained.plan(requestJSON: retainedOracle.request()) == Data(retainedOracle.expected_plan_utf8.utf8))
}

private struct AppleV7HistoricalMixedPlanOracle: Decodable {
    let request_utf8: String
    let request_sha256: String
    let expected_plan_utf8: String
    let expected_plan_sha256: String
    let hash_offer_sha256: [String]
    let hash_offer_bytes: [Int]
}

@Test func packagedAppleV7HistoricalJsonMarkdownMatchesRetainedNativePair() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-markdown-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-markdown-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "648438e8349bc4228e3b669ef7847612f97f23d898f9a67df0ea3f081de16702")
    let oracle = try JSONDecoder().decode(AppleV7HistoricalMixedPlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 1_740)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 2_253)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 54383)
    try #require(sha256Hex(scriptBytes) == "d265c92232b1fe1812482adc05135009638a67c1d00cb7366171a0d3760ba065")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7JsonMarkdown)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7JsonMarkdown)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let decoded = try JSONSerialization.jsonObject(with: result.plan)
        let header = try #require(decoded as? [String: Any])
        #expect(header["artifact_plan_version"] as? Int == 1)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v7")
        try #require(plan.items.count == 2)
        #expect(plan.items.map(\.relative_path) == ["Health/JSON/2026-07-25.json", "Health/Markdown/2026-07-25.md"])
        #expect(plan.items.map(\.write_mode) == ["overwrite", "markdown_merge"])
        #expect(plan.items.map(\.media_type) == ["application/json", "text/markdown; charset=utf-8"])
        #expect(plan.items.map(\.byte_count) == [452, 604])
        #expect(plan.total_byte_count == 1_056)
        let bodies = try plan.items.map { try #require(Data(base64Encoded: $0.content_base64)) }
        #expect(bodies == [result.hashedInputs[0], result.hashedInputs[2]])
        #expect(bodies.map(sha256Hex) == [oracle.hash_offer_sha256[0], oracle.hash_offer_sha256[2]])
        #expect(plan.items.map(\.artifact_id) == [oracle.hash_offer_sha256[1], oracle.hash_offer_sha256[3]])
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let refused = "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst())
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(refused) }
    for exchange in [1, 2, 3, 4] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let singletonFixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let singletonScriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let singletonFixture = try Data(contentsOf: singletonFixtureURL)
    let singletonScript = try Data(contentsOf: singletonScriptURL)
    try #require(sha256Hex(singletonFixture) == "41dd0951cfb0097efd937db1bb91e55c4c26fd3db4eb3571cc7fabe02a287817")
    try #require(sha256Hex(singletonScript) == "7ea37cdfb757d5a4d3ecff3aa1652c724bc674c96b8ed4ece18888795d01ae34")
    let singletonOracle = try JSONDecoder().decode(AppleV7HistoricalPlanOracle.self, from: singletonFixture)
    let retainedSource = try #require(String(data: singletonScript, encoding: .utf8))
    let retained = try AppleV8PlanTestHost(script: retainedSource, route: .historicalV7Json)
    let original = try retained.execute(singletonOracle.request_utf8)
    #expect(original.plan.count == 1_126)
    #expect(original.plan == Data(singletonOracle.expected_plan_utf8.utf8))
    #expect(original.hashedInputs.map(sha256Hex) == singletonOracle.hash_offer_sha256)
    #expect(original.hashedInputs == Array(isolated.hashedInputs.prefix(2)))
}

private struct AppleV11WorkoutRangeHostOracle: Decodable {
    struct Frame: Decodable {
        let id: String
        let request_utf8: String
        let request_sha256: String
        let request_bytes: Int
        let response_utf8: String
        let response_sha256: String
        let response_bytes: Int
    }

    struct InstalledProof: Decodable, Equatable {
        struct Projection: Decodable, Equatable {
            let id: String
            let projection: String
        }

        struct Retry: Decodable, Equatable {
            let id: String
            let error: String
            let clean_sha256: String
        }

        let projected: [Projection]
        let historical: String
        let retries: [Retry]
    }

    let frames: [Frame]
    let installed_proof_utf8: String
}

@Test func packagedAppleV11WorkoutRangeRowsMatchRetainedNativeSemantics() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-workout-range-semantics-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-workout-range-semantics-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "a367acd69817345b4bf31ab9ea3b36f455febfa73950fb2cecfc701603c54c1a")
    let decoder = JSONDecoder()
    let oracle = try decoder.decode(AppleV11WorkoutRangeHostOracle.self, from: fixture)
    let installedBytes = Data(oracle.installed_proof_utf8.utf8)
    try #require(installedBytes.count == 3_508)
    try #require(sha256Hex(installedBytes) == "7fc6e7d151e6509fa2536d9f1bb55fc15e398eb70d953f50e46ced532eb483cc")
    let installed = try decoder.decode(AppleV11WorkoutRangeHostOracle.InstalledProof.self, from: installedBytes)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 48469)
    try #require(sha256Hex(scriptBytes) == "86c051ae522725285493c5ea7eaf7203bab6fde727ad73f2824cda06127958a4")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11Workout)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11Workout)
    try #require(oracle.frames.map(\.id) == [
        "v3-hidden-minutes", "v3-visible-minutes", "v2-visible-minutes", "missing", "zero", "negative"
    ])
    let clean = oracle.frames[0]

    for host in [first, second] {
        var projections: [AppleV11WorkoutRangeHostOracle.InstalledProof.Projection] = []
        var retries: [AppleV11WorkoutRangeHostOracle.InstalledProof.Retry] = []
        var historical: String?
        for (index, frame) in oracle.frames.enumerated() {
            let request = Data(frame.request_utf8.utf8)
            try #require(request.count == frame.request_bytes && sha256Hex(request) == frame.request_sha256)
            let result = try host.execute(frame.request_utf8)
            #expect(result.hashedInputs.isEmpty)
            #expect(result.plan == Data(frame.response_utf8.utf8))
            #expect(result.plan.count == frame.response_bytes && sha256Hex(result.plan) == frame.response_sha256)
            if index < 2 {
                let row = try #require(String(data: result.plan, encoding: .utf8))
                projections.append(.init(id: frame.id, projection: row))
            } else {
                let response = try decoder.decode([String: String].self, from: result.plan)
                let error = try #require(response["error"])
                if index == 2 {
                    historical = error
                } else {
                    let retried = try host.execute(clean.request_utf8)
                    #expect(retried.hashedInputs.isEmpty)
                    #expect(retried.plan == Data(clean.response_utf8.utf8))
                    retries.append(.init(id: frame.id, error: error, clean_sha256: sha256Hex(retried.plan)))
                }
            }
        }
        let refusal = try #require(historical)
        let observed = AppleV11WorkoutRangeHostOracle.InstalledProof(
            projected: projections, historical: refusal, retries: retries
        )
        #expect(observed == installed)
    }

    let injected = "{\"engine\":\"rust\"," + String(clean.request_utf8.dropFirst())
    let duplicate = "{\"batch\":\"\"," + String(clean.request_utf8.dropFirst())
    for invalid in ["{", injected, duplicate] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 6_145))
    }
    #expect(try first.execute(clean.request_utf8).plan == Data(clean.response_utf8.utf8))
}

private struct AppleV7WeeklyHostOracle: Decodable {
    struct Frame: Decodable {
        let base64: String
        let bytes: Int
        let sha256: String
    }

    let frames: [String: Frame]
    let nativeBodies: [String]

    func request() throws -> String {
        let names = ["batch", "configuration", "semanticResult"]
        try #require(Set(frames.keys) == Set(names))
        let pairs = try names.map { name in
            let frame = try #require(frames[name])
            let data = try #require(Data(base64Encoded: frame.base64))
            try #require(data.count == frame.bytes)
            try #require(sha256Hex(data) == frame.sha256)
            let utf8 = try #require(String(data: data, encoding: .utf8))
            try #require(Data(utf8.utf8) == data)
            return (name, utf8)
        }
        let encoded = try JSONSerialization.data(
            withJSONObject: Dictionary(uniqueKeysWithValues: pairs), options: [.sortedKeys, .withoutEscapingSlashes]
        )
        return try #require(String(data: encoded, encoding: .utf8))
    }
}

@Test func packagedAppleV7WeeklyStepsMatchesTheRetainedCalendarOverwritePair() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-weekly-steps-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-weekly-steps-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "11b7412f5796955f12be5264868018bd2585659c22ce2d4e379a9d02a2e5e80e")
    let oracle = try JSONDecoder().decode(AppleV7WeeklyHostOracle.self, from: fixture)
    let request = try oracle.request()
    let requestBytes = Data(request.utf8)
    try #require(requestBytes.count == 4_737)
    try #require(sha256Hex(requestBytes) == "b65943bac98e10e30179d106891275cea6daed07e5c14def876b2e41c1ece581")
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 62838)
    try #require(sha256Hex(scriptBytes) == "63c58ecbc75e4d68b056f77517a1226f6548bdba4b0a3aad7ef00a1c4999360c")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7WeeklySteps)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7WeeklySteps)
    let publishedBodies = try oracle.nativeBodies.map { try #require(Data(base64Encoded: $0)) }
    let expectedOfferBytes = [2_275, 296, 1_529, 306]
    let expectedOfferDigests = [
        "71928f2730d48ff4e3e4101dd5958ef9abbbd89e9b09323bc6f2335144820960",
        "017252ac6884e3425afabc28fce761e376ceb64a0642cf3d503c865f4cc472b8",
        "2ef8688b33c179994febc80b01bbcf297a32bc3627e24de1a9faa43bf8d5e1e6",
        "88b53ee67279c4dfa9653c01b5a632395db3c520a0beacaaa53ab0a15e96afcb",
    ]

    func check(_ result: AppleV8PlanTestHost.Result) throws {
        #expect(result.plan.count == 5_934)
        #expect(sha256Hex(result.plan) == "1bd32cc03fc57d0bd9e9ea4ec49b36dc7534004d76df8135b028b93e3ed9de6f")
        #expect(result.hashedInputs.map(\.count) == expectedOfferBytes)
        #expect(result.hashedInputs.map(sha256Hex) == expectedOfferDigests)
        let decoded = try JSONSerialization.jsonObject(with: result.plan)
        let header = try #require(decoded as? [String: Any])
        #expect(header["schema"] as? String == "healthmd.artifact_plan")
        #expect(header["artifact_plan_version"] as? Int == 1)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.request_id == "e62ad7c5-6da6-4ab1-a558-c7fdf3c37052")
        #expect(plan.session_id == "6d1ba5c6-ba19-4e5d-8b9a-aebb8f588c89")
        #expect(plan.profile == "apple_health_data_v7")
        try #require(plan.items.count == 2 && result.hashedInputs.count == 4)
        #expect(plan.items.map(\.relative_path) == [
            "Health/Rollups/Weekly/2026-W10.json", "Health/Rollups/Weekly/2026-W10.md",
        ])
        #expect(plan.items.map(\.write_mode) == ["overwrite", "overwrite"])
        #expect(plan.items.map(\.media_type) == ["application/json", "text/markdown; charset=utf-8"])
        #expect(plan.items.map(\.byte_count) == [2_275, 1_529])
        #expect(plan.total_byte_count == 3_804)
        let bodies = try plan.items.map { try #require(Data(base64Encoded: $0.content_base64)) }
        #expect(bodies == publishedBodies)
        #expect(bodies == [result.hashedInputs[0], result.hashedInputs[2]])
        #expect(plan.items.map(\.sha256) == [expectedOfferDigests[0], expectedOfferDigests[2]])
        #expect(plan.items.map(\.artifact_id) == [expectedOfferDigests[1], expectedOfferDigests[3]])
    }

    let firstResult = try first.execute(request)
    try check(firstResult)
    let isolated = try second.execute(request, custody: .interleavedExecution)
    try check(isolated)
    #expect(isolated.plan == firstResult.plan)
    #expect(isolated.hashedInputs == firstResult.hashedInputs)

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 3_073))
    }
    let injected = "{\"engine\":\"rust\"," + String(request.dropFirst())
    let duplicate = "{\"batch\":\"\"," + String(request.dropFirst())
    let malformedScalar = #"{"batch":"\ud800","configuration":"{}","semanticResult":"{}"}"#
    let unsupportedFrame = #"{"batch":"{}","configuration":"{}","semanticResult":"{}"}"#
    for invalid in ["{", injected, duplicate, malformedScalar, unsupportedFrame] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 4)) {
        try first.execute(request, custody: .corruptDigest(exchange: 4))
    }
    let retried = try first.execute(request)
    try check(retried)
    #expect(retried.plan == firstResult.plan)
    #expect(retried.hashedInputs == firstResult.hashedInputs)
}

@Test func packagedAppleV11RangeCsvMatchesRetainedNativeItem() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-csv-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-csv-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "7f99409dd3184ec9fd404f24a53bc085e64596cb4fc22c8fe21e4e4f9612df9e")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 895)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 2_605)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_545, 301])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 53112)
    try #require(sha256Hex(scriptBytes) == "240a498319576d709f63457785c1d0597d284a51517227727239a525d7e577c3")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeCsv)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeCsv)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let header = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(header["artifact_plan_version"] as? Int == 2)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(body.count == 1_545)
        #expect(body.count == item.byte_count && body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == "a5a1857e0b0b13f0b2d6005c3b1cab18f10b180071c76c1c681d032311367d0d")
        #expect(item.artifact_id == "4699dbc4f8a7e6deed87a8db523076c038ee6404f6302e3c0c49fa33089fe240")
        #expect(item.relative_path == "health/rollups/Range/2026-10-31_to_2026-11-03.csv")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "text/csv; charset=utf-8")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    let invalidRequests = [
        "{",
        "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst()),
        "{\"registry_version\":2," + String(oracle.request_utf8.dropFirst()),
        oracle.request_utf8.replacingOccurrences(of: "\"registry_version\":2", with: "\"registry_version\":3"),
        oracle.request_utf8.replacingOccurrences(of: "\"sleep_interval_clipping\":\"none\"",
                                                  with: "\"sleep_interval_clipping\":\"day_boundary\""),
        oracle.request_utf8.replacingOccurrences(of: "\"format_directory\":\"\"", with: "\"format_directory\":\"../outside\""),
    ]
    for invalidRequest in invalidRequests {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalidRequest) }
    }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let jsonOracleURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let jsonScriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let jsonOracleBytes = try Data(contentsOf: jsonOracleURL)
    try #require(sha256Hex(jsonOracleBytes) == "1a0fb7f0ca48ded2a9d06977c47aba4b7d1672333fcee24c3c08665f2332809a")
    let jsonOracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: jsonOracleBytes)
    let jsonScriptBytes = try Data(contentsOf: jsonScriptURL)
    try #require(sha256Hex(jsonScriptBytes) == "c639d70669a427cad3ddbe5de885472605d4f761b1d0b214ccbf8452e7d97fb8")
    let jsonScript = try #require(String(data: jsonScriptBytes, encoding: .utf8))
    let jsonHost = try AppleV8PlanTestHost(script: jsonScript, route: .wakeDateV11Range)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .wakeDateV11Range)
    }
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: jsonScript, route: .wakeDateV11RangeCsv)
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(jsonOracle.request_utf8) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try jsonHost.execute(oracle.request_utf8) }
    let jsonResult = try jsonHost.execute(jsonOracle.request_utf8)
    #expect(jsonResult.plan == Data(jsonOracle.expected_plan_utf8.utf8))
    #expect(jsonResult.hashedInputs.map(\.count) == [2_112, 295])
    #expect(jsonResult.hashedInputs.map(sha256Hex) == jsonOracle.hash_offer_sha256)
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

@Test func packagedAppleV11RangeMarkdownMatchesRetainedNativeItem() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-markdown-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-markdown-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "271709cbfa51f518a32ca79e55c8cf767e18d72d79f205a5a77842812302195f")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 900)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 3_017)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_849, 305])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 56908)
    try #require(sha256Hex(scriptBytes) == "46a294bef9ae4b543f409b8efa53ffd4f7dfa49a0680909cb76f201392e44552")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeMarkdown)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeMarkdown)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let header = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(header["artifact_plan_version"] as? Int == 2)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(body.count == 1_849)
        #expect(body.count == item.byte_count && body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == "48bc6d302a2aefcdf1c9956ec1fcc5db3b2f0b15f1b05ed0d39f1e2223f6b9e3")
        #expect(item.artifact_id == "247a0cd4d9954d1560fefa6068443650ea2bb5d32225be56b82f91dd2bb5baca")
        #expect(item.relative_path == "health/rollups/Range/2026-10-31_to_2026-11-03.md")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "text/markdown; charset=utf-8")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    let invalidRequests = [
        "{",
        "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst()),
        "{\"registry_version\":2," + String(oracle.request_utf8.dropFirst()),
        oracle.request_utf8.replacingOccurrences(of: "\"registry_version\":2", with: "\"registry_version\":3"),
        oracle.request_utf8.replacingOccurrences(of: "\"sleep_interval_clipping\":\"none\"",
                                                  with: "\"sleep_interval_clipping\":\"day_boundary\""),
        oracle.request_utf8.replacingOccurrences(of: "\"format_directory\":\"\"", with: "\"format_directory\":\"../outside\""),
    ]
    for invalidRequest in invalidRequests {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalidRequest) }
    }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let retained: [(asset: String, route: AppleV8PlanTestRoute, counts: [Int])] = [
        ("apple-v11-sleep-range-json-plan-host", .wakeDateV11Range, [2_112, 295]),
        ("apple-v11-sleep-range-csv-plan-host", .wakeDateV11RangeCsv, [1_545, 301]),
    ]
    for entry in retained {
        let retainedFixtureURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let retainedFixture = try Data(contentsOf: retainedFixtureURL)
        let retainedOracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: retainedFixture)
        let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let retainedHost = try AppleV8PlanTestHost(script: retainedScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11RangeMarkdown)
        }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(retainedOracle.request_utf8) }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try retainedHost.execute(oracle.request_utf8) }
        let retainedResult = try retainedHost.execute(retainedOracle.request_utf8)
        #expect(retainedResult.plan == Data(retainedOracle.expected_plan_utf8.utf8))
        #expect(retainedResult.hashedInputs.map(\.count) == entry.counts)
        #expect(retainedResult.hashedInputs.map(sha256Hex) == retainedOracle.hash_offer_sha256)
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

@Test func packagedAppleV11RangeBasesMatchesRetainedNativeItem() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-bases-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-bases-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "34d4b7051d012e4062fd2ec3b3fee26f77ccd0bd5d8b7f3e08f9624390b1fc22")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 897)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 2_227)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_253, 311])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 58873)
    try #require(sha256Hex(scriptBytes) == "5ceb882ed1a71df5953d7ddf393ba4947dd048031b09b0098f88bc8e2b64c1c4")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeBases)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeBases)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let header = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(header["artifact_plan_version"] as? Int == 2)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(body.count == 1_253)
        #expect(body.count == item.byte_count && body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == "5978d440d427435330ef4b6f4d106f1188e5fb4c1952613db55b5bfe08c2b3e2")
        #expect(item.artifact_id == "d11ffffeeb704d5fa2fdcccceed028ee9742905e86bd89501f18e54492a181be")
        #expect(item.relative_path == "health/rollups/Range/2026-10-31_to_2026-11-03-bases.md")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "text/markdown; charset=utf-8")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    let invalidRequests = [
        "{",
        "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst()),
        "{\"registry_version\":2," + String(oracle.request_utf8.dropFirst()),
        "{\"bases_suffix\":\"../outside\"," + String(oracle.request_utf8.dropFirst()),
        oracle.request_utf8.replacingOccurrences(of: "\"registry_version\":2", with: "\"registry_version\":3"),
        oracle.request_utf8.replacingOccurrences(of: "\"sleep_interval_clipping\":\"none\"",
                                                  with: "\"sleep_interval_clipping\":\"day_boundary\""),
        oracle.request_utf8.replacingOccurrences(of: "\"format_directory\":\"\"", with: "\"format_directory\":\"../outside\""),
    ]
    for invalidRequest in invalidRequests {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalidRequest) }
    }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let retained: [(asset: String, route: AppleV8PlanTestRoute, counts: [Int])] = [
        ("apple-v11-sleep-range-json-plan-host", .wakeDateV11Range, [2_112, 295]),
        ("apple-v11-sleep-range-csv-plan-host", .wakeDateV11RangeCsv, [1_545, 301]),
        ("apple-v11-sleep-range-markdown-plan-host", .wakeDateV11RangeMarkdown, [1_849, 305]),
    ]
    for entry in retained {
        let retainedFixtureURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let retainedFixture = try Data(contentsOf: retainedFixtureURL)
        let retainedOracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: retainedFixture)
        let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let retainedHost = try AppleV8PlanTestHost(script: retainedScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11RangeBases)
        }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(retainedOracle.request_utf8) }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try retainedHost.execute(oracle.request_utf8) }
        let retainedResult = try retainedHost.execute(retainedOracle.request_utf8)
        #expect(retainedResult.plan == Data(retainedOracle.expected_plan_utf8.utf8))
        #expect(retainedResult.hashedInputs.map(\.count) == entry.counts)
        #expect(retainedResult.hashedInputs.map(sha256Hex) == retainedOracle.hash_offer_sha256)
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

@Test func maintainedAppleV11RangeCombinedMatchesRetainedPlanAndReleasesHashOffers() throws {
    let url = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-combined-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: url)
    try #require(sha256Hex(fixture) == "1dcdf033650b91de609b851b278cf8d25f93a4b39cfb9733ee64e70b84b1938c")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 10_556 && sha256Hex(expected) == oracle.expected_plan_sha256)
    let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
    let independentHost = try HealthMdAppleV11SleepRangeCombinedPlanHost()
    defer { independentHost.close() }
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    #expect(throws: HealthMdAppleV11SleepRangeCombinedPlanHostError.requestRejected) {
        try host.plan(requestJSON: "{\"request_id\":\"duplicate\"," + String(oracle.request_utf8.dropFirst()))
    }
    #expect(throws: HealthMdAppleV11SleepRangeCombinedPlanHostError.requestTooLarge) {
        try host.plan(requestJSON: String(repeating: "é", count: 131_073))
    }
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: oracle.request_utf8, checkingCancellation: { true })
    }
    for exchange in [1, 4, 8] {
        let probes = OSAllocatedUnfairLock(initialState: 0)
        #expect(throws: CancellationError.self) {
            try host.plan(requestJSON: oracle.request_utf8, checkingCancellation: {
                probes.withLock { count in
                    count += 1
                    return count == exchange + 1
                }
            })
        }
        #expect(probes.withLock { $0 } == exchange + 1)
        #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    }
    host.close()
    #expect(throws: HealthMdAppleV11SleepRangeCombinedPlanHostError.closed) {
        try host.plan(requestJSON: oracle.request_utf8)
    }
    #expect(try independentHost.plan(requestJSON: oracle.request_utf8) == expected)
}

@Test func maintainedAppleV11RangeCombinedMatchesMaximumNativeWindow() throws {
    let url = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-combined-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: Data(contentsOf: url))
    let fields = try JSONSerialization.jsonObject(with: Data(oracle.request_utf8.utf8))
    var request = try #require(fields as? [String: Any])
    request["interface_version"] = 2
    request["calendar_timezone"] = "UTC"
    request["request_id"] = "v11-window-4"
    request["session_id"] = "v11-window-session-4"
    request["start_date"] = "2029-01-01"
    request["end_date"] = "2029-01-31"
    request["generated_at"] = "2030-02-01T12:00:00Z"
    let sourceDays: [[String: String]] = (1...31).map { day in
        let date = String(format: "2029-01-%02d", day)
        let bits = day == 2 ? "4047e00000000000" : "4048000000000000"
        return ["owner_date": date, "sleep_total_hours_bits": bits]
    }
    request["source_days"] = sourceDays
    let requestBytes = try JSONSerialization.data(withJSONObject: request)
    #expect(requestBytes.count > 2_048)
    let requestJSON = String(decoding: requestBytes, as: UTF8.self)
    let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
    defer { host.close() }
    let probes = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: requestJSON, checkingCancellation: {
            probes.withLock { count in
                count += 1
                return count == 9
            }
        })
    }
    #expect(probes.withLock { $0 } == 9)
    let bytes = try host.plan(requestJSON: requestJSON)
    let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: bytes)
    #expect(plan.request_id == "v11-window-4")
    #expect(plan.session_id == "v11-window-session-4")
    #expect(plan.profile == "apple_health_data_v11")
    #expect(plan.total_byte_count == 8_447)
    #expect(plan.items.map(\.relative_path) == [".csv", ".json", ".md", "-bases.md"].map {
        "health/rollups/Range/2029-01-01_to_2029-01-31" + $0
    })
    #expect(plan.items.map(\.byte_count) == [1_539, 2_619, 2_619, 1_670])
    #expect(plan.items.map(\.artifact_id) == [
        "14d4eb982a1ff4baac91dc357125d8aeaf3d788ce8c42111f2a106c2b6549019",
        "8aadab3eaaa858d0f26433562151f7201b1e47a2490e3c5da9d23e0a60ae7278",
        "c7cb2ce356df7809b0e776ec471c8cbec7383c6f9caedf75b74b9182b682a662",
        "b6fd759c3ebce90b5c0f4136f613d7f8bafc4b458fcf8e08ec316fb7fd282578",
    ])
    let expectedDigests = [
        "554dd5ea7bf0f521514d73bdb337b6bc0ce6620c44525dcb933be4e55c0fe62d",
        "482315d59010d31939a6c3bc3e191e4cc363fda93fd8c960a4d4f6c62da990e6",
        "95f310db895b9cd23cbae0f2d1b3e7d280ec74fed79b81a416bee95a2dff4b45",
        "5493843046aee6c01c08f7e785418575843b21da4ee16f535ff86f33c85fed1a",
    ]
    #expect(plan.items.map(\.sha256) == expectedDigests)
    let bodies = try plan.items.map { try #require(Data(base64Encoded: $0.content_base64)) }
    #expect(bodies.map(sha256Hex) == expectedDigests)
}

@Test(arguments: [
    ("apple-v11-sleep-duration-range-render-oracle-v1", "de0c4343bac514211da4c1d88ffb946d458fbef2b2e2477f0072f13d66b321d8"),
    ("apple-v11-sleep-clock-range-render-oracle-v1", "8ad196b02eb0f44cedc0e1540b1ba014c02a8673d97567a4f1b4149fb86fbbc8"),
    ("apple-v11-workout-range-render-oracle-v1", "8c96cd673b2a7fa6d90cd542e1aaa71e1340d43ffdf2658971a53f24ab4de46a"),
    ("apple-v11-activity-range-render-oracle-v1", "7f516c9a03013f71d247b3a2b589aa1c17aa3d029ffd63d38d7119f8418c6460"),
    ("apple-v11-cardiorespiratory-range-render-oracle-v1", "7ed0c0e4130e48f0e9228195ed01d38cc5abd6895e820a076171531d79e88c76"),
    ("apple-v11-numeric-range-render-oracle-v1", "29ed93d7545dae2fc1155838cf759b761e461be6e1da877c612e7bf7cda1af3d"),
    ("apple-v11-symptoms-other-range-render-oracle-v1", "e5ee6a2659c82e88b3811bc24ddf3d894a81ce9e27167c4356a5346a8c2887da"),
    ("apple-v11-complete-range-render-oracle-v1", "02f65df934f3d5fcc6f67e48a3f5c077d59897ff93a750cdc86153169194d79c"),
])
func maintainedAppleV11RangeCombinedMatchesRegistry3Artifacts(fixtureName: String, digest: String) throws {
    struct Corpus: Decodable {
        struct Scenario: Decodable {
            struct Item: Decodable {
                let artifact_id: String
                let relative_path: String
                let media_type: String
                let write_mode: String
                let byte_count: Int
                let sha256: String
            }

            let request_utf8: String
            let items: [Item]
        }

        let cases: [Scenario]
    }
    let url = try #require(Bundle.module.url(
        forResource: fixtureName, withExtension: "json", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: url)
    try #require(sha256Hex(fixture) == digest)
    let corpus = try JSONDecoder().decode(Corpus.self, from: fixture)
    try #require(corpus.cases.count == (fixtureName.contains("-numeric-") ? 3 : 2) && corpus.cases[0].request_utf8.utf8.count > 4_096)
    let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
    defer { host.close() }
    let probes = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: corpus.cases[0].request_utf8, checkingCancellation: {
            probes.withLock { count in
                count += 1
                return count == 9
            }
        })
    }
    #expect(probes.withLock { $0 } == 9)
    for scenario in corpus.cases {
        let bytes = try host.plan(requestJSON: scenario.request_utf8)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: bytes)
        try #require(plan.items.count == 4 && scenario.items.count == 4)
        #expect(plan.total_byte_count == scenario.items.map(\.byte_count).reduce(0, +))
        for (artifact, expected) in zip(plan.items, scenario.items) {
            let content = try #require(Data(base64Encoded: artifact.content_base64))
            #expect(artifact.artifact_id == expected.artifact_id)
            #expect(artifact.relative_path == expected.relative_path)
            #expect(artifact.media_type == expected.media_type && artifact.write_mode == expected.write_mode)
            #expect(content.count == artifact.byte_count && artifact.byte_count == expected.byte_count)
            #expect(sha256Hex(content) == artifact.sha256 && artifact.sha256 == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11RangeCombinedCancelsAndRetriesOrganizedSubset() throws {
    let url = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-combined-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: Data(contentsOf: url))
    let fields = try JSONSerialization.jsonObject(with: Data(oracle.request_utf8.utf8))
    var request = try #require(fields as? [String: Any])
    let sourceDays: [[String: Any]] = [
        ["owner_date": "2026-11-01", "sleep_total_hours_bits": "401f382468acf135"],
        ["owner_date": "2026-11-02", "sleep_total_hours_bits": NSNull()],
    ]
    let output: [String: Any] = [
        "formats": ["obsidian_bases", "markdown", "csv"], "organize_formats_into_folders": true,
    ]
    request.merge([
        "interface_version": 2, "registry_version": 3,
        "registry_sha256": "0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337",
        "calendar_timezone": "UTC", "base_directory": "Health", "rollup_directory": "Rollups",
        "request_id": "v11-window-40", "session_id": "v11-window-session-40", "generated_at": "2030-02-01T12:00:00Z",
        "presentation": "native_sleep_total", "source_days": sourceDays, "output": output,
    ]) { _, replacement in replacement }
    let requestJSON = String(decoding: try JSONSerialization.data(withJSONObject: request), as: UTF8.self)
    let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
    defer { host.close() }
    let probes = OSAllocatedUnfairLock(initialState: 0)
    #expect(throws: CancellationError.self) {
        try host.plan(requestJSON: requestJSON, checkingCancellation: {
            probes.withLock { count in
                count += 1
                return count == 7
            }
        })
    }
    #expect(probes.withLock { $0 } == 7)
    let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: host.plan(requestJSON: requestJSON))
    #expect(plan.items.map(\.relative_path) == [
        "Health/Rollups/CSV/Range/2026-10-31_to_2026-11-03.csv",
        "Health/Rollups/Markdown/Range/2026-10-31_to_2026-11-03.md",
        "Health/Rollups/Bases/Range/2026-10-31_to_2026-11-03.md",
    ])
    #expect(plan.items.map(\.artifact_id) == [
        "ecf9ae4f858e67a46a9e3214c9751bf7f1ae04320e5ab07dd669e62c20351e31",
        "598bcf2e7c6241ae717ac439b980a5de6b648299f1055cdf5321ca5ea639d35d",
        "4ade738461d0f7b23770d6d27b548f68ca3858862e3eab4c19cf246cc9f33ddf",
    ])
    let bodies = try plan.items.map { try #require(Data(base64Encoded: $0.content_base64)) }
    #expect(bodies.map(sha256Hex) == [
        "044414f3f72f3d497fa8837bd3d83bf5fde8b959301f1c5ee7749922d04ea977",
        "a5942d3160e1f940beb0aa671228851aac4765d8a70174e78105a8e0b68c88ed",
        "e38e954ab9747632796a158dca2aa934054c5b1f865da1f70d5553eae09711d5",
    ])
    #expect(try host.plan(requestJSON: oracle.request_utf8) == Data(oracle.expected_plan_utf8.utf8))
}

@Test func packagedAppleV11RangeCombinedMatchesRetainedNativePlan() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-combined-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-combined-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "1dcdf033650b91de609b851b278cf8d25f93a4b39cfb9733ee64e70b84b1938c")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 900)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 10_556)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_545, 301, 2_112, 295, 1_849, 305, 1_253, 311])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 61582)
    try #require(sha256Hex(scriptBytes) == "66e9b9d4b84981576889758a2741ec5fdb6223bcb6cb535cd8c381e5b794bd50")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeCombined)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeCombined)
    let pathStem = "health/rollups/Range/2026-10-31_to_2026-11-03"
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let rawPlan = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(rawPlan["artifact_plan_version"] as? Int == 2)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "native-android-wake-date-render")
        #expect(plan.session_id == "native-android-wake-date")
        #expect(plan.total_byte_count == 6_759)
        #expect(plan.items.map(\.relative_path) == [".csv", ".json", ".md", "-bases.md"].map { pathStem + $0 })
        #expect(plan.items.map(\.media_type) == ["text/csv; charset=utf-8", "application/json",
                                              "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"])
        try #require(plan.items.count == 4)
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == body.count)
            #expect(body == result.hashedInputs[index * 2])
            #expect(item.sha256 == oracle.hash_offer_sha256[index * 2])
            #expect(item.artifact_id == oracle.hash_offer_sha256[index * 2 + 1])
        }
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    for invalid in [
        "{",
        "{\"formats\":[\"json\"]," + String(oracle.request_utf8.dropFirst()),
        "{\"request_id\":\"duplicate\"," + String(oracle.request_utf8.dropFirst()),
        "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst()),
        oracle.request_utf8.replacingOccurrences(of: "\"registry_version\":2", with: "\"registry_version\":3"),
    ] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    for exchange in [2, 7, 8] {
        #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: exchange))
        }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 8)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 8))
    }
    // Token 1 belonged to the first context's first completed positive request.
    let recovered = try first.execute(oracle.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == expected)
    #expect(recovered.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let retained: [(asset: String, route: AppleV8PlanTestRoute, counts: [Int])] = [
        ("apple-v11-sleep-range-json-plan-host", .wakeDateV11Range, [2_112, 295]),
        ("apple-v11-sleep-range-csv-plan-host", .wakeDateV11RangeCsv, [1_545, 301]),
        ("apple-v11-sleep-range-markdown-plan-host", .wakeDateV11RangeMarkdown, [1_849, 305]),
        ("apple-v11-sleep-range-bases-plan-host", .wakeDateV11RangeBases, [1_253, 311]),
    ]
    for entry in retained {
        let retainedFixtureURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let retainedOracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: Data(contentsOf: retainedFixtureURL))
        let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let retainedHost = try AppleV8PlanTestHost(script: retainedScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11RangeCombined)
        }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(retainedOracle.request_utf8) }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try retainedHost.execute(oracle.request_utf8) }
        let result = try retainedHost.execute(retainedOracle.request_utf8)
        #expect(result.plan == Data(retainedOracle.expected_plan_utf8.utf8))
        #expect(result.hashedInputs.map(\.count) == entry.counts)
        #expect(result.hashedInputs.map(sha256Hex) == retainedOracle.hash_offer_sha256)
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

private struct AppleV11DailyPlanHostOracle: Decodable {
    struct Owner: Decodable {
        let native_plan_index: Int
        let owner_date: String
        let oracle: AppleV11RangePlanOracle
    }
    let owners: [Owner]
}

@Test func packagedAppleV11DailyJsonMatchesRetainedNativeOwners() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "d7dfbf94f52504c4159e524f9e44419c664cdc9f623de0611cd77919ff6e035e")
    let oracle = try JSONDecoder().decode(AppleV11DailyPlanHostOracle.self, from: fixture)
    try #require(oracle.owners.map(\.native_plan_index) == [1, 5])
    try #require(oracle.owners.map(\.owner_date) == ["2026-11-01", "2026-11-02"])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 63270)
    try #require(sha256Hex(scriptBytes) == "9ef811ed16366dd87071dd36e00b25832477b0319bd9d93b0641eddfd4acda93")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyJson)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyJson)

    for (index, owner) in oracle.owners.enumerated() {
        let evidence = owner.oracle
        let bodySize = [562, 478][index]
        let request = Data(evidence.request_utf8.utf8)
        let expected = Data(evidence.expected_plan_utf8.utf8)
        try #require(evidence.hash_offer_bytes == [bodySize, 267])
        try #require(request.count == [843, 829][index])
        try #require(expected.count == [1_261, 1_149][index])
        try #require(sha256Hex(request) == evidence.request_sha256)
        try #require(sha256Hex(expected) == evidence.expected_plan_sha256)
        for host in [first, second] {
            let result = try host.execute(evidence.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            try #require(plan.items.count == 1)
            let item = try #require(plan.items.first)
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(plan.profile == "apple_health_data_v11")
            #expect(plan.request_id == "native-android-wake-date-render")
            #expect(plan.session_id == "native-android-wake-date")
            #expect(plan.total_byte_count == bodySize)
            #expect(item.relative_path == "health/\(owner.owner_date).json")
            #expect(item.media_type == "application/json")
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == bodySize)
            #expect(sha256Hex(body) == item.sha256)
            #expect(item.artifact_id == evidence.hash_offer_sha256[1])
            #expect(body == result.hashedInputs.first)
            #expect(body.last == 0x7d)
        }
    }
    let populated = oracle.owners[0].oracle
    let successfulEmpty = oracle.owners[1].oracle
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    for invalid in [
        "{",
        "{\"owner_date\":\"2026-11-02\"," + String(populated.request_utf8.dropFirst()),
        "{\"json_root\":{}," + String(populated.request_utf8.dropFirst()),
        populated.request_utf8.replacingOccurrences(of: "\"core_fallback\"", with: "\"profile_document\""),
        populated.request_utf8.replacingOccurrences(of: "\"not_requested\"", with: "\"complete\""),
        populated.request_utf8.replacingOccurrences(of: "\"{date}\"", with: "\"../{date}\""),
    ] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 2)) {
        try first.execute(populated.request_utf8, custody: .corruptDigest(exchange: 2))
    }
    // Token 1 belonged to the first context's first, populated request.
    let recovered = try first.execute(successfulEmpty.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == Data(successfulEmpty.expected_plan_utf8.utf8))
    #expect(recovered.hashedInputs.map(sha256Hex) == successfulEmpty.hash_offer_sha256)
    let interleaved = try second.execute(populated.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == Data(populated.expected_plan_utf8.utf8))

    let retained: [(asset: String, route: AppleV8PlanTestRoute)] = [
        ("apple-v11-sleep-range-combined-plan-host", .wakeDateV11RangeCombined),
        ("apple-v11-sleep-range-json-plan-host", .wakeDateV11Range),
        ("apple-v11-sleep-range-csv-plan-host", .wakeDateV11RangeCsv),
        ("apple-v11-sleep-range-markdown-plan-host", .wakeDateV11RangeMarkdown),
        ("apple-v11-sleep-range-bases-plan-host", .wakeDateV11RangeBases),
    ]
    for entry in retained {
        let retainedFixtureURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let rangeOracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: Data(contentsOf: retainedFixtureURL))
        let rangeScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let rangeHost = try AppleV8PlanTestHost(script: rangeScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: rangeScript, route: .wakeDateV11DailyJson)
        }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(rangeOracle.request_utf8) }
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try rangeHost.execute(populated.request_utf8) }
        let result = try rangeHost.execute(rangeOracle.request_utf8)
        #expect(result.plan == Data(rangeOracle.expected_plan_utf8.utf8))
        #expect(result.hashedInputs.map(\.count) == rangeOracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == rangeOracle.hash_offer_sha256)
    }
}

@Test func packagedAppleV11DailyCsvMatchesRetainedNativeOwners() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-csv-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-csv-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "6d47d10bc2e492971341a4e15a6e43ccd6277784be9fe6aa29e13777296ea99a")
    let oracle = try JSONDecoder().decode(AppleV11DailyPlanHostOracle.self, from: fixture)
    try #require(oracle.owners.map(\.native_plan_index) == [0, 4])
    try #require(oracle.owners.map(\.owner_date) == ["2026-11-01", "2026-11-02"])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 65603)
    try #require(sha256Hex(scriptBytes) == "4f46843189cdcb5f9a037ea8c0e77be45c2a67f86c43205d9486ca1d879c7bf0")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyCsv)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyCsv)

    for (index, owner) in oracle.owners.enumerated() {
        let evidence = owner.oracle
        let bodySize = [661, 621][index]
        let request = Data(evidence.request_utf8.utf8)
        let expected = Data(evidence.expected_plan_utf8.utf8)
        try #require(evidence.hash_offer_bytes == [bodySize, 273])
        try #require(request.count == [865, 849][index])
        try #require(expected.count == [1_399, 1_343][index])
        try #require(sha256Hex(request) == evidence.request_sha256)
        try #require(sha256Hex(expected) == evidence.expected_plan_sha256)
        for host in [first, second] {
            let result = try host.execute(evidence.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            try #require(plan.items.count == 1)
            let item = try #require(plan.items.first)
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(plan.profile == "apple_health_data_v11")
            #expect(plan.request_id == "native-android-wake-date-render")
            #expect(plan.session_id == "native-android-wake-date")
            #expect(plan.total_byte_count == bodySize)
            #expect(item.relative_path == "health/\(owner.owner_date).csv")
            #expect(item.media_type == "text/csv; charset=utf-8")
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == bodySize)
            #expect(sha256Hex(body) == item.sha256)
            #expect(item.artifact_id == evidence.hash_offer_sha256[1])
            #expect(body == result.hashedInputs.first)
            #expect(body.last == 0x0a)
        }
    }
    let populated = oracle.owners[0].oracle
    let successfulEmpty = oracle.owners[1].oracle
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    for invalid in [
        "{",
        "{\"owner_date\":\"2026-11-02\"," + String(populated.request_utf8.dropFirst()),
        "{\"csv_rows\":[]," + String(populated.request_utf8.dropFirst()),
        populated.request_utf8.replacingOccurrences(of: "\"8.25\"", with: "\"8.250\""),
        populated.request_utf8.replacingOccurrences(of: "\"core_fallback\"", with: "\"profile_document\""),
        populated.request_utf8.replacingOccurrences(of: "\"not_requested\"", with: "\"complete\""),
        populated.request_utf8.replacingOccurrences(of: "\"{date}\"", with: "\"../{date}\""),
    ] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 2)) {
        try first.execute(populated.request_utf8, custody: .corruptDigest(exchange: 2))
    }
    // Token 1 belonged to the first context's first, populated request.
    let recovered = try first.execute(successfulEmpty.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == Data(successfulEmpty.expected_plan_utf8.utf8))
    #expect(recovered.hashedInputs.map(sha256Hex) == successfulEmpty.hash_offer_sha256)
    let interleaved = try second.execute(populated.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == Data(populated.expected_plan_utf8.utf8))

    let jsonOracleURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-json-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let jsonScriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let jsonOracle = try JSONDecoder().decode(AppleV11DailyPlanHostOracle.self, from: Data(contentsOf: jsonOracleURL))
    let jsonScript = try String(contentsOf: jsonScriptURL, encoding: .utf8)
    let jsonHost = try AppleV8PlanTestHost(script: jsonScript, route: .wakeDateV11DailyJson)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyJson)
    }
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: jsonScript, route: .wakeDateV11DailyCsv)
    }
    for owner in jsonOracle.owners {
        let evidence = owner.oracle
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(evidence.request_utf8) }
        let retained = try jsonHost.execute(evidence.request_utf8)
        #expect(retained.plan == Data(evidence.expected_plan_utf8.utf8))
        #expect(retained.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
    }
    for owner in oracle.owners {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try jsonHost.execute(owner.oracle.request_utf8) }
    }
    #expect(try first.execute(populated.request_utf8).plan == Data(populated.expected_plan_utf8.utf8))
}

@Test func packagedAppleV11DailyMarkdownMatchesRetainedNativeOwners() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-markdown-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-markdown-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "2d15a284c8c61b83f299bdd6da70cd65e34dfe7c4e0f450b349e9003b4ebe90b")
    let oracle = try JSONDecoder().decode(AppleV11DailyPlanHostOracle.self, from: fixture)
    try #require(oracle.owners.map(\.native_plan_index) == [2, 6])
    try #require(oracle.owners.map(\.owner_date) == ["2026-11-01", "2026-11-02"])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 67492)
    try #require(sha256Hex(scriptBytes) == "2485a0b68497caa93330c4fcbc74b803c4adbf456722db5617608e9cbd1be154")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyMarkdown)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyMarkdown)

    for (index, owner) in oracle.owners.enumerated() {
        let evidence = owner.oracle
        let bodySize = [361, 293][index]
        let request = Data(evidence.request_utf8.utf8)
        let expected = Data(evidence.expected_plan_utf8.utf8)
        try #require(evidence.hash_offer_bytes == [bodySize, 277])
        try #require(request.count == [1_022, 1_006][index])
        try #require(expected.count == [1_003, 911][index])
        try #require(sha256Hex(request) == evidence.request_sha256)
        try #require(sha256Hex(expected) == evidence.expected_plan_sha256)
        for host in [first, second] {
            let result = try host.execute(evidence.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            try #require(plan.items.count == 1)
            let item = try #require(plan.items.first)
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(plan.profile == "apple_health_data_v11")
            #expect(plan.request_id == "native-android-wake-date-render")
            #expect(plan.session_id == "native-android-wake-date")
            #expect(plan.total_byte_count == bodySize)
            #expect(item.relative_path == "health/\(owner.owner_date).md")
            #expect(item.media_type == "text/markdown; charset=utf-8")
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == bodySize)
            #expect(sha256Hex(body) == item.sha256)
            #expect(item.artifact_id == evidence.hash_offer_sha256[1])
            #expect(body == result.hashedInputs.first)
            #expect(body.last == 0x0a)
        }
    }
    let populated = oracle.owners[0].oracle
    let successfulEmpty = oracle.owners[1].oracle
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    for invalid in [
        "{",
        "{\"owner_date\":\"2026-11-02\"," + String(populated.request_utf8.dropFirst()),
        "{\"markdown_body\":\"overridden\"," + String(populated.request_utf8.dropFirst()),
        populated.request_utf8.replacingOccurrences(of: "\"include_metadata\":false", with: "\"include_metadata\":true"),
        populated.request_utf8.replacingOccurrences(of: "\"8.25\"", with: "\"8.250\""),
        populated.request_utf8.replacingOccurrences(of: "\"core_fallback\"", with: "\"profile_document\""),
        populated.request_utf8.replacingOccurrences(of: "\"not_requested\"", with: "\"complete\""),
        populated.request_utf8.replacingOccurrences(of: "\"{date}\"", with: "\"../{date}\""),
    ] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 2)) {
        try first.execute(populated.request_utf8, custody: .corruptDigest(exchange: 2))
    }
    // Token 1 belonged to the first context's first, populated request.
    let recovered = try first.execute(successfulEmpty.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == Data(successfulEmpty.expected_plan_utf8.utf8))
    #expect(recovered.hashedInputs.map(sha256Hex) == successfulEmpty.hash_offer_sha256)
    let interleaved = try second.execute(populated.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == Data(populated.expected_plan_utf8.utf8))

    let retained: [(asset: String, route: AppleV8PlanTestRoute)] = [
        ("apple-v11-sleep-daily-json-plan-host", .wakeDateV11DailyJson),
        ("apple-v11-sleep-daily-csv-plan-host", .wakeDateV11DailyCsv),
    ]
    for entry in retained {
        let retainedOracleURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let retainedOracle = try JSONDecoder().decode(
            AppleV11DailyPlanHostOracle.self, from: Data(contentsOf: retainedOracleURL)
        )
        let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let retainedHost = try AppleV8PlanTestHost(script: retainedScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11DailyMarkdown)
        }
        for owner in oracle.owners {
            #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
                try retainedHost.execute(owner.oracle.request_utf8)
            }
        }
        for owner in retainedOracle.owners {
            let evidence = owner.oracle
            #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(evidence.request_utf8) }
            let result = try retainedHost.execute(evidence.request_utf8)
            #expect(result.plan == Data(evidence.expected_plan_utf8.utf8))
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
        }
    }
    #expect(try first.execute(populated.request_utf8).plan == Data(populated.expected_plan_utf8.utf8))
}

@Test func packagedAppleV11DailyBasesMatchesRetainedNativeOwners() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-bases-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-daily-bases-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "b434f3be8e61537057ebc2e0a6fff313e0a3e52b6341ed720e6bea72f272edce")
    let oracle = try JSONDecoder().decode(AppleV11DailyPlanHostOracle.self, from: fixture)
    try #require(oracle.owners.map(\.native_plan_index) == [3, 7])
    try #require(oracle.owners.map(\.owner_date) == ["2026-11-01", "2026-11-02"])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 69605)
    try #require(sha256Hex(scriptBytes) == "8dd2993031e2e3dedd6059c1b3204a64d08b26344dd29b3363a807be18f8091d")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyBases)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11DailyBases)

    for (index, owner) in oracle.owners.enumerated() {
        let evidence = owner.oracle
        let bodySize = [578, 528][index]
        let request = Data(evidence.request_utf8.utf8)
        let expected = Data(evidence.expected_plan_utf8.utf8)
        try #require(evidence.hash_offer_bytes == [bodySize, 283])
        try #require(request.count == [1_052, 1_036][index])
        try #require(expected.count == [1_297, 1_229][index])
        try #require(sha256Hex(request) == evidence.request_sha256)
        try #require(sha256Hex(expected) == evidence.expected_plan_sha256)
        for host in [first, second] {
            let result = try host.execute(evidence.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            try #require(plan.items.count == 1)
            let item = try #require(plan.items.first)
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(plan.profile == "apple_health_data_v11")
            #expect(plan.request_id == "native-android-wake-date-render")
            #expect(plan.session_id == "native-android-wake-date")
            #expect(plan.total_byte_count == bodySize)
            #expect(item.relative_path == "health/\(owner.owner_date)-bases.md")
            #expect(item.media_type == "text/markdown; charset=utf-8")
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == bodySize)
            #expect(sha256Hex(body) == item.sha256)
            #expect(item.artifact_id == evidence.hash_offer_sha256[1])
            #expect(body == result.hashedInputs.first)
            #expect(body.last == 0x0a)
        }
    }
    let populated = oracle.owners[0].oracle
    let successfulEmpty = oracle.owners[1].oracle
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    for invalid in [
        "{",
        "{\"owner_date\":\"2026-11-02\"," + String(populated.request_utf8.dropFirst()),
        "{\"bases_frontmatter_fields\":[]," + String(populated.request_utf8.dropFirst()),
        populated.request_utf8.replacingOccurrences(of: "\"archive_diagnostics\":null", with: "\"archive_diagnostics\":{}"),
        populated.request_utf8.replacingOccurrences(of: "\"bases_suffix\":\"-bases\"", with: "\"bases_suffix\":\"../alternate\""),
        populated.request_utf8.replacingOccurrences(of: "\"8.25\"", with: "\"8.250\""),
        populated.request_utf8.replacingOccurrences(of: "\"core_fallback\"", with: "\"profile_document\""),
        populated.request_utf8.replacingOccurrences(of: "\"not_requested\"", with: "\"complete\""),
        populated.request_utf8.replacingOccurrences(of: "\"{date}\"", with: "\"../{date}\""),
    ] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 2)) {
        try first.execute(populated.request_utf8, custody: .corruptDigest(exchange: 2))
    }
    // Token 1 belonged to the first context's first, populated request.
    let recovered = try first.execute(successfulEmpty.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == Data(successfulEmpty.expected_plan_utf8.utf8))
    #expect(recovered.hashedInputs.map(sha256Hex) == successfulEmpty.hash_offer_sha256)
    let interleaved = try second.execute(populated.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == Data(populated.expected_plan_utf8.utf8))

    let retained: [(asset: String, route: AppleV8PlanTestRoute)] = [
        ("apple-v11-sleep-daily-json-plan-host", .wakeDateV11DailyJson),
        ("apple-v11-sleep-daily-csv-plan-host", .wakeDateV11DailyCsv),
        ("apple-v11-sleep-daily-markdown-plan-host", .wakeDateV11DailyMarkdown),
    ]
    for entry in retained {
        let retainedOracleURL = try #require(Bundle.module.url(
            forResource: entry.asset + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
        ))
        let retainedScriptURL = try #require(Bundle.module.url(
            forResource: entry.asset, withExtension: "js", subdirectory: "Fixtures"
        ))
        let retainedOracle = try JSONDecoder().decode(
            AppleV11DailyPlanHostOracle.self, from: Data(contentsOf: retainedOracleURL)
        )
        let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
        let retainedHost = try AppleV8PlanTestHost(script: retainedScript, route: entry.route)
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: script, route: entry.route)
        }
        #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
            try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11DailyBases)
        }
        for owner in oracle.owners {
            #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
                try retainedHost.execute(owner.oracle.request_utf8)
            }
        }
        for owner in retainedOracle.owners {
            let evidence = owner.oracle
            #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(evidence.request_utf8) }
            let result = try retainedHost.execute(evidence.request_utf8)
            #expect(result.plan == Data(evidence.expected_plan_utf8.utf8))
            #expect(result.hashedInputs.map(\.count) == evidence.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == evidence.hash_offer_sha256)
        }
    }
    #expect(try first.execute(populated.request_utf8).plan == Data(populated.expected_plan_utf8.utf8))
}

@Test func packagedAppleV11FullPlanMatchesOriginalNativeArtifactPlan() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-full-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-full-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "e1c7115795abbdae41e8d609131dd2e10303ddeb0c3819ba09132e6de605211a")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 1_416)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 18_429)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [
        661, 273, 562, 267, 361, 277, 578, 283,
        621, 273, 478, 267, 293, 277, 528, 283,
        1_545, 301, 2_112, 295, 1_849, 305, 1_253, 311,
    ])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 73323)
    try #require(sha256Hex(scriptBytes) == "c21663ac9a99e96d3af1754f940d5a28a68ed730fbf305b9b33622168e35e876")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FullPlan)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FullPlan)
    let paths = ["health/2026-11-01", "health/2026-11-02", "health/rollups/Range/2026-10-31_to_2026-11-03"]
        .flatMap { stem in [".csv", ".json", ".md", "-bases.md"].map { stem + $0 } }
    let mediaTypes = ["text/csv; charset=utf-8", "application/json",
                      "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"]
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let raw = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(raw["artifact_plan_version"] as? Int == 2)
        #expect(raw["schema"] as? String == "healthmd.artifact_plan")
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "native-android-wake-date-render")
        #expect(plan.session_id == "native-android-wake-date")
        #expect(plan.total_byte_count == 10_841)
        #expect(plan.items.map(\.relative_path) == paths)
        try #require(plan.items.count == 12)
        try #require(result.hashedInputs.count == 24)
        try #require(oracle.hash_offer_sha256.count == 24)
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(item.media_type == mediaTypes[index % mediaTypes.count])
            #expect(item.write_mode == "overwrite")
            #expect(item.byte_count == body.count)
            #expect(body == result.hashedInputs[index * 2])
            #expect(item.sha256 == oracle.hash_offer_sha256[index * 2])
            #expect(item.artifact_id == oracle.hash_offer_sha256[index * 2 + 1])
        }
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    let invalidRequests = [
        "{",
        "{\"formats\":[\"json\"]," + String(oracle.request_utf8.dropFirst()),
        "{\"request_id\":\"duplicate\"," + String(oracle.request_utf8.dropFirst()),
        "{\"engine_pin\":\"rust\"," + String(oracle.request_utf8.dropFirst()),
        oracle.request_utf8.replacingOccurrences(of: "\"registry_version\":2", with: "\"registry_version\":3"),
        oracle.request_utf8.replacingOccurrences(of: "\"8.25\"", with: "\"8.250\""),
    ]
    for invalid in invalidRequests {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    for exchange in [8, 16, 24] {
        #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: exchange))
        }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 24)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 24))
    }
    let recovered = try first.execute(oracle.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(recovered.plan == expected)
    #expect(recovered.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
    let isolated = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(isolated.plan == expected)
    #expect(isolated.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)

    let retainedStem = "apple-v11-sleep-range-combined-plan-host"
    let retainedFixtureURL = try #require(Bundle.module.url(
        forResource: retainedStem + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let retainedScriptURL = try #require(Bundle.module.url(
        forResource: retainedStem, withExtension: "js", subdirectory: "Fixtures"
    ))
    let retainedOracle = try JSONDecoder().decode(
        AppleV11RangePlanOracle.self, from: Data(contentsOf: retainedFixtureURL)
    )
    let retainedScript = try String(contentsOf: retainedScriptURL, encoding: .utf8)
    let retained = try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11RangeCombined)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .wakeDateV11RangeCombined)
    }
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: retainedScript, route: .wakeDateV11FullPlan)
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(retainedOracle.request_utf8) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try retained.execute(oracle.request_utf8) }
    let retainedResult = try retained.execute(retainedOracle.request_utf8)
    #expect(retainedResult.plan == Data(retainedOracle.expected_plan_utf8.utf8))
    #expect(retainedResult.hashedInputs.map(sha256Hex) == retainedOracle.hash_offer_sha256)
}

@Test func packagedAppleV7HistoricalCsvMatchesRetainedNativeFallback() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-csv-plan-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-csv-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "553fb69e7203153f931ca769298d3589a195256854e5958459ba0bc32db160a3")
    let oracle = try JSONDecoder().decode(AppleV7HistoricalMixedPlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 946 && sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 1_131 && sha256Hex(expected) == oracle.expected_plan_sha256)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 51994)
    try #require(sha256Hex(scriptBytes) == "273b488b354dee725fe1cf5e912adc65ddc468731e69878d9923e342a004888a")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7Csv)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7Csv)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == [452, 285])
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body == result.hashedInputs.first)
        #expect(sha256Hex(body) == "0ed212f909c79ce3a36486a3bed05a3c24846ed3e4ca5d6cd71af6f282243312")
        #expect(item.artifact_id == "e466315b805897924f58422aab3be48ec6eb72b315606887deb9b9c228c859ac")
        #expect(item.relative_path == "Health/CSV/2026-07-25.csv")
        #expect(item.write_mode == "overwrite")
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 1_025))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let refused = "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst())
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(refused) }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    #expect(try second.execute(oracle.request_utf8, custody: .interleavedExecution).plan == expected)
}

@Test func packagedAppleV7HistoricalFourFormatsMatchArchivedNativePlan() throws {
    let stem = "apple-v7-historical-four-format-plan-host"
    let fixtureURL = try #require(Bundle.module.url(
        forResource: stem + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: stem, withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "7ff3c5af0e5072880007f040ad90d04b2ced92ca1e6bfb12285f25e84d0a6d7f")
    let oracle = try JSONDecoder().decode(AppleV7HistoricalMixedPlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 4_664 && sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 4_123 && sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [452, 285, 452, 280, 604, 299, 488, 291])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 76379)
    try #require(sha256Hex(scriptBytes) == "30f56c037f50214978597308dfb3479ec06680b199c4086a1c8f032306ee59e4")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7FourFormats)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7FourFormats)

    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v7")
        #expect(plan.total_byte_count == 1_996)
        #expect(plan.items.map(\.relative_path) == [
            "Health/CSV/2026-07-25.csv", "Health/JSON/2026-07-25.json",
            "Health/Markdown/2026-07-25.md", "Health/Bases/2026-07-25.md",
        ])
        #expect(plan.items.map(\.write_mode) == ["overwrite", "overwrite", "markdown_merge", "overwrite"])
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(body == result.hashedInputs[index * 2])
            #expect(body.count == item.byte_count)
            #expect(sha256Hex(body) == item.sha256)
            #expect(sha256Hex(result.hashedInputs[index * 2 + 1]) == item.artifact_id)
        }
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 3_073))
    }
    let fields = try JSONDecoder().decode([String: String].self, from: request)
    var crossed = fields
    let bases = try #require(crossed["bases"])
    var child = try #require(JSONSerialization.jsonObject(with: Data(bases.utf8)) as? [String: Any])
    child["session_id"] = "crossed-session"
    crossed["bases"] = String(decoding: try JSONSerialization.data(withJSONObject: child), as: UTF8.self)
    let crossedRequest = String(decoding: try JSONEncoder().encode(crossed), as: UTF8.self)
    for invalid in ["{", crossedRequest, "{\"engine\":\"rust\"," + String(oracle.request_utf8.dropFirst())] {
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    for exchange in [1, 4, 6, 8] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    let interleaved = try second.execute(oracle.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == expected)
    #expect(interleaved.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .historicalV7Csv)
    }
}

private struct AppleV7StructuralPlanFixture: Decodable {
    let schema: String
    let cases: [AppleV7HistoricalMixedPlanOracle]
}

@Test func packagedAppleV7StructuralFourFormatsMatchThreeNativePlans() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-structural-four-format-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-historical-structural-four-format-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let bytes = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(bytes) == "db56468fb279964a4b71b8c3ab9014a6df43595a34bacecaaba2204be3dee9a1")
    let fixture = try JSONDecoder().decode(AppleV7StructuralPlanFixture.self, from: bytes)
    try #require(fixture.schema == "healthmd.test_apple_v7_historical_structural_four_format_v1")
    try #require(fixture.cases.count == 3)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 76432)
    try #require(sha256Hex(scriptBytes) == "d2e6e888a72fdb0dd521aedb347508a7474e8749bf4738a76b756ad3243d8976")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .historicalV7StructuralFourFormats)
    let second = try AppleV8PlanTestHost(script: script, route: .historicalV7StructuralFourFormats)
    let expectedDates = ["2026-07-25", "2026-12-31", "2028-02-29"]
    let requestSizes = [4_727, 4_682, 4_811]
    let resultSizes = [4_123, 4_091, 4_221]

    for (index, oracle) in fixture.cases.enumerated() {
        let request = Data(oracle.request_utf8.utf8)
        let expected = Data(oracle.expected_plan_utf8.utf8)
        try #require(request.count == requestSizes[index] && sha256Hex(request) == oracle.request_sha256)
        try #require(expected.count == resultSizes[index] && sha256Hex(expected) == oracle.expected_plan_sha256)
        let day = expectedDates[index]
        for host in [first, second] {
            let result = try host.execute(oracle.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
            #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            #expect(plan.profile == "apple_health_data_v7")
            #expect(plan.items.map(\.relative_path) == [
                "Health/CSV/\(day).csv", "Health/JSON/\(day).json",
                "Health/Markdown/\(day).md", "Health/Bases/\(day).md",
            ])
            #expect(plan.items.map(\.write_mode) == ["overwrite", "overwrite", "markdown_merge", "overwrite"])
            #expect(plan.total_byte_count == plan.items.map(\.byte_count).reduce(0, +))
            for (ordinal, item) in plan.items.enumerated() {
                let body = try #require(Data(base64Encoded: item.content_base64))
                #expect(body.count == item.byte_count && body == result.hashedInputs[ordinal * 2])
                #expect(sha256Hex(body) == item.sha256)
                #expect(sha256Hex(result.hashedInputs[ordinal * 2 + 1]) == item.artifact_id)
            }
        }
    }

    let largest = fixture.cases[2]
    let realFields = try JSONDecoder().decode([String: String].self, from: Data(largest.request_utf8.utf8))
    for control in [("csv", "csv_presentation", "format_directory", "../CSV"),
                    ("json_markdown", "markdown_presentation", "title", "wrong-owner"),
                    ("bases", "bases_presentation", "bases_suffix", "wrong-suffix")] {
        var fields = realFields
        let original = try #require(realFields[control.0])
        var child = try #require(JSONSerialization.jsonObject(with: Data(original.utf8)) as? [String: Any])
        var presentation = try #require(child[control.1] as? [String: Any])
        presentation[control.2] = control.3
        child[control.1] = presentation
        // Preserve the original exact decimal and binary64 spellings. Both are strings in this envelope.
        fields[control.0] = String(decoding: try JSONSerialization.data(withJSONObject: child), as: UTF8.self)
        let invalid = String(decoding: try JSONEncoder().encode(fields), as: UTF8.self)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(invalid) }
    }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 3_073))
    }
    let expected = Data(largest.expected_plan_utf8.utf8)
    for exchange in [1, 4, 8] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(largest.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(largest.request_utf8).plan == expected)
    }
    let interleaved = try second.execute(largest.request_utf8, custody: .interleavedExecution)
    #expect(interleaved.plan == expected)
    #expect(interleaved.hashedInputs.map(sha256Hex) == largest.hash_offer_sha256)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .historicalV7FourFormats)
    }
}

private struct AppleV7MaintainedStepsHostFixture: Decodable {
    struct Source: Decodable {
        let request_sha256: String
        let expected_plan_sha256: String
        let hash_offer_byte_counts: [Int]
        let hash_offer_sha256: [String]
    }
    let source: Source
    let request_utf8: String
    let expected_plan_utf8: String
}

@Test func packagedAppleV7MaintainedStepsMatchActualNativeOverwrite() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "9e0524f58240170d5472b39bcfdeb2ae21c0286c161dde24f4cc2e55dbb074ca")
    let oracle = try JSONDecoder().decode(AppleV7MaintainedStepsHostFixture.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 4_267 && sha256Hex(request) == oracle.source.request_sha256)
    try #require(expected.count == 953 && sha256Hex(expected) == oracle.source.expected_plan_sha256)
    try #require(oracle.source.hash_offer_byte_counts == [358, 231])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 62885)
    try #require(sha256Hex(scriptBytes) == "6aead384d4a95b7eb96b2f51fb90748576eeb8bf8f0af939539f9ffd10fa4f0e")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJson)
    let second = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJson)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.source.hash_offer_byte_counts)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.source.hash_offer_sha256)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        try #require(plan.items.count == 1)
        let item = plan.items[0]
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(plan.profile == "apple_health_data_v7")
        #expect(plan.total_byte_count == 358 && item.byte_count == 358)
        #expect(item.relative_path == "Health/2026-03-15.json")
        #expect(item.write_mode == "overwrite")
        #expect(item.media_type == "application/json")
        #expect(body == result.hashedInputs.first && sha256Hex(body) == item.sha256)
        #expect(sha256Hex(result.hashedInputs[1]) == item.artifact_id)
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 4_097))
    }
    var outer = try #require(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let configText = try #require(outer["render_configuration"] as? String)
    var configuration = try #require(JSONSerialization.jsonObject(with: Data(configText.utf8)) as? [String: Any])
    configuration["write_mode"] = "update"
    outer["render_configuration"] = String(decoding: try JSONSerialization.data(withJSONObject: configuration), as: UTF8.self)
    let historicalUpdate = String(decoding: try JSONSerialization.data(withJSONObject: outer), as: UTF8.self)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(historicalUpdate) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }
    #expect(try second.execute(oracle.request_utf8, custody: .interleavedExecution).plan == expected)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .historicalV7FourFormats)
    }
}

private struct AppleV7MaintainedStepsVariants: Decodable {
    struct Variant: Decodable {
        let id: String
        let steps_decimal: String
        let request_utf8: String
        let request_sha256: String
        let expected_plan_utf8: String
        let expected_plan_sha256: String
        let hash_offer_byte_counts: [Int]
        let hash_offer_sha256: [String]
    }
    let cases: [Variant]
}

@Test func packagedAppleV7MaintainedStepsMatchesLockedRustQuantityVariants() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-variants-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "0e03c7c67acbd7fbd55dbce3fa2d88d81e4fcf68616812176c7d2f4191c84b94")
    let variants = try JSONDecoder().decode(AppleV7MaintainedStepsVariants.self, from: fixture)
    #expect(variants.cases.map(\.id) == ["zero-steps", "binary64-contiguous-bound", "swift-int64-max"])
    #expect(variants.cases.map(\.steps_decimal) == ["0", "9007199254740992", "9223372036854775807"])
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let host = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJson)
    for variant in variants.cases {
        let expected = Data(variant.expected_plan_utf8.utf8)
        try #require(sha256Hex(Data(variant.request_utf8.utf8)) == variant.request_sha256)
        try #require(sha256Hex(expected) == variant.expected_plan_sha256)
        let result = try host.execute(variant.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == variant.hash_offer_byte_counts)
        #expect(result.hashedInputs.map(sha256Hex) == variant.hash_offer_sha256)
    }
}

@Test func packagedAppleV7MaintainedStepsMatchesLockedRustCivilIdentity() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-civil-v2", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "0104238e97c75cb39a7d49c146924aa79d976fc7e85ee142bf7e9bb5a997db05")
    let variants = try JSONDecoder().decode(AppleV7MaintainedStepsVariants.self, from: fixture)
    #expect(variants.cases.count == 3)
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let host = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJson)
    for variant in variants.cases {
        let expected = Data(variant.expected_plan_utf8.utf8)
        try #require(sha256Hex(Data(variant.request_utf8.utf8)) == variant.request_sha256)
        try #require(sha256Hex(expected) == variant.expected_plan_sha256)
        let result = try host.execute(variant.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == variant.hash_offer_byte_counts)
        #expect(result.hashedInputs.map(sha256Hex) == variant.hash_offer_sha256)
    }
}

private struct AppleV7MaintainedStepsRangeFixture: Decodable {
    struct Row: Decodable {
        let owner_dates: [String]
        let request_utf8: String
        let request_sha256: String
        let expected_plan_utf8: String
        let expected_plan_sha256: String
        let hash_offer_byte_counts: [Int]
        let hash_offer_sha256: [String]
    }
    let `case`: Row
}

@Test func packagedAppleV7MaintainedStepsRangeMatchesLockedRustAndPreservesSingleton() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-range-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-range-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "a09c399a932326b38b6aee5e84825334ec6d4614255323fb5af6f09722171448")
    let row = try JSONDecoder().decode(AppleV7MaintainedStepsRangeFixture.self, from: fixture).`case`
    let request = Data(row.request_utf8.utf8)
    let expected = Data(row.expected_plan_utf8.utf8)
    try #require(request.count == 6_611 && sha256Hex(request) == row.request_sha256)
    try #require(expected.count == 1_723 && sha256Hex(expected) == row.expected_plan_sha256)
    try #require(row.owner_dates == ["2026-03-15", "2026-03-16"])
    try #require(row.hash_offer_byte_counts == [358, 231, 355, 231])
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let scriptBytes = Data(script.utf8)
    try #require(scriptBytes.count == 63062)
    try #require(sha256Hex(scriptBytes) == "911ad26d572a20639c7ce3f330e5a891eac3f9f6a1ee8a7d10a698331c8bb944")
    let first = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJsonRange)
    let second = try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJsonRange)
    for host in [first, second] {
        let result = try host.execute(row.request_utf8)
        try #require(result.plan == expected)
        try #require(result.hashedInputs.map(\.count) == row.hash_offer_byte_counts)
        #expect(result.hashedInputs.map(sha256Hex) == row.hash_offer_sha256)
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        try #require(plan.items.count == 2)
        #expect(plan.profile == "apple_health_data_v7" && plan.total_byte_count == 713)
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            #expect(item.relative_path == "Health/\(row.owner_dates[index]).json")
            #expect(item.write_mode == "overwrite" && item.media_type == "application/json")
            #expect(item.byte_count == body.count && body == result.hashedInputs[index * 2])
            #expect(sha256Hex(body) == item.sha256)
            #expect(sha256Hex(result.hashedInputs[index * 2 + 1]) == item.artifact_id)
        }
    }

    let crossed = row.request_utf8.replacingOccurrences(of: "2026-03-16", with: "2026-03-15")
    try #require(crossed != row.request_utf8)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(crossed) }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 4_097))
    }
    for exchange in [1, 2, 3, 4] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(row.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(row.request_utf8).plan == expected)
    }
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: script, route: .maintainedV7StepsJson)
    }

    let singletonFixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let singletonScriptURL = try #require(Bundle.module.url(
        forResource: "apple-v7-maintained-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let singletonFixture = try Data(contentsOf: singletonFixtureURL)
    try #require(sha256Hex(singletonFixture) == "9e0524f58240170d5472b39bcfdeb2ae21c0286c161dde24f4cc2e55dbb074ca")
    let original = try JSONDecoder().decode(AppleV7MaintainedStepsHostFixture.self, from: singletonFixture)
    let singletonScript = try String(contentsOf: singletonScriptURL, encoding: .utf8)
    let singleton = try AppleV8PlanTestHost(script: singletonScript, route: .maintainedV7StepsJson)
    #expect(throws: AppleV8PlanHostFailure.invalidBundle) {
        try AppleV8PlanTestHost(script: singletonScript, route: .maintainedV7StepsJsonRange)
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try singleton.execute(row.request_utf8) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try second.execute(original.request_utf8) }
    let originalResult = try singleton.execute(original.request_utf8)
    try #require(originalResult.plan.count == 953 && originalResult.plan == Data(original.expected_plan_utf8.utf8))
    #expect(sha256Hex(originalResult.plan) == original.source.expected_plan_sha256)
    #expect(originalResult.hashedInputs.map(\.count) == original.source.hash_offer_byte_counts)
    #expect(originalResult.hashedInputs.map(sha256Hex) == original.source.hash_offer_sha256)
}

private struct AppleV8FallbackBasesOracle: Decodable {
    struct Case: Decodable {
        struct Observed: Decodable {
            let configuration_utf8: String
            let semantic_result_utf8: String
            let batch_utf8: String
            let plan: Plan

            func request(semantic: String? = nil) -> String {
                #"""
                {"configuration":\#(configuration_utf8),"semantic_result":\#(semantic ?? semantic_result_utf8),"batch":\#(batch_utf8)}
                """#
            }
        }
        let id: String
        let observed: Observed
    }

    struct Plan: Decodable, Equatable {
        struct Item: Decodable, Equatable {
            let artifact_id: String
            let relative_path: String
            let media_type: String
            let write_mode: String
            let content_base64: String
            let byte_count: Int
            let sha256: String
        }
        let schema: String
        let artifact_plan_version: Int
        let request_id: String
        let session_id: String
        let profile: String
        let items: [Item]
        let total_byte_count: Int
    }

    let schema: String
    let schema_version: Int
    let source_fixture_sha256: String
    let cases: [Case]
}

@Test func packagedAppleV8FallbackBasesMatchesBothRetainedRustPlans() throws {
    let resources = "Fixtures"
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-fallback-bases-rust-oracle-v1", withExtension: "json", subdirectory: resources
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v8-fallback-bases-plan-host", withExtension: "js", subdirectory: resources
    ))
    let fixtureBytes = try Data(contentsOf: fixtureURL)
    try #require(fixtureBytes.count == 9_736)
    try #require(sha256Hex(fixtureBytes) == "51b9a79039ee5e653ffff31b3a9c7745974954bc0454e42226285f37cabf99a0")
    let fixture = try JSONDecoder().decode(AppleV8FallbackBasesOracle.self, from: fixtureBytes)
    try #require(fixture.schema == "healthmd.migration.apple_v8_fallback_bases_rust")
    try #require(fixture.schema_version == 1)
    try #require(fixture.source_fixture_sha256 == "0938986585652b3df4734ed52b3e8b8be3e6122837fb947f83a764e8c56447a2")
    try #require(fixture.cases.map(\.id) == ["archived-control", "leap-day-precise-steps"])

    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(scriptBytes.count == 60094)
    try #require(sha256Hex(scriptBytes) == "f94f3f1856b57aadc84d0836fd35bec68bfacf537f6eb931e9767beb52e77b77")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .fallbackV8Bases)
    let second = try AppleV8PlanTestHost(script: script, route: .fallbackV8Bases)
    let requestLengths = [3_093, 3_145]
    let requestDigests = [
        "61bb22b031b88b56658c9341877498dba6ab287031e580a7152e902c62ed5b2c",
        "c43913e897921d51f0cc171cd49c177f7c1da68bf10c710993c70019f0e84e02",
    ]
    let bodyLengths = [488, 500]
    let identityLengths = [291, 303]

    for (index, row) in fixture.cases.enumerated() {
        let original = row.observed
        let request = original.request()
        try #require(request.utf8.count == requestLengths[index])
        try #require(sha256Hex(Data(request.utf8)) == requestDigests[index])
        let expected = try #require(original.plan.items.first)
        try #require(original.plan.items.count == 1)
        let body = try #require(Data(base64Encoded: expected.content_base64))
        #expect(body.count == bodyLengths[index])
        #expect(sha256Hex(body) == expected.sha256)

        var prior: Data?
        for host in [first, second] {
            let result = try host.execute(request)
            #expect(result.hashedInputs.map(\.count) == [bodyLengths[index], identityLengths[index]])
            #expect(result.hashedInputs.map(sha256Hex) == [expected.sha256, expected.artifact_id])
            #expect(result.hashedInputs.first == body)
            #expect(try JSONDecoder().decode(AppleV8FallbackBasesOracle.Plan.self, from: result.plan) == original.plan)
            let content = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
            #expect(Set(content.keys) == ["schema", "artifact_plan_version", "request_id", "session_id",
                                          "profile", "items", "total_byte_count"])
            let rows = try #require(content["items"] as? [[String: Any]])
            let actual = try #require(rows.first)
            #expect(Set(actual.keys) == ["artifact_id", "relative_path", "media_type", "write_mode",
                                         "content_base64", "byte_count", "sha256"])
            if let prior { #expect(result.plan == prior) }
            prior = result.plan
        }
    }

    let original = fixture.cases[0].observed
    let request = original.request()
    let crossed = original.semantic_result_utf8.replacingOccurrences(
        of: original.plan.session_id, with: "wrong-synthetic-session"
    )
    try #require(crossed != original.semantic_result_utf8)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(original.request(semantic: crossed)) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "a", count: 8_193))
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 2)) {
        try first.execute(request, custody: .corruptDigest(exchange: 2))
    }
    #expect(try first.execute(request).plan == second.execute(request).plan)
}

private struct AppleV8SavedBasesOverwriteOracle: Decodable {
    let schema: String
    let version: Int
    let formal_receipt_sha256: String
    let native_capture_sha256: String
    let request_utf8: String
    let expected_plan_utf8: String
}

@Test func packagedAppleV8SavedBasesOverwriteKeepsExactNativeWinner() throws {
    let stem = "apple-v8-saved-bases-overwrite"
    let oracleURL = try #require(Bundle.module.url(
        forResource: stem + "-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(HealthMdAppleV8SavedBasesOverwriteShadowHost.packagedBundleURL)
    let bytes = try Data(contentsOf: oracleURL)
    try #require(bytes.count == 9_398)
    try #require(sha256Hex(bytes) == "ad360f348cc64a2db88e860994cd942642d99d32582f7bc9cee2ac843d3c6170")
    let oracle = try JSONDecoder().decode(AppleV8SavedBasesOverwriteOracle.self, from: bytes)
    try #require(oracle.schema == "healthmd.migration_apple_v8_saved_bases_overwrite_oracle" && oracle.version == 1)
    try #require(oracle.formal_receipt_sha256 == "f6c8f34133a1b692b66bf920a40f52e9c0216bec9700a6305a106a87f5edcfc7")
    try #require(oracle.native_capture_sha256 == "52b30557ce73d939ebf874d000a090a5874ca6dc22b41d5ecc0b267eee03fbc9")
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(request.count == 6_557)
    try #require(sha256Hex(request) == "5ea4acb0c0d3c33311540b8acef9ff263d085db3d06ebeadc63ed1f9a7419074")
    try #require(expected.count == 1_157)
    try #require(sha256Hex(expected) == "91fb263acf479aa36c6d6b6c0241ae181675335dce904b7361a4bc56e662b9b9")
    let plan = try JSONDecoder().decode(AppleV8FallbackBasesOracle.Plan.self, from: expected)
    try #require(plan.items.count == 1)
    let item = try #require(plan.items.first)
    let body = try #require(Data(base64Encoded: item.content_base64))
    #expect(item.relative_path == "Health/Bases/2026-07-25.md")
    #expect(item.media_type == "text/markdown; charset=utf-8")
    #expect(item.write_mode == "overwrite")
    #expect(item.byte_count == 466 && plan.total_byte_count == 466)
    #expect(item.sha256 == "67bbe7a0f3515ad0d6ba28e9efea6b2157240a7c259c751fad3e1faaf734c835")
    #expect(item.artifact_id == "dc6af94c9b92e45e41dec9833e862a22119d563cae5140c8f42d43ccebd369eb")
    #expect(body.count == item.byte_count && sha256Hex(body) == item.sha256)

    let scriptBytes = try Data(contentsOf: scriptURL)
    // package-apple --check verifies the generated asset against this exact source.
    try #require(!scriptBytes.isEmpty && scriptBytes.count < 96_000)
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let first = try AppleV8PlanTestHost(script: script, route: .savedV8BasesOverwrite)
    let second = try AppleV8PlanTestHost(script: script, route: .savedV8BasesOverwrite)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8, custody: .interleavedExecution)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map { $0.count } == [466, 291])
        #expect(result.hashedInputs.map(sha256Hex) == [item.sha256, item.artifact_id])
        #expect(result.hashedInputs.first == body)
    }

    // Cross only the bound envelope ID. Nested frames retain the real ID.
    let crossed = oracle.request_utf8.replacingOccurrences(
        of: #""request_id":"synthetic-v8-bases-owner-request""#,
        with: #""request_id":"foreign-request""#
    )
    try #require(crossed != oracle.request_utf8)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(crossed) }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 4_097))
    }
    for exchange in [1, 2] {
        #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
            try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: exchange))
        }
        #expect(try first.execute(oracle.request_utf8).plan == expected)
    }

    let maintained = try HealthMdAppleV8SavedBasesOverwriteShadowHost()
    let independent = try HealthMdAppleV8SavedBasesOverwriteShadowHost()
    defer { maintained.close(); independent.close() }
    #expect(try maintained.plan(requestJSON: oracle.request_utf8) == expected)
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try maintained.plan(requestJSON: crossed)
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try maintained.plan(requestJSON: String(repeating: "é", count: 4_097))
    }
    #expect(try maintained.plan(requestJSON: oracle.request_utf8) == expected)
    maintained.close()
    maintained.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try maintained.plan(requestJSON: oracle.request_utf8)
    }
    #expect(try independent.plan(requestJSON: oracle.request_utf8) == expected)
}

@Test func packagedAppleV11FRangeJsonMatchesActualPlannerCapture() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-range-json-shadow-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-range-json-shadow-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "c4d9d39fa32f1fa8247417815ad735dd25c6663b23ece8f49091a4bc780d1417")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_617, 2_170, 3_919, 2_716, 310])
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(sha256Hex(scriptBytes) == "f7bcbf8f0241b9107d4116da01c9df5b531030c4542ec36588693dd5297122f5")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let frames = try JSONDecoder().decode([String].self, from: request)

    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FRangeJson)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FRangeJson)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        #expect(Array(result.hashedInputs.prefix(3)) == frames.map { Data($0.utf8) })
        let raw = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(raw["artifact_plan_version"] as? Int == 2)
        #expect(raw["schema"] as? String == "healthmd.artifact_plan")
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "apple-v11-live-range-json-probe")
        #expect(plan.session_id == "apple-v11-live-range-json-probe-session")
        #expect(plan.total_byte_count == 2_716)
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(item.relative_path == "Health/Rollups/Range/2026-10-31_to_2026-11-03.json")
        #expect(item.media_type == "application/json")
        #expect(item.write_mode == "overwrite")
        #expect(item.byte_count == 2_716)
        #expect(body.count == 2_716)
        #expect(sha256Hex(body) == item.sha256)
        #expect(body == result.hashedInputs.dropFirst(3).first)
        #expect(item.artifact_id == result.hashedInputs.last.map(sha256Hex))
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 6_145))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let invalidFrames = [
        (0, "\"profile_revision\":2", "\"profile_revision\":3"),
        (1, "4020800000000000", "4020900000000000"),
        (2, "\"final_batch\":true", "\"final_batch\":null"),
    ]
    for (index, match, replacement) in invalidFrames {
        var changed = frames
        changed[index] = changed[index].replacingOccurrences(of: match, with: replacement)
        try #require(changed[index] != frames[index])
        let invalidRequest = String(decoding: try JSONEncoder().encode(changed), as: UTF8.self)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
            try first.execute(invalidRequest, expectedRejectedHashCount: index + 1)
        }
    }
    #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: 5)) {
        try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: 5))
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 5)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 5))
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

@Test func packagedAppleV11FDailyJsonMatchesActualPlannerCapture() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-daily-json-shadow-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-daily-json-shadow-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "81a918b32730d8ab7fcb805907c0d1b7094c20ff214c5a489bfd81bb009a4227")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_617, 3_919, 601, 282, 480, 282])

    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(sha256Hex(scriptBytes) == "5bdd7a55b5886077ab3a02491ea8d3e5afb73d9df3a00b21d547c699ffecc110")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let frames = try JSONDecoder().decode([String].self, from: request)
    try #require(frames.count == 2)

    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FDailyJson)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FDailyJson)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        try #require(result.hashedInputs.count == 6)
        #expect(Array(result.hashedInputs.prefix(2)) == frames.map { Data($0.utf8) })
        let raw = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(raw["artifact_plan_version"] as? Int == 2)
        #expect(raw["schema"] as? String == "healthmd.artifact_plan")
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "apple-v11-live-range-json-probe")
        #expect(plan.session_id == "apple-v11-live-range-json-probe-session")
        #expect(plan.total_byte_count == 1_081)
        #expect(plan.items.map(\.relative_path) == ["Health/2026-11-01.json", "Health/2026-11-02.json"])
        #expect(plan.items.map(\.byte_count) == [601, 480])
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            let offer = 2 + index * 2
            #expect(item.media_type == "application/json")
            #expect(item.write_mode == "overwrite")
            #expect(body == result.hashedInputs[offer])
            #expect(item.sha256 == sha256Hex(body))
            #expect(item.artifact_id == sha256Hex(result.hashedInputs[offer + 1]))
            #expect(body.last == 0x7d)
        }
    }

    let reversed = String(decoding: try JSONEncoder().encode(Array(frames.reversed())), as: UTF8.self)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(reversed) }
    let invalidFrames = [
        (0, "\"profile_revision\":2", "\"profile_revision\":3"),
        (1, "\"owner_date\":\"2026-11-01\"", "\"owner_date\":\"2026-11-02\""),
        (1, "\"final_batch\":true", "\"final_batch\":null"),
    ]
    for (index, match, replacement) in invalidFrames {
        var changed = frames
        changed[index] = changed[index].replacingOccurrences(of: match, with: replacement)
        try #require(changed[index] != frames[index])
        let invalidRequest = String(decoding: try JSONEncoder().encode(changed), as: UTF8.self)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
            try first.execute(invalidRequest, expectedRejectedHashCount: index + 1)
        }
    }
    #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: 6)) {
        try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: 6))
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 6)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 6))
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

@Test func maintainedAppleV11FullJSONMatchesRawRustPlanAfterCancellation() throws {
    let url = try #require(Bundle.module.url(
        forResource: "apple-v11-f-full-json-shadow-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: url)
    try #require(sha256Hex(fixture) == "c85c3548d54455f30ea5170538fd39d2c89320e0df2c48e1e121c53450931e07")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 6_210 && sha256Hex(expected) == oracle.expected_plan_sha256)
    let host = try HealthMdAppleV11FullJSONShadowHost()
    defer { host.close() }
    #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
        try host.plan(requestJSON: "[]")
    }
    for exchange in [3, 11] {
        let probes = OSAllocatedUnfairLock(initialState: 0)
        #expect(throws: CancellationError.self) {
            try host.plan(requestJSON: oracle.request_utf8, checkingCancellation: {
                probes.withLock { count in
                    count += 1
                    return count == exchange + 1
                }
            })
        }
        #expect(probes.withLock { $0 } == exchange + 1)
        #expect(try host.plan(requestJSON: oracle.request_utf8) == expected)
    }
    host.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try host.plan(requestJSON: oracle.request_utf8)
    }
}

@Test func packagedAppleV11FFullJsonMatchesRawRustPlan() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-full-json-shadow-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-full-json-shadow-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "c85c3548d54455f30ea5170538fd39d2c89320e0df2c48e1e121c53450931e07")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(expected.count == 6_210)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_617, 2_170, 3_919, 2_716, 310, 1_617, 3_919, 601, 282, 480, 282])

    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(sha256Hex(scriptBytes) == "f28b1761a384aa703db18f2ca3e4140a932e56f2cffda071a5621957ed83f4f1")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let frames = try JSONDecoder().decode([String].self, from: request)
    try #require(frames.count == 3)

    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FFullJson)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FFullJson)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        try #require(result.hashedInputs.count == 11)
        #expect(Array(result.hashedInputs.prefix(3)) == frames.map { Data($0.utf8) })
        #expect(result.hashedInputs[5] == Data(frames[0].utf8))
        #expect(result.hashedInputs[6] == Data(frames[2].utf8))
        let raw = try #require(JSONSerialization.jsonObject(with: result.plan) as? [String: Any])
        #expect(raw["artifact_plan_version"] as? Int == 2)
        #expect(raw["schema"] as? String == "healthmd.artifact_plan")
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "apple-v11-live-range-json-probe")
        #expect(plan.session_id == "apple-v11-live-range-json-probe-session")
        #expect(plan.total_byte_count == 3_797)
        #expect(plan.items.map(\.relative_path) == [
            "Health/2026-11-01.json", "Health/2026-11-02.json",
            "Health/Rollups/Range/2026-10-31_to_2026-11-03.json",
        ])
        #expect(plan.items.map(\.byte_count) == [601, 480, 2_716])
        try #require(plan.items.count == 3)
        let artifactOffers = [7, 9, 3]
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            let offer = artifactOffers[index]
            #expect(item.media_type == "application/json")
            #expect(item.write_mode == "overwrite")
            #expect(body == result.hashedInputs[offer])
            #expect(item.sha256 == sha256Hex(body))
            #expect(item.artifact_id == sha256Hex(result.hashedInputs[offer + 1]))
            #expect(body.last == (index == 2 ? 0x0a : 0x7d))
        }
    }

    let reversed = String(decoding: try JSONEncoder().encode(Array(frames.reversed())), as: UTF8.self)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(reversed) }
    let invalidFrames = [
        (0, "\"profile_revision\":2", "\"profile_revision\":3"),
        (1, "4020800000000000", "4020900000000000"),
        (2, "\"final_batch\":true", "\"final_batch\":null"),
    ]
    for (index, match, replacement) in invalidFrames {
        var changed = frames
        changed[index] = changed[index].replacingOccurrences(of: match, with: replacement)
        try #require(changed[index] != frames[index])
        let invalidRequest = String(decoding: try JSONEncoder().encode(changed), as: UTF8.self)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
            try first.execute(invalidRequest, expectedRejectedHashCount: index + 1)
        }
    }
    #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: 11)) {
        try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: 11))
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 11)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 11))
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

private struct AppleV11FSemanticChainResponse: Decodable {
    let completed_base64: String
    let processing_base64: String
    let raw_plan_utf8: String
}

@Test func packagedAppleV11FSleepSemanticsFeedsRawRustPlanComparator() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-sleep-semantics-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-sleep-semantics-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "20ae4c0fa7166534d5bf7c5dd0a2a055f4801fc9c0388c90d000dd76ff376022")
    let oracle = try JSONDecoder().decode(AppleV11RangePlanOracle.self, from: fixture)
    let request = Data(oracle.request_utf8.utf8)
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(sha256Hex(request) == oracle.request_sha256)
    try #require(sha256Hex(expected) == oracle.expected_plan_sha256)
    try #require(oracle.hash_offer_bytes == [1_617, 2_170, 3_919, 2_716, 310, 1_617, 3_919, 601, 282, 480, 282])

    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(sha256Hex(scriptBytes) == "3396efdbedda3fc972267b2744ca01e88c6fe7d96d85a0ecb91ca045eb4e69e3")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let frames = try JSONDecoder().decode([String].self, from: request)
    try #require(frames.map { $0.utf8.count } == [553, 767, 195, 1_617, 3_919])

    let first = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FSleepSemantics)
    let second = try AppleV8PlanTestHost(script: script, route: .wakeDateV11FSleepSemantics)
    for host in [first, second] {
        let result = try host.execute(oracle.request_utf8)
        #expect(result.plan == expected)
        #expect(result.hashedInputs.map(\.count) == oracle.hash_offer_bytes)
        #expect(result.hashedInputs.map(sha256Hex) == oracle.hash_offer_sha256)
        try #require(result.hashedInputs.count == 11)
        let chain = try JSONDecoder().decode(AppleV11FSemanticChainResponse.self, from: result.plan)
        let processing = try #require(Data(base64Encoded: chain.processing_base64))
        let completed = try #require(Data(base64Encoded: chain.completed_base64))
        let planBytes = Data(chain.raw_plan_utf8.utf8)
        #expect(processing.count == 693)
        #expect(completed.count == 2_170)
        #expect(planBytes.count == 6_210)
        #expect(sha256Hex(processing) == "3943da6639d35c3d7c0d3761bdc115b24a263b7b704c73cc186797525c229b52")
        #expect(sha256Hex(completed) == "6fe50e9b9a5cc0c14f25177a9af6c9a039c01a4f24f698b8bba07d9d64de59d6")
        #expect(sha256Hex(planBytes) == "661f3b3ef8dd360d5c5938365888e89d5e2fb775948a920cfea18c9956970412")
        #expect(result.hashedInputs[0] == Data(frames[3].utf8))
        #expect(result.hashedInputs[1] == completed)
        #expect(result.hashedInputs[2] == Data(frames[4].utf8))
        #expect(result.hashedInputs[5] == Data(frames[3].utf8))
        #expect(result.hashedInputs[6] == Data(frames[4].utf8))
        let raw = try #require(JSONSerialization.jsonObject(with: planBytes) as? [String: Any])
        #expect(raw["artifact_plan_version"] as? Int == 2)
        #expect(raw["schema"] as? String == "healthmd.artifact_plan")
        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: planBytes)
        #expect(plan.profile == "apple_health_data_v11")
        #expect(plan.request_id == "apple-v11-live-range-json-probe")
        #expect(plan.session_id == "apple-v11-live-range-json-probe-session")
        #expect(plan.total_byte_count == 3_797)
        #expect(plan.items.map(\.relative_path) == [
            "Health/2026-11-01.json", "Health/2026-11-02.json",
            "Health/Rollups/Range/2026-10-31_to_2026-11-03.json",
        ])
        #expect(plan.items.map(\.byte_count) == [601, 480, 2_716])
        try #require(plan.items.count == 3)
        let artifactOffers = [7, 9, 3]
        for (index, item) in plan.items.enumerated() {
            let body = try #require(Data(base64Encoded: item.content_base64))
            let offer = artifactOffers[index]
            #expect(item.media_type == "application/json")
            #expect(item.write_mode == "overwrite")
            #expect(body == result.hashedInputs[offer])
            #expect(item.sha256 == sha256Hex(body))
            #expect(item.artifact_id == sha256Hex(result.hashedInputs[offer + 1]))
            #expect(body.last == (index == 2 ? 0x0a : 0x7d))
        }
    }

    let reversed = String(decoding: try JSONEncoder().encode(Array(frames.reversed())), as: UTF8.self)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(reversed) }
    let invalidFrames = [
        (0, "\"profile_revision\":2", "\"profile_revision\":3"),
        (1, "\"nanoseconds\":0", "\"nanoseconds\":1"),
        (2, "\"final_batch\":true", "\"final_batch\":null"),
    ]
    for (index, match, replacement) in invalidFrames {
        var changed = frames
        changed[index] = changed[index].replacingOccurrences(of: match, with: replacement)
        try #require(changed[index] != frames[index])
        let invalidRequest = String(decoding: try JSONEncoder().encode(changed), as: UTF8.self)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
            try first.execute(invalidRequest)
        }
    }
    var changedAmount = frames
    changedAmount[1] = changedAmount[1].replacingOccurrences(of: "4020800000000000", with: "4020800000000001")
    try #require(changedAmount[1] != frames[1])
    let declinedRender = String(decoding: try JSONEncoder().encode(changedAmount), as: UTF8.self)
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) {
        try first.execute(declinedRender, expectedRejectedHashCount: 2)
    }
    #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: 11)) {
        try first.execute(oracle.request_utf8, custody: .cancelOutstandingHash(exchange: 11))
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 11)) {
        try first.execute(oracle.request_utf8, custody: .corruptDigest(exchange: 11))
    }
    #expect(try first.execute(oracle.request_utf8).plan == expected)
}

private struct AppleV8UTCDatePlanOracle: Decodable {
    let request_utf8: String
    let expected_plan_utf8: String
}

private struct AppleV8UTCDatePlanCorpus: Decodable {
    let base_fixture_sha256: String
    let rust_oracle_sha256: String
    let cases: [Entry]

    struct Entry: Decodable {
        let owner_date: String
        let request_utf8: String
        let expected_plan_utf8: String
    }
}

@Test func packagedAppleV8SavedAllFourUTCDatePlansMatchOriginalAndRustDateVariants() throws {
    func fixture(_ name: String, _ extension: String, sha256: String) throws -> Data {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: `extension`, subdirectory: "Fixtures"))
        let data = try Data(contentsOf: url)
        try #require(sha256Hex(data) == sha256)
        return data
    }

    let baseSHA = "41ebc66365b469fff35adb0271b2ae8a2120308dc3ffaba9f9e5ae2044f7024e"
    let initial = try JSONDecoder().decode(AppleV8UTCDatePlanOracle.self,
        from: fixture("apple-v8-saved-all-four-overwrite-oracle-v1", "json", sha256: baseSHA))
    let variants = try JSONDecoder().decode(AppleV8UTCDatePlanCorpus.self,
        from: fixture("apple-v8-saved-all-four-utc-owner-dates-oracle-v1", "json",
                      sha256: "551fe81de305db3f210364bb731a7ad9c427b2dd958ad868d956bf1a9f1f9712"))
    try #require(variants.base_fixture_sha256 == baseSHA)
    try #require(variants.rust_oracle_sha256 == "0ca27ab54ec34ab28e923f14f09b4d60e51d1f820ea98b0d72d3ccb8363dd5c5")
    try #require(variants.cases.map(\.owner_date) == ["2024-02-29", "2027-01-01"])
    let scriptBytes = try fixture("apple-v8-saved-all-four-utc-date-overwrite-host", "js",
        sha256: "9890332db0d2a6ebbde92a081168abc6fe9557387a8e957bde5975bfd896843c")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let entries = [AppleV8UTCDatePlanCorpus.Entry(owner_date: "2026-03-15",
        request_utf8: initial.request_utf8, expected_plan_utf8: initial.expected_plan_utf8)] + variants.cases
    let plans = [
        "9546f3b6d50d615776e3e6f18f0bca807079aa770a7b4a04268d51d51258532d",
        "e2965c8419bfcd139149d3e7ad46c09650313e08efd959f166d7c2786e6179ba",
        "2a28f7b24fcbc5487a9b2ba11f025e9802532b3838513eaafcaf759ebb80f6a2",
    ]
    let suffixes = [".csv", ".json", ".md", "-bases.md"]
    let media = ["text/csv; charset=utf-8", "application/json", "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"]
    let primary = try AppleV8PlanTestHost(script: script, route: .savedV8AllFourUTCDateOverwrite)
    let independent = try AppleV8PlanTestHost(script: script, route: .savedV8AllFourUTCDateOverwrite)
    let packaged = try HealthMdAppleV8SavedAllFourUTCDateOverwriteShadowHost()
    defer { packaged.close() }
    for (entry, digest) in zip(entries, plans) {
        let expected = Data(entry.expected_plan_utf8.utf8)
        try #require(expected.count == 3_598 && sha256Hex(expected) == digest)
        #expect(try packaged.plan(requestJSON: entry.request_utf8) == expected)
        for host in [primary, independent] {
            let result = try host.execute(entry.request_utf8)
            #expect(result.plan == expected)
            #expect(result.hashedInputs.map(\.count) == [390, 267, 358, 261, 480, 271, 404, 277])
            let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
            #expect(plan.profile == "apple_health_data_v8")
            #expect(plan.total_byte_count == 1_632)
            #expect(plan.items.map(\.relative_path) == suffixes.map { "Health/" + entry.owner_date + $0 })
            #expect(plan.items.map(\.media_type) == media)
            #expect(plan.items.map(\.write_mode) == Array(repeating: "overwrite", count: 4))
            try #require(plan.items.count == 4 && result.hashedInputs.count == 8)
            for (index, item) in plan.items.enumerated() {
                let payload = try #require(Data(base64Encoded: item.content_base64))
                #expect(payload.count == item.byte_count)
                #expect(payload == result.hashedInputs[2 * index])
                #expect(sha256Hex(payload) == item.sha256)
                #expect(sha256Hex(result.hashedInputs[2 * index + 1]) == item.artifact_id)
            }
        }
    }

    let leap = try #require(variants.cases.first)
    let rejected = [
        ("2024-02-29", "2023-02-29"),
        ("1709164800", "1709251200"),
        ("selected_selection_ids", "different_selection_ids"),
    ]
    for (original, replacement) in rejected {
        let invalid = leap.request_utf8.replacingOccurrences(of: original, with: replacement)
        try #require(invalid != leap.request_utf8)
        #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try primary.execute(invalid) }
        #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestRejected) {
            try packaged.plan(requestJSON: invalid)
        }
    }
    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try primary.execute(String(repeating: "é", count: 4_097))
    }
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge) {
        try packaged.plan(requestJSON: String(repeating: "é", count: 4_097))
    }
    let exactLeapPlan = Data(leap.expected_plan_utf8.utf8)
    #expect(try packaged.plan(requestJSON: leap.request_utf8) == exactLeapPlan)
    #expect(throws: CancellationError.self) {
        try packaged.plan(requestJSON: leap.request_utf8, checkingCancellation: { true })
    }
    for exchange in [1, 8] {
        let probes = OSAllocatedUnfairLock(initialState: 0)
        #expect(throws: CancellationError.self) {
            try packaged.plan(requestJSON: leap.request_utf8, checkingCancellation: {
                probes.withLock { count in
                    count += 1
                    // The first probe occurs before the JavaScript request starts.
                    return count == exchange + 1
                }
            })
        }
        #expect(probes.withLock { $0 } == exchange + 1)
        #expect(try packaged.plan(requestJSON: leap.request_utf8) == exactLeapPlan)
    }
    packaged.close()
    #expect(throws: HealthMdAppleV8StepsJSONShadowHostError.closed) {
        try packaged.plan(requestJSON: leap.request_utf8)
    }
    for exchange in [1, 8] {
        #expect(throws: AppleV8PlanHostFailure.cancelledAtHash(exchange: exchange)) {
            try primary.execute(leap.request_utf8, custody: .cancelOutstandingHash(exchange: exchange))
        }
    }
    #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: 8)) {
        try primary.execute(leap.request_utf8, custody: .corruptDigest(exchange: 8))
    }
    let ordinary = try primary.execute(leap.request_utf8, custody: .staleHashCompletion(token: 1))
    #expect(ordinary.plan == Data(leap.expected_plan_utf8.utf8))
}

private struct AppleV11SleepRangeSessionOracle: Decodable {
    struct Step: Codable {
        let op: String
        let json: String?
        let cancelled: Bool?
        let cancel_after_probe: Int?
    }

    struct Result: Decodable {
        struct Failure: Decodable {
            let code: String
        }
        let ok: Bool
        let byte_count: Int?
        let bytes_base64: String?
        let sha256: String?
        let error: Failure?
    }

    struct Scenario: Decodable {
        let name: String
        let steps: [Step]
        let results: [Result]
    }

    let cases: [Scenario]
    let render_configuration_utf8: String
    let render_batch_utf8: String
    let raw_plan_utf8: String
}

@Test func packagedAppleV11SleepRangeSessionMatchesEveryRustResponse() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-session-host-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-session-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let renderingURL = try #require(Bundle.module.url(
        forResource: "apple-v11-f-full-json-shadow-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "05ad854dc84f02b1c5f0d5d73c5b39240d7e863d1b930edc516a6190d6bf66da")
    let oracle = try JSONDecoder().decode(AppleV11SleepRangeSessionOracle.self, from: fixture)
    try #require(oracle.cases.count == 7)
    let scriptBytes = try Data(contentsOf: scriptURL)
    try #require(sha256Hex(scriptBytes) == "665d9a0e57dc43ff7923b879dd6efc894b43b143024b8baf527f4506f3702dc0")
    let script = try #require(String(data: scriptBytes, encoding: .utf8))
    let encoder = JSONEncoder()
    let ok = Data(#"{"ok":true}"#.utf8)

    var computedFCompletion: Data?
    for scenario in oracle.cases {
        let host = try AppleV8PlanTestHost(script: script, route: .wakeDateV11SleepRangeSession)
        try #require(scenario.steps.count == scenario.results.count)
        for (index, pair) in zip(scenario.steps, scenario.results).enumerated() {
            let (step, expected) = pair
            let request = String(decoding: try encoder.encode(step), as: UTF8.self)
            let actual = try host.execute(request)
            #expect(actual.hashedInputs.isEmpty)
            if expected.ok, let encoded = expected.bytes_base64 {
                let expectedBytes = try #require(Data(base64Encoded: encoded))
                #expect(actual.plan == expectedBytes)
                #expect(actual.plan.count == expected.byte_count)
                #expect(sha256Hex(actual.plan) == expected.sha256)
                if scenario.name == "archived-f", index == scenario.steps.count - 1 {
                    computedFCompletion = actual.plan
                }
            } else if expected.ok {
                #expect(actual.plan == ok)
            } else {
                let code = try #require(expected.error?.code)
                #expect(actual.plan == Data("{\"error\":\"\(code)\"}".utf8))
            }
        }
    }

    let completion = try #require(computedFCompletion)
    #expect(completion.count == 2_170)
    let renderingBytes = try Data(contentsOf: renderingURL)
    try #require(sha256Hex(renderingBytes) == "f28b1761a384aa703db18f2ca3e4140a932e56f2cffda071a5621957ed83f4f1")
    let rendering = try #require(String(data: renderingBytes, encoding: .utf8))
    let renderer = try AppleV8PlanTestHost(script: rendering, route: .wakeDateV11FFullJson)
    let renderingFrames = [oracle.render_configuration_utf8, String(decoding: completion, as: UTF8.self), oracle.render_batch_utf8]
    let renderingRequest = String(decoding: try encoder.encode(renderingFrames), as: UTF8.self)
    let rendered = try renderer.execute(renderingRequest)
    #expect(rendered.plan == Data(oracle.raw_plan_utf8.utf8))
    #expect(rendered.plan.count == 6_210)
    #expect(rendered.hashedInputs.map(\.count) == [1_617, 2_170, 3_919, 2_716, 310, 1_617, 3_919, 601, 282, 480, 282])
    try #require(rendered.hashedInputs.count == 11)
    #expect(rendered.hashedInputs[1] == completion)

    let archived = try #require(oracle.cases.first { $0.name == "archived-f" })
    try #require(archived.steps.count == 3)
    let disposing = try AppleV8PlanTestHost(script: script, route: .wakeDateV11SleepRangeSession)
    for step in archived.steps.prefix(2) {
        _ = try disposing.execute(String(decoding: try encoder.encode(step), as: UTF8.self))
    }
    #expect(try disposing.execute(#"{"op":"dispose"}"#).plan == ok)
    #expect(try disposing.execute(#"{"op":"dispose"}"#).plan == ok)
    let final = String(decoding: try encoder.encode(archived.steps[2]), as: UTF8.self)
    #expect(try disposing.execute(final).plan == Data(#"{"error":"semantic_session_disposed"}"#.utf8))

    var declinedConfig = try #require(archived.steps[0].json)
    declinedConfig = declinedConfig.replacingOccurrences(of: #""registry_version":2"#, with: #""registry_version":3"#)
    let decline = AppleV11SleepRangeSessionOracle.Step(op: "semantic_open", json: declinedConfig,
                                                      cancelled: nil, cancel_after_probe: nil)
    let unsupported = try AppleV8PlanTestHost(script: script, route: .wakeDateV11SleepRangeSession)
    #expect(try unsupported.execute(String(decoding: try encoder.encode(decline), as: UTF8.self)).plan
        == Data(#"{"error":"unsupported_authority"}"#.utf8))
}
