import CryptoKit
import Dispatch
import Foundation
import JavaScriptCore

/// Static failures only; no request, script, path, or JavaScript exception escapes.
public enum HealthMdAppleV8StepsJSONShadowHostError: String, Error, Sendable {
    case bundleUnavailable = "apple_json_bundle_unavailable"
    case bundleTooLarge = "apple_json_bundle_too_large"
    case initializationFailed = "apple_json_initialization_failed"
    case requestTooLarge = "apple_json_request_too_large"
    case requestRejected = "apple_json_request_rejected"
    case invalidHashExchange = "apple_json_invalid_hash_exchange"
    case invalidResult = "apple_json_invalid_result"
    case resultTooLarge = "apple_json_result_too_large"
    case closed = "apple_json_host_closed"
}

/// Bounded read-only comparison for Apple v8 Steps JSON.
public final class HealthMdAppleV8StepsJSONShadowHost: Sendable {
    public static let maximumRequestBytes = 4_096
    public static let maximumResultBytes = 4_096
    private let owner: AppleStepsJSONShadowOwner

    static var packagedBundleURL: URL? { AppleStepsJSONProgram.v8.bundleURL }

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }
    public func close() { owner.close() }
}

public typealias HealthMdAppleV7MaintainedStepsJSONShadowHostError = HealthMdAppleV8StepsJSONShadowHostError

/// Bounded read-only comparison of the captured saved-v7 Steps JSON singleton.
public final class HealthMdAppleV7MaintainedStepsJSONShadowHost: Sendable {
    public static let maximumRequestBytes = 8_192
    public static let maximumResultBytes = 2_048
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .maintainedV7)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

/// Bounded read-only comparison for two adjacent saved-v7 Steps JSON owner dates.
public final class HealthMdAppleV7MaintainedStepsJSONRangeShadowHost: Sendable {
    public static let maximumRequestBytes = 8_192
    public static let maximumResultBytes = 2_048
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .maintainedV7Range)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

/// Bounded read-only comparison of the captured historical Apple v8 JSON and native Markdown plan.
public final class HealthMdAppleV8StepsJSONMarkdownShadowHost: Sendable {
    public static let maximumRequestBytes = 4_096
    public static let maximumResultBytes = 4_096
    private let owner: AppleStepsJSONShadowOwner

    static var packagedBundleURL: URL? { AppleStepsJSONProgram.v8JSONMarkdown.bundleURL }

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8JSONMarkdown)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }
    public func close() { owner.close() }
}

/// Bounded comparison of the saved Apple v8 Bases overwrite after native semantic completion.
public final class HealthMdAppleV8SavedBasesOverwriteShadowHost: Sendable {
    public static let maximumRequestBytes = 8_192
    public static let maximumResultBytes = 2_048
    private let owner: AppleStepsJSONShadowOwner

    static var packagedBundleURL: URL? { AppleStepsJSONProgram.v8SavedBasesOverwrite.bundleURL }

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8SavedBasesOverwrite)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }
    public func close() { owner.close() }
}

/// Bounded comparison of native-owned v8 Steps CSV for one captured UTC day.
public final class HealthMdAppleV8NativeCsvOverwriteShadowHost: Sendable {
    public static let maximumRequestBytes = 8_192
    public static let maximumResultBytes = 2_048
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8NativeCsvOverwrite)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue. A cancelled request
    /// releases any offered SHA request and leaves this host available for another call.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

/// Bounded comparison of the four saved Apple v8 Steps artifacts for one captured UTC day.
public final class HealthMdAppleV8SavedAllFourOverwriteShadowHost: Sendable {
    public static let maximumRequestBytes = 8_192
    public static let maximumResultBytes = 4_096
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8SavedAllFourOverwrite)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }
    public func close() { owner.close() }
}

/// Compares the four saved v8 Steps artifacts for a validated UTC owner day.
public final class HealthMdAppleV8SavedAllFourUTCDateOverwriteShadowHost: Sendable {
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v8SavedAllFourUTCDateOverwrite)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue. Cancellation releases any
    /// offered SHA token before returning and leaves this host available for another request.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

public typealias HealthMdAppleV11SleepRangeCombinedPlanHostError = HealthMdAppleV8StepsJSONShadowHostError

/// Supplies exact preview artifacts for the bounded four-format Apple v11 sleep range.
public final class HealthMdAppleV11SleepRangeCombinedPlanHost: Sendable {
    public static let maximumRequestBytes = 262_144
    public static let maximumResultBytes = 2_097_152
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v11SleepRangeCombined)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

/// Replays exact native Apple v11 F JSON render frames using the packaged TypeScript planner.
public final class HealthMdAppleV11FullJSONShadowHost: Sendable {
    public static let maximumRequestBytes = 12_288
    public static let maximumResultBytes = 8_192
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v11FullJSON)
    }

    public func plan(requestJSON: String) throws -> Data { try owner.plan(requestJSON) }

    /// The callback must be safe to read from the host queue.
    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

/// Plans Apple v11 daily JSON comparisons without granting file or publication authority.
public final class HealthMdAppleV11DailyJSONPlanHost: Sendable {
    public static let maximumRequestBytes = 2_097_152
    public static let maximumResultBytes = 3_145_728
    private let owner: AppleStepsJSONShadowOwner

    public init() throws {
        owner = try AppleStepsJSONShadowOwner(program: .v11DailyJSON)
    }

    public func plan(requestJSON: String, checkingCancellation: @Sendable () -> Bool = { false }) throws -> Data {
        try owner.plan(requestJSON, checkingCancellation: checkingCancellation)
    }

    public func close() { owner.close() }
}

private enum AppleStepsJSONProgram: CaseIterable {
    case v8
    case v8JSONMarkdown
    case v8SavedBasesOverwrite
    case v8NativeCsvOverwrite
    case v8SavedAllFourOverwrite
    case v8SavedAllFourUTCDateOverwrite
    case maintainedV7
    case maintainedV7Range
    case v11SleepRangeCombined
    case v11FullJSON
    case v11DailyJSON

    var bundleURL: URL? {
        let resource = switch self {
        case .v8: "apple-v8-steps-json-plan-host"
        case .v8JSONMarkdown: "apple-v8-steps-json-markdown-plan-host"
        case .v8SavedBasesOverwrite: "apple-v8-saved-bases-overwrite-plan-host"
        case .v8NativeCsvOverwrite: "apple-v8-native-csv-overwrite-plan-host"
        case .v8SavedAllFourOverwrite: "apple-v8-saved-all-four-overwrite-plan-host"
        case .v8SavedAllFourUTCDateOverwrite: "apple-v8-saved-all-four-utc-date-overwrite-host"
        case .maintainedV7: "apple-v7-maintained-steps-json-plan-host"
        case .maintainedV7Range: "apple-v7-maintained-steps-json-range-plan-host"
        case .v11SleepRangeCombined: "apple-v11-sleep-range-combined-plan-host"
        case .v11FullJSON: "apple-v11-f-full-json-shadow-host"
        case .v11DailyJSON: "apple-v11-daily-json-plan-host"
        }
        return Bundle.module.url(forResource: resource, withExtension: "js")
    }

    var global: String {
        switch self {
        case .v8: "HealthMdAppleV8StepsJsonPlanHost"
        case .v8JSONMarkdown: "HealthMdAppleV8StepsJsonMarkdownPlanHost"
        case .v8SavedBasesOverwrite: "HealthMdAppleV8SavedBasesOverwritePlanHost"
        case .v8NativeCsvOverwrite: "HealthMdAppleV8NativeCsvOverwritePlanHost"
        case .v8SavedAllFourOverwrite: "HealthMdAppleV8SavedAllFourOverwritePlanHost"
        case .v8SavedAllFourUTCDateOverwrite: "HealthMdAppleV8SavedAllFourOverwriteUTCDateProbe"
        case .maintainedV7: "HealthMdAppleV7MaintainedStepsJsonPlanHost"
        case .maintainedV7Range: "HealthMdAppleV7MaintainedStepsJsonRangePlanHost"
        case .v11SleepRangeCombined: "HealthMdAppleV11SleepRangeCombinedPlanHost"
        case .v11FullJSON: "HealthMdAppleV11FFullJsonShadowHost"
        case .v11DailyJSON: "HealthMdAppleV11DailyJsonPlanHost"
        }
    }

    var rejection: String {
        switch self {
        case .v8: "apple_daily_plan_request_rejected"
        case .v8JSONMarkdown: "apple_daily_mixed_plan_request_rejected"
        case .v8SavedBasesOverwrite: "apple_v8_saved_bases_overwrite_request_rejected"
        case .v8NativeCsvOverwrite: "apple_v8_native_csv_overwrite_request_rejected"
        case .v8SavedAllFourOverwrite: "apple_v8_saved_all_four_overwrite_request_rejected"
        case .v8SavedAllFourUTCDateOverwrite: "apple_v8_date_probe_request_rejected"
        case .maintainedV7: "apple_v7_maintained_steps_json_request_rejected"
        case .maintainedV7Range: "apple_v7_maintained_steps_json_range_request_rejected"
        case .v11SleepRangeCombined: "apple_v11_range_combined_request_rejected"
        case .v11FullJSON: "apple_v11_f_full_json_request_rejected"
        case .v11DailyJSON: "apple_v11_daily_json_request_rejected"
        }
    }

    var usesHashTokens: Bool {
        self == .v8SavedAllFourUTCDateOverwrite || self == .v11SleepRangeCombined || self == .v11FullJSON || self == .v11DailyJSON
    }

    var cancellationMessage: String {
        switch self {
        case .v11SleepRangeCombined: "apple_v11_range_combined_cancelled"
        case .v11FullJSON: "apple_v11_f_full_json_cancelled"
        case .v11DailyJSON: "apple_v11_daily_json_cancelled"
        default: "apple_v8_date_probe_cancelled"
        }
    }

    var maximumRequestBytes: Int {
        switch self {
        case .v8: HealthMdAppleV8StepsJSONShadowHost.maximumRequestBytes
        case .v8JSONMarkdown: HealthMdAppleV8StepsJSONMarkdownShadowHost.maximumRequestBytes
        case .v8SavedBasesOverwrite: HealthMdAppleV8SavedBasesOverwriteShadowHost.maximumRequestBytes
        case .v8NativeCsvOverwrite: HealthMdAppleV8NativeCsvOverwriteShadowHost.maximumRequestBytes
        case .v8SavedAllFourOverwrite, .v8SavedAllFourUTCDateOverwrite:
            HealthMdAppleV8SavedAllFourOverwriteShadowHost.maximumRequestBytes
        case .maintainedV7: HealthMdAppleV7MaintainedStepsJSONShadowHost.maximumRequestBytes
        case .maintainedV7Range: HealthMdAppleV7MaintainedStepsJSONRangeShadowHost.maximumRequestBytes
        case .v11SleepRangeCombined: HealthMdAppleV11SleepRangeCombinedPlanHost.maximumRequestBytes
        case .v11FullJSON: HealthMdAppleV11FullJSONShadowHost.maximumRequestBytes
        case .v11DailyJSON: HealthMdAppleV11DailyJSONPlanHost.maximumRequestBytes
        }
    }

    var maximumHashCount: Int {
        switch self {
        case .v8JSONMarkdown, .maintainedV7Range: 4
        case .v8SavedAllFourOverwrite, .v8SavedAllFourUTCDateOverwrite, .v11SleepRangeCombined: 8
        case .v11FullJSON: 11
        case .v11DailyJSON: 248
        case .v8, .maintainedV7, .v8SavedBasesOverwrite, .v8NativeCsvOverwrite: 2
        }
    }

    func admitsCompletedHashes(_ count: Int, result: Data) -> Bool {
        guard self == .v11SleepRangeCombined || self == .v11DailyJSON else { return count == maximumHashCount }
        let allowedCount = self == .v11DailyJSON ? 0...124 : 1...4
        guard let plan = (try? JSONSerialization.jsonObject(with: result)) as? [String: Any],
              let items = plan["items"] as? [[String: Any]],
              allowedCount.contains(items.count) else { return false }
        return count == 2 * items.count
    }

    /// These archived programs reject an invalid digest and release the outstanding offer.
    var supportsHashOfferRejection: Bool {
        switch self {
        case .maintainedV7, .maintainedV7Range, .v8NativeCsvOverwrite: true
        default: false
        }
    }

    var maximumResultBytes: Int {
        switch self {
        case .v8: HealthMdAppleV8StepsJSONShadowHost.maximumResultBytes
        case .v8JSONMarkdown: HealthMdAppleV8StepsJSONMarkdownShadowHost.maximumResultBytes
        case .v8SavedBasesOverwrite: HealthMdAppleV8SavedBasesOverwriteShadowHost.maximumResultBytes
        case .v8NativeCsvOverwrite: HealthMdAppleV8NativeCsvOverwriteShadowHost.maximumResultBytes
        case .v8SavedAllFourOverwrite, .v8SavedAllFourUTCDateOverwrite:
            HealthMdAppleV8SavedAllFourOverwriteShadowHost.maximumResultBytes
        case .maintainedV7: HealthMdAppleV7MaintainedStepsJSONShadowHost.maximumResultBytes
        case .maintainedV7Range: HealthMdAppleV7MaintainedStepsJSONRangeShadowHost.maximumResultBytes
        case .v11SleepRangeCombined: HealthMdAppleV11SleepRangeCombinedPlanHost.maximumResultBytes
        case .v11FullJSON: HealthMdAppleV11FullJSONShadowHost.maximumResultBytes
        case .v11DailyJSON: HealthMdAppleV11DailyJSONPlanHost.maximumResultBytes
        }
    }

    var maximumHashBytes: Int {
        switch self {
        case .v11SleepRangeCombined: 524_288
        case .v11FullJSON: 4_096
        case .v11DailyJSON: HealthMdAppleV11DailyJSONPlanHost.maximumRequestBytes + 1
        default: maximumResultBytes
        }
    }

    var bundlePin: (bytes: Int, sha256: String)? {
        switch self {
        case .v11SleepRangeCombined: (183_610, "5ae0d1f62f047c31a24b73b4c8afef917058fb2ef41a4040e7cec6a105e5effe")
        case .v11FullJSON: (41_765, "f28b1761a384aa703db18f2ca3e4140a932e56f2cffda071a5621957ed83f4f1")
        case .v11DailyJSON: (843_207, "afc18a540e7592bd28ef1f85325834e6e95b5ec755ef0f60021e080f79a7497a")
        default: nil
        }
    }
}

/// The serial queue owns every JavaScriptCore reference, including teardown.
/// The bounded pump controls protocol exchanges, while JavaScript runs synchronously.
private final class AppleStepsJSONShadowOwner: @unchecked Sendable {
    private static let maximumBundleBytes = 8 * 1_024 * 1_024

    private let program: AppleStepsJSONProgram
    private let queue = DispatchQueue(label: "healthmd.javascript.apple-steps-json-shadow", qos: .utility)
    private var context: JSContext?
    private var host: JSValue?
    private var begin: JSValue?
    private var isClosed = false
    private var lastHashToken: Int32 = 0

    init(program: AppleStepsJSONProgram) throws {
        self.program = program
        guard let url = program.bundleURL else {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleUnavailable
        }
        let pin = program.bundlePin
        let limit = pin?.bytes ?? Self.maximumBundleBytes
        let bytes: Data
        do {
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            bytes = try file.read(upToCount: limit + 1) ?? Data()
        } catch {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleUnavailable
        }
        guard bytes.count <= limit else {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleTooLarge
        }
        if let pin {
            let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            guard bytes.count == pin.bytes, digest == pin.sha256 else {
                throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
            }
        }
        guard let script = String(data: bytes, encoding: .utf8) else {
            throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
        }
        try queue.sync {
            guard let candidate = JSContext() else {
                throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
            }
            // Suppress JavaScriptCore's default payload-bearing exception logging.
            candidate.exceptionHandler = { context, exception in context?.exception = exception }
            candidate.evaluateScript(script)
            guard candidate.exception == nil,
                  candidate.evaluateScript(Self.checkEnvironment(program))?.toBool() == true,
                  let hostValue = candidate.objectForKeyedSubscript(program.global),
                  let start = candidate.evaluateScript(Self.promiseDriver(program)), candidate.exception == nil else {
                candidate.exception = nil
                throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
            }
            context = candidate
            host = hostValue
            begin = start
        }
    }

    /// Copies the bounded request and returns exact plan UTF8 bytes without parsing/reserializing.
    /// Known domain refusal and preflight bounds leave this owner usable; protocol faults close it.
    func plan(_ requestJSON: String, checkingCancellation: @Sendable () -> Bool = { false }) throws -> Data {
        try queue.sync {
            guard !isClosed, let context, let host, let begin else {
                throw HealthMdAppleV8StepsJSONShadowHostError.closed
            }
            guard requestJSON.utf8.prefix(program.maximumRequestBytes + 1).count <= program.maximumRequestBytes else {
                throw HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge
            }
            guard !checkingCancellation() else { throw CancellationError() }
            do {
                return try execute(requestJSON, context: context, host: host, begin: begin,
                                   checkingCancellation: checkingCancellation)
            } catch is CancellationError {
                context.exception = nil
                throw CancellationError()
            } catch let error as HealthMdAppleV8StepsJSONShadowHostError {
                context.exception = nil
                if error != .requestRejected { retire() }
                throw error
            } catch {
                retire()
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
            }
        }
    }

    /// Waits for an already executing request, releases all JSC references, and never reopens.
    func close() {
        queue.sync { retire() }
    }

    private func retire() {
        isClosed = true
        begin = nil
        host = nil
        context = nil
    }

    deinit {
        queue.sync { retire() }
    }

    private func execute(
        _ request: String,
        context: JSContext,
        host: JSValue,
        begin: JSValue,
        checkingCancellation: @Sendable () -> Bool
    ) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        guard let state = begin.call(withArguments: [request, program.maximumResultBytes]), context.exception == nil else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
        }
        var hashes = 0
        var cancelledOffer = false
        for _ in 0..<(program == .v11DailyJSON ? 1024 : 32) {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult }
            switch status {
            case "pending":
                guard let input = try takeHashRequest(context: context, host: host) else {
                    context.evaluateScript("void 0")
                    continue
                }
                guard !(program.supportsHashOfferRejection && cancelledOffer),
                      hashes < program.maximumHashCount,
                      try takeHashRequest(context: context, host: host) == nil else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                }
                hashes += 1
                let digest = SHA256.hash(data: input.bytes).map { String(format: "%02x", $0) }.joined()
                if let token = input.token {
                    lastHashToken = token
                    if checkingCancellation() {
                        let accepted = host.invokeMethod("cancel", withArguments: [token])
                        guard !cancelledOffer, context.exception == nil,
                              accepted?.isBoolean == true, accepted?.toBool() == true else {
                            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                        }
                        cancelledOffer = true
                    }
                    let accepted = host.invokeMethod("finishHash", withArguments: [token, digest])
                    guard accepted?.isBoolean == true, accepted?.toBool() == true else {
                        throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                    }
                } else if program.supportsHashOfferRejection && checkingCancellation() {
                    // An empty digest makes the archived program reject and release the offer.
                    cancelledOffer = true
                    host.invokeMethod("finishHash", withArguments: [""])
                } else {
                    host.invokeMethod("finishHash", withArguments: [digest])
                }
                guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange }
            case "cancelled":
                guard cancelledOffer, try takeHashRequest(context: context, host: host) == nil,
                      state.objectForKeyedSubscript("value")?.isUndefined == true else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                }
                throw CancellationError()
            case "rejected":
                let cancelledArchivedOffer = program.supportsHashOfferRejection && cancelledOffer
                guard hashes == 0 || cancelledArchivedOffer,
                      try takeHashRequest(context: context, host: host) == nil,
                      state.objectForKeyedSubscript("value")?.isUndefined == true else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                }
                if cancelledArchivedOffer { throw CancellationError() }
                throw HealthMdAppleV8StepsJSONShadowHostError.requestRejected
            case "tooLarge":
                throw HealthMdAppleV8StepsJSONShadowHostError.resultTooLarge
            case "fulfilled":
                guard !cancelledOffer,
                      try takeHashRequest(context: context, host: host) == nil,
                      let value = state.objectForKeyedSubscript("value"), value.isString,
                      let text = value.toString(), context.exception == nil else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
                }
                guard text.utf8.prefix(program.maximumResultBytes + 1).count <= program.maximumResultBytes else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.resultTooLarge
                }
                let result = Data(text.utf8)
                guard program.admitsCompletedHashes(hashes, result: result) else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
                }
                guard !checkingCancellation() else { throw CancellationError() }
                return result
            default:
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
            }
        }
        throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
    }

    private func takeHashRequest(context: JSContext, host: JSValue) throws -> (bytes: Data, token: Int32?)? {
        guard let offer = host.invokeMethod("takeHashRequest", withArguments: []), context.exception == nil else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        if offer.isNull { return nil }
        let value: JSValue
        let token: Int32?
        if program.usesHashTokens {
            guard offer.isObject, let offered = offer.objectForKeyedSubscript("token"), offered.isNumber,
                  let hex = offer.objectForKeyedSubscript("hex"), context.exception == nil,
                  let exact = Int32(exactly: offered.toDouble()), exact > lastHashToken else {
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
            }
            token = exact
            value = hex
        } else {
            token = nil
            value = offer
        }
        let maximumHexLength = 2 * program.maximumHashBytes
        guard value.isString, let length = value.objectForKeyedSubscript("length"),
              length.toDouble() < Double(maximumHexLength), let text = value.toString(), context.exception == nil,
              text.utf8.count < maximumHexLength else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        let hex = Array(text.utf8)
        guard !hex.isEmpty, hex.count.isMultiple(of: 2) else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        var bytes = Data(capacity: hex.count / 2)
        for index in stride(from: 0, to: hex.count, by: 2) {
            guard let high = Self.nibble(hex[index]), let low = Self.nibble(hex[index + 1]) else {
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
            }
            bytes.append((high << 4) | low)
        }
        return (bytes, token)
    }

    private static func nibble(_ byte: UInt8) -> UInt8? {
        switch byte {
        case 48...57: byte - 48
        case 97...102: byte - 87
        default: nil
        }
    }

    private static func checkEnvironment(_ program: AppleStepsJSONProgram) -> String {
        let inactiveChecks = AppleStepsJSONProgram.allCases.filter { $0 != program }.map {
            "typeof globalThis.\($0.global) === \"undefined\""
        }.joined(separator: " && ")
        return """
        (() => {
          const host = globalThis.\(program.global);
          return typeof host?.execute === "function" && typeof host?.takeHashRequest === "function" &&
            typeof host?.finishHash === "function" &&
            (!\(program.usesHashTokens) || typeof host?.cancel === "function") && \(inactiveChecks) &&
            typeof globalThis.HealthMdRegistryHost === "undefined" && typeof globalThis.__healthmdRegistryComplete === "undefined" &&
            typeof globalThis.fetch === "undefined" && typeof globalThis.XMLHttpRequest === "undefined" &&
            typeof globalThis.require === "undefined" && typeof globalThis.crypto === "undefined";
        })()
        """
    }

    private static func promiseDriver(_ program: AppleStepsJSONProgram) -> String {
        """
        ((input, limit) => {
          const state = { status: "pending" };
          const promise = globalThis.\(program.global).execute(input);
          if (!(promise instanceof Promise)) return { status: "invalid" };
          promise.then(value => {
            if (typeof value !== "string") {
              state.status = "invalid";
            } else if (value.length > limit) {
              state.status = "tooLarge";
            } else {
              for (let i = 0; i < value.length; i++) {
                const c = value.charCodeAt(i);
                if (c >= 0xd800 && c <= 0xdbff) {
                  const next = value.charCodeAt(++i);
                  if (!(next >= 0xdc00 && next <= 0xdfff)) { state.status = "invalid"; return; }
                } else if (c >= 0xdc00 && c <= 0xdfff) { state.status = "invalid"; return; }
              }
              state.value = value;
              state.status = "fulfilled";
            }
          }, error => {
            if (error?.message === "\(program.rejection)") {
              state.status = "rejected";
            } else if (error?.message === "\(program.cancellationMessage)") {
              state.status = "cancelled";
            } else {
              state.status = "invalid";
            }
          });
          return state;
        })
        """
    }
}
