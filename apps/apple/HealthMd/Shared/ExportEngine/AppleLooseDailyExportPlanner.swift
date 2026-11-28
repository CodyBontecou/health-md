import Foundation
import HealthMdCoreRust
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
import os
#endif

/// Call-site attestation for the first production Apple renderer seam. Connected receivers may use
/// their dedicated surface only after resolving one immutable job/manifest snapshot and proving the
/// whole operation has no native-only companion action.
nonisolated enum AppleExportOperationSurface: Equatable, Sendable {
    case legacyOnly
    case localVaultWithoutSideEffects
    case localVaultRangeWithoutSideEffects
    case localVaultRangeWithProviderSidecars
    case directGeneratedFilesWithoutSideEffects
    case directGeneratedFilesWithProviderSidecars
    case connectedReceivedFilesWithoutSideEffects
    case connectedReceivedRangeWithoutSideEffects
    case connectedReceivedRangeWithProviderSidecars
    case apiEndpoint
    case preview

    var supportsWakeDateFiles: Bool {
        switch self {
        case .localVaultWithoutSideEffects, .localVaultRangeWithoutSideEffects,
             .localVaultRangeWithProviderSidecars, .directGeneratedFilesWithoutSideEffects,
             .directGeneratedFilesWithProviderSidecars, .connectedReceivedRangeWithoutSideEffects,
             .connectedReceivedRangeWithProviderSidecars, .preview:
            true
        default: false
        }
    }
}

nonisolated struct AppleExportOperationIdentity: Codable, Equatable, Sendable {
    let requestID: String
    let sessionID: String
    let capturedAt: Date
    let calendarTimeZoneIdentifier: String
}

nonisolated struct AppleExportOperationIdentitySource: Sendable {
    let makeRequestID: @Sendable () -> String
    let makeSessionID: @Sendable () -> String
    let now: @Sendable () -> Date

    init(
        makeRequestID: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
        makeSessionID: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.makeRequestID = makeRequestID
        self.makeSessionID = makeSessionID
        self.now = now
    }

    func capture(calendarTimeZoneIdentifier: String) -> AppleExportOperationIdentity {
        AppleExportOperationIdentity(
            requestID: makeRequestID(),
            sessionID: makeSessionID(),
            capturedAt: now(),
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
        )
    }
}

nonisolated struct AppleLooseDailyCoreContext: Sendable {
    let buildInfo: CoreBuildInfo
    let registry: CoreMetricRegistrySnapshot
}

/// Coarse shared-core boundary used by the application planner. Production implementations create
/// and drive every synchronous UniFFI object on a detached utility worker. Only immutable `Data`
/// buffers cross into semantic/render workers.
nonisolated protocol AppleLooseDailyCoreExecuting: Sendable {
    func loadContext() async throws -> AppleLooseDailyCoreContext
    func loadContext(profile: CoreMetricRegistryProfile) async throws -> AppleLooseDailyCoreContext
    func loadContext(profile: CoreMetricRegistryProfile, expectedRegistryVersion: UInt32) async throws -> AppleLooseDailyCoreContext
    func processSemantic(configuration: Data, batches: [Data]) async throws -> Data
    func render(
        configuration: Data,
        semanticResult: Data,
        batches: [Data]
    ) async throws -> CoreArtifactPlan
}

extension AppleLooseDailyCoreExecuting {
    nonisolated func loadContext(profile: CoreMetricRegistryProfile, expectedRegistryVersion: UInt32) async throws -> AppleLooseDailyCoreContext {
        let context = try await loadContext(profile: profile)
        guard context.registry.registryVersion == expectedRegistryVersion else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return context
    }

    nonisolated func loadContext(profile: CoreMetricRegistryProfile) async throws -> AppleLooseDailyCoreContext {
        guard profile == .appleHealthDataV8 else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return try await loadContext()
    }

    /// A resumed operation chooses its original registry, not the new-operation default.
    nonisolated func loadContext(pin: AppleExportEnginePin?) async throws -> AppleLooseDailyCoreContext {
        let current = try await loadContext(profile: pin?.coreProfile ?? .appleHealthDataV8, expectedRegistryVersion: pin?.registryVersion ?? 1)
        guard let pin,
              pin.registrySHA256 != current.registry.registrySha256
                || pin.profile != current.registry.profileId else { return current }
        let registry = try await SystemAppleLooseDailyCoreExecutor.registry(for: pin)
        return AppleLooseDailyCoreContext(buildInfo: current.buildInfo, registry: registry)
    }
}

nonisolated struct SystemAppleLooseDailyCoreExecutor: AppleLooseDailyCoreExecuting, Sendable {
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
    private let semanticObservation: AppleV11SemanticObservation?
    private let rangeArtifactObservation: AppleV11RangeArtifactObservation?

    init(
        semanticObservation: AppleV11SemanticObservation? = nil,
        rangeArtifactObservation: AppleV11RangeArtifactObservation? = nil
    ) {
        self.semanticObservation = semanticObservation
        self.rangeArtifactObservation = rangeArtifactObservation
    }
#endif

    static func registry(for pin: AppleExportEnginePin) async throws -> CoreMetricRegistrySnapshot {
        try await SystemAppleLooseDailyCoreExecutor().runDetached {
            try HealthMdCoreService().metricRegistryAtAuthority(
                profile: pin.coreProfile,
                expectedRegistryVersion: pin.registryVersion,
                registrySHA256: pin.registrySHA256
            )
        }
    }

    func loadContext() async throws -> AppleLooseDailyCoreContext {
        try await loadContext(profile: .appleHealthDataV8)
    }

    func loadContext(profile: CoreMetricRegistryProfile) async throws -> AppleLooseDailyCoreContext {
        try await loadContext(profile: profile, expectedRegistryVersion: profile == .appleHealthDataV11
            ? HealthMdSleepProfileContract.registryVersion : 1)
    }

    func loadContext(profile: CoreMetricRegistryProfile, expectedRegistryVersion: UInt32) async throws -> AppleLooseDailyCoreContext {
        guard profile == .appleHealthDataV7 || profile == .appleHealthDataV8 || profile == .appleHealthDataV11 else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return try await runDetached {
            let service = HealthMdCoreService()
            return AppleLooseDailyCoreContext(
                buildInfo: try service.buildInfo(),
                registry: try service.metricRegistry(profile: profile, expectedRegistryVersion: expectedRegistryVersion)
            )
        }
    }

    func processSemantic(configuration: Data, batches: [Data]) async throws -> Data {
        let cancelObservation: (@Sendable () -> Void)?
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
        let cancellation: AppleV11SemanticObservationCancellation?
        if semanticObservation != nil {
            let signal = AppleV11SemanticObservationCancellation()
            cancellation = signal
            cancelObservation = { signal.cancel() }
        } else {
            cancellation = nil
            cancelObservation = nil
        }
#else
        cancelObservation = nil
#endif
        return try await runDetached(onCancel: cancelObservation) {
            guard !batches.isEmpty else {
                throw HealthMdSemanticInputAdapter.AdapterError.invalidSessionResult
            }
            let session = try HealthMdCoreService().semanticSession(configuration: configuration)
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
            let observation = cancellation.flatMap { signal in
                semanticObservation?.start(configuration: configuration, batches: batches, cancellation: signal)
            }
            defer { observation?.abandon(cancelled: Task.isCancelled) }
#endif
            var result = Data()
            do {
                for batch in batches {
                    try Task.checkCancellation()
                    result = try session.process(batch: batch)
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
                    observation?.accept(batch, incumbent: result)
#endif
                }
                try Task.checkCancellation()
                guard let object = try? JSONSerialization.jsonObject(with: result) as? [String: Any],
                      object["state"] as? String == "completed" else {
                    throw HealthMdSemanticInputAdapter.AdapterError.invalidSessionResult
                }
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
                observation?.finish()
#endif
                return result
            } catch {
                session.cancel()
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
                observation?.abandon(cancelled: error is CancellationError || Task.isCancelled)
#endif
                throw error
            }
        }
    }

    func render(
        configuration: Data,
        semanticResult: Data,
        batches: [Data]
    ) async throws -> CoreArtifactPlan {
        let cancelObservation: (@Sendable () -> Void)?
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
        let cancellation: OSAllocatedUnfairLock<Bool>?
        if rangeArtifactObservation != nil {
            let signal = OSAllocatedUnfairLock(initialState: false)
            cancellation = signal
            cancelObservation = { signal.withLock { $0 = true } }
        } else {
            cancellation = nil
            cancelObservation = nil
        }
#else
        cancelObservation = nil
#endif
        return try await runDetached(onCancel: cancelObservation) {
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
            let checkingCancellation: @Sendable () -> Bool = {
                Task.isCancelled || cancellation?.withLock { $0 } == true
            }
            let candidate = try rangeArtifactObservation?.selectSyntheticPlan(
                configuration: configuration, semanticResult: semanticResult, batches: batches,
                checkingCancellation: checkingCancellation
            )
            try Task.checkCancellation()
            if let candidate { return candidate }
#endif
            let session = try HealthMdCoreService().renderSession(
                configuration: configuration,
                semanticResult: semanticResult
            )
            let incumbent: CoreArtifactPlan
            do {
                for batch in batches {
                    try Task.checkCancellation()
                    _ = try session.process(batch: batch)
                }
                try Task.checkCancellation()
                incumbent = try session.finish()
            } catch {
                session.cancel()
                throw error
            }
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
            if let rangeArtifactObservation {
                rangeArtifactObservation.observe(incumbent, configuration: configuration,
                    semanticResult: semanticResult, batches: batches, checkingCancellation: checkingCancellation)
                try Task.checkCancellation()
            }
#endif
            return incumbent
        }
    }

    private func runDetached<Value: Sendable>(
        onCancel: (@Sendable () -> Void)? = nil,
        _ operation: @escaping @Sendable () throws -> Value
    ) async throws -> Value {
        let worker = Task.detached(priority: .utility, operation: operation)
        return try await withTaskCancellationHandler {
            try await worker.value
        } onCancel: {
            worker.cancel()
            onCancel?()
        }
    }
}

nonisolated enum AppleLooseDailyArtifactKind: String, Codable, Equatable, Sendable {
    case daily
    case rollup
}

nonisolated struct AppleLooseDailyPlannedArtifact: Equatable, Sendable {
    let kind: AppleLooseDailyArtifactKind
    let format: ExportFormat
    let artifact: NativeExportArtifact
}

nonisolated struct AppleLooseDailyPlannedOperation: Equatable, Sendable {
    let authority: ExportEngineMode
    let identity: AppleExportOperationIdentity
    let pin: AppleExportEnginePin
    let nativePlan: NativeExportArtifactPlan?
    let selectedPlan: NativeExportArtifactPlan
    let artifacts: [AppleLooseDailyPlannedArtifact]
}

nonisolated enum AppleLooseDailyPlanResolution: Equatable, Sendable {
    case legacy
    case planned(AppleLooseDailyPlannedOperation)
}

nonisolated enum AppleLooseDailyExportPlannerError: String, Error, Equatable, Sendable {
    case rustPlanningFailed = "rust_planning_failed"
}

extension AppleLooseDailyExportPlannerError: LocalizedError {
    var errorDescription: String? { rawValue }
}

@MainActor
protocol AppleLooseDailyExportPlanning {
    func plan(
        healthData: HealthData,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) async throws -> AppleLooseDailyPlanResolution
}

@MainActor
protocol AppleLooseDailyRangeExportPlanning: AppleLooseDailyExportPlanning {
    func planRange(
        healthData: [HealthData],
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) async throws -> AppleLooseDailyPlanResolution

    func planRange(
        healthData: [HealthData],
        dailyOutputOwnerDates: Set<String>,
        requestedRange: HealthRollupRangeRequest?,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface,
        operationIdentity: AppleExportOperationIdentity?
    ) async throws -> AppleLooseDailyPlanResolution
}

extension AppleLooseDailyRangeExportPlanning {
    func planRange(
        healthData: [HealthData],
        dailyOutputOwnerDates: Set<String>,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface,
        operationIdentity: AppleExportOperationIdentity?
    ) async throws -> AppleLooseDailyPlanResolution {
        try await planRange(
            healthData: healthData,
            dailyOutputOwnerDates: dailyOutputOwnerDates,
            requestedRange: nil,
            settingsSnapshot: settingsSnapshot,
            surface: surface,
            operationIdentity: operationIdentity
        )
    }
}

/// Capture-once application planner for one bounded loose-file operation. Shadow supports the
/// wider exact-parity surface; Rust authority is admitted only for summary-only roll-ups. The
/// planner never queries a provider, opens/reads a destination, or performs filesystem/network I/O.
@MainActor
final class AppleLooseDailyExportPlanner: AppleLooseDailyRangeExportPlanning {
    typealias DiagnosticSink = @Sendable (ShadowExportDiagnostic) async -> Void

    private let policyResolver: AppleExportEnginePolicyResolver
    private let coreExecutor: any AppleLooseDailyCoreExecuting
    private let identitySource: AppleExportOperationIdentitySource
    private let comparisonOptions: NativeExportComparisonOptions
    /// Fault-injection seam called immediately before shadow opens any native renderer.
    private let nativeRendererPreflight: @MainActor @Sendable () throws -> Void
    private let diagnosticSink: DiagnosticSink
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
    private var syntheticRangePreview: AppleV11SyntheticRangePreview?
#endif
#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW))
    private var syntheticDailyPreview: AppleV11SyntheticDailyPreview?
#endif

    init(
        policyResolver: AppleExportEnginePolicyResolver = AppleExportEnginePolicyResolver(),
        coreExecutor: any AppleLooseDailyCoreExecuting = SystemAppleLooseDailyCoreExecutor(),
        identitySource: AppleExportOperationIdentitySource? = nil,
        comparisonOptions: NativeExportComparisonOptions = NativeExportComparisonOptions(),
        nativeRendererPreflight: @escaping @MainActor @Sendable () throws -> Void = {},
        diagnosticSink: @escaping DiagnosticSink = ShadowExportEvidenceRecorder.productionSink
    ) {
        self.policyResolver = policyResolver
        self.coreExecutor = coreExecutor
        self.identitySource = identitySource ?? AppleExportOperationIdentitySource()
        self.comparisonOptions = comparisonOptions
        self.nativeRendererPreflight = nativeRendererPreflight
        self.diagnosticSink = diagnosticSink
    }

#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
    convenience init(syntheticRangePreview: AppleV11SyntheticRangePreview, identitySource: AppleExportOperationIdentitySource,
                     coreExecutor: any AppleLooseDailyCoreExecuting = SystemAppleLooseDailyCoreExecutor()) {
        self.init(coreExecutor: coreExecutor, identitySource: identitySource)
        self.syntheticRangePreview = syntheticRangePreview
    }
#endif

#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW))
    convenience init(syntheticDailyPreview: AppleV11SyntheticDailyPreview, identitySource: AppleExportOperationIdentitySource,
                     coreExecutor: any AppleLooseDailyCoreExecuting = SystemAppleLooseDailyCoreExecutor()) {
        self.init(coreExecutor: coreExecutor, identitySource: identitySource)
        self.syntheticDailyPreview = syntheticDailyPreview
    }
#endif

    func plan(
        healthData: HealthData,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) async throws -> AppleLooseDailyPlanResolution {
        try await planRange(
            healthData: [healthData],
            settingsSnapshot: settingsSnapshot,
            surface: surface
        )
    }

    func planRange(
        healthData records: [HealthData],
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) async throws -> AppleLooseDailyPlanResolution {
        let calendarTimeZoneIdentifier = settingsSnapshot.calendarTimeZoneIdentifier ?? ""
        let outputDates = Set(records.map {
            HealthKitDailyOwnershipMetadata.ownerDate(
                for: $0.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
        })
        let requestedRange = settingsSnapshot.generateRangeSummary
            ? try HealthRollupRangeRequest(
                ownerDateIdentifiers: outputDates,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
            : nil
        return try await planRange(
            healthData: records,
            dailyOutputOwnerDates: outputDates,
            requestedRange: requestedRange,
            settingsSnapshot: settingsSnapshot,
            surface: surface,
            operationIdentity: nil
        )
    }

    func planRange(
        healthData records: [HealthData],
        dailyOutputOwnerDates requestedDailyOutputOwnerDates: Set<String>,
        requestedRange suppliedRequestedRange: HealthRollupRangeRequest? = nil,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface,
        operationIdentity suppliedOperationIdentity: AppleExportOperationIdentity? = nil
    ) async throws -> AppleLooseDailyPlanResolution {
        let wakeDateContext = try Self.wakeDateCaptureContext(records: records, settings: settingsSnapshot)
        if wakeDateContext != nil, settingsSnapshot.appleExportEnginePin?.hasExplicitWakeDateContracts != true {
            // Fresh production selection stays gated. A successor never borrows legacy policy.
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        guard !records.isEmpty else {
            if wakeDateContext != nil { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
            return .legacy
        }
        // Frozen nil authority is an explicit legacy decision. Native-only outputs
        // (for example daily-note-only work) need not satisfy core file-plan topology.
        // Wake-date contradictions have already failed above and cannot downgrade here.
        if settingsSnapshot.appleExportEnginePin == nil,
           settingsSnapshot.appleExportEngineAuthorityIsFrozen
                || surface == .legacyOnly
                || surface == .connectedReceivedFilesWithoutSideEffects
                || surface == .connectedReceivedRangeWithoutSideEffects {
            return .legacy
        }
        let calendarTimeZoneIdentifier = settingsSnapshot.calendarTimeZoneIdentifier ?? ""
        let orderedRecords = records.sorted {
            HealthKitDailyOwnershipMetadata.ownerDate(
                for: $0.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            ) < HealthKitDailyOwnershipMetadata.ownerDate(
                for: $1.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
        }
        let ownerDates = orderedRecords.map {
            HealthKitDailyOwnershipMetadata.ownerDate(
                for: $0.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
        }
        // Summary-only changes output selection, never the captured corpus or
        // immutable requested bounds used to calculate the range summary.
        let dailyOutputOwnerDates: Set<String> = settingsSnapshot.summaryOnlyExport
            && settingsSnapshot.generateRangeSummary ? [] : requestedDailyOutputOwnerDates
        let requestedRange: HealthRollupRangeRequest?
        if settingsSnapshot.generateRangeSummary {
            requestedRange = try suppliedRequestedRange ?? HealthRollupRangeRequest(
                ownerDateIdentifiers: Set(ownerDates),
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
        } else {
            requestedRange = nil
        }
        guard Set(ownerDates).count == ownerDates.count,
              (!dailyOutputOwnerDates.isEmpty || !settingsSnapshot.operationRollupPeriods.isEmpty),
              dailyOutputOwnerDates.isSubset(of: Set(ownerDates)),
              requestedRange?.calendarTimeZoneIdentifier == nil
                || requestedRange?.calendarTimeZoneIdentifier == calendarTimeZoneIdentifier else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let suppliedPin = settingsSnapshot.appleExportEnginePin
        let requestedMode: ExportEngineMode
        if let suppliedPin {
            requestedMode = suppliedPin.engine
        } else if settingsSnapshot.appleExportEngineAuthorityIsFrozen
                    || surface == .connectedReceivedFilesWithoutSideEffects
                    || surface == .connectedReceivedRangeWithoutSideEffects {
            // A durable snapshot is already the authority decision. A missing pin is explicit
            // legacy and must never inherit a changed process-wide rollout default on resume.
            requestedMode = .legacy
        } else {
            requestedMode = policyResolver.requestedModeForNewOperation(
                profile: .appleHealthDataV8
            )
        }
        guard requestedMode != .legacy else { return .legacy }
        guard Self.supports(
            healthData: orderedRecords,
            settingsSnapshot: settingsSnapshot,
            surface: surface
        ), wakeDateContext == nil || Self.supportsWakeDate(
            records: orderedRecords, settings: settingsSnapshot, surface: surface
        ) else {
            if suppliedPin != nil { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
            return .legacy
        }
        if requestedMode == .rust, wakeDateContext == nil,
           !ApplePureRustAuthorityAdmission.supports(
               settings: settingsSnapshot,
               surface: surface
           ) {
            // New unsupported Rust requests resolve wholly to legacy. A persisted Rust pin is an
            // immutable authority promise and must fail closed instead of silently changing engines.
            if suppliedPin != nil { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
            return .legacy
        }

        guard let calendarTimeZoneIdentifier = settingsSnapshot.calendarTimeZoneIdentifier,
              orderedRecords.allSatisfy({
                  calendarTimeZoneIdentifier == $0.timeContext.calendarTimeZoneIdentifier
              }),
              AppleExportEnginePin.isIANAIdentifier(calendarTimeZoneIdentifier),
              TimeZone(identifier: calendarTimeZoneIdentifier) != nil else {
            if suppliedPin != nil { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
            return .legacy
        }

        let context: AppleLooseDailyCoreContext
        do {
            if let suppliedPin {
                context = try await coreExecutor.loadContext(pin: suppliedPin)
            } else {
                context = try await coreExecutor.loadContext(profile: wakeDateContext == nil
                    ? .appleHealthDataV8 : .appleHealthDataV11,
                    expectedRegistryVersion: wakeDateContext == nil ? 1 : HealthMdSleepProfileContract.registryVersion)
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if suppliedPin == nil, requestedMode == .shadow {
                await emitRustFailure(pin: nil)
                return .legacy
            }
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }

        let pin: AppleExportEnginePin
        if let suppliedPin {
            guard suppliedPin.engine == requestedMode,
                  suppliedPin.calendarTimeZoneIdentifier == calendarTimeZoneIdentifier,
                  suppliedPin.isCompatible(
                      buildInfo: context.buildInfo,
                      registrySnapshot: context.registry
                  ) else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            pin = suppliedPin
        } else {
            do {
                pin = try AppleExportEnginePin(
                    engine: requestedMode,
                    calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
                    buildInfo: context.buildInfo,
                    registrySnapshot: context.registry
                )
            } catch is AppleExportEnginePin.CompatibilityError {
                // Packaged-contract incompatibility is a policy gate, not a selected Rust failure.
                return .legacy
            } catch {
                return .legacy
            }
        }

        if requestedRange != nil, !pin.isRangeCompatible(buildInfo: context.buildInfo) {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }

        let identity = suppliedOperationIdentity ?? identitySource.capture(
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
        )
        guard !identity.requestID.isEmpty,
              !identity.sessionID.isEmpty,
              identity.calendarTimeZoneIdentifier == calendarTimeZoneIdentifier else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let frozenSettings = settingsSnapshot.makeAdvancedExportSettings(
            userDefaults: UserDefaults()
        )
        frozenSettings.exportTimeZoneOverride = TimeZone(
            identifier: calendarTimeZoneIdentifier
        )
        let preparedExports = try orderedRecords.map { record in
            guard wakeDateContext != nil else { return record.preparedExport(settings: frozenSettings) }
            let selected = record.filtered(by: frozenSettings.metricSelection)
            do { try AppleWakeDateMindfulnessProjection.validateCapture(selected) }
            catch is AppleWakeDateMindfulnessProjection.ProjectionError {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return selected.preparedExportAssumingSelectionApplied(settings: frozenSettings)
        }
        // Staged daily artifacts may leave a range-only corpus with capture
        // dates but no native aggregates (for example, provider-only days).
        // Let the reducer omit a metric-free range without failing those files.
        let isRangeOnly = requestedRange != nil && dailyOutputOwnerDates.isEmpty
        guard (isRangeOnly || preparedExports.contains(where: \.hasAnyData)),
              zip(ownerDates, preparedExports).allSatisfy({ pair in
                  !dailyOutputOwnerDates.contains(pair.0) || pair.1.hasAnyData
              }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        var expectedOutputs: [ExpectedOutput] = []
        let nativePlan: NativeExportArtifactPlan?
        if requestedMode == .shadow {
            // Shadow intentionally invokes both renderers; native bytes remain authoritative.
            try nativeRendererPreflight()
            expectedOutputs = try Self.expectedOutputs(
                preparedExports: preparedExports,
                dailyOutputOwnerDates: dailyOutputOwnerDates,
                sourceHealthData: orderedRecords,
                settings: frozenSettings,
                healthSubfolder: settingsSnapshot.healthSubfolder ?? "",
                generatedAt: identity.capturedAt,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
                requestedRange: requestedRange,
                historicalCalendarPeriods: settingsSnapshot.historicalCalendarRollupPeriods
            )
            guard let planned = try? Self.makeNativePlan(
                outputs: expectedOutputs,
                identity: identity,
                pin: pin
            ) else {
                // Shadow is native-authoritative. It cannot proceed without a complete native plan.
                if suppliedPin != nil { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
                return .legacy
            }
            nativePlan = planned
        } else {
            // Rust authority must not invoke or depend on a legacy renderer.
            nativePlan = nil
        }

        var sourceOutputKeys: Set<String> = []
        var rustPlan: NativeExportArtifactPlan
#if os(macOS)
        var typeScriptShadowRequest: AppleV8SavedTypeScriptShadow.Request?
#endif
#if os(macOS) && DEBUG
        var syntheticVaultFrames: (configuration: Data, batches: [Data])?
#endif
#if os(macOS) && DEBUG && HEALTHMD_APPLE_V7_TYPESCRIPT_SHADOW
        var historicalV7ShadowRequest: AppleV7SavedTypeScriptShadow.Request?
#endif
        do {
            let semanticConfiguration = try HealthMdSemanticInputAdapter.sessionConfiguration(
                sessionID: identity.sessionID,
                selection: frozenSettings.metricSelection,
                registry: context.registry,
                customization: frozenSettings.formatCustomization,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
                retainPlatformExtensions: false,
                rollupPeriods: settingsSnapshot.operationRollupPeriods,
                requestedRange: requestedRange,
                captureContext: wakeDateContext
            )
            if wakeDateContext != nil, preparedExports.contains(where: { !$0.filteredData.vitals.bloodPressureSamples.isEmpty }),
               !["blood_pressure_systolic", "blood_pressure_diastolic"].allSatisfy({ frozenSettings.formatCustomization.frontmatterConfig.isFieldEnabled($0) }) {
                // A paired source cannot bypass the same disabled-output authority
                // previously enforced by the bounded native-detail adapter.
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            let semanticBatches = try HealthMdSemanticInputAdapter.boundedBatches(
                sessionID: identity.sessionID,
                healthData: (wakeDateContext == nil ? orderedRecords : preparedExports.map(\.filteredData)).map { record in
                    // Unselected native views must not calculate unused summaries before core filtering.
                    var aggregate = record
                    if wakeDateContext != nil {
                        aggregate.providers = nil
                        aggregate = AppleWakeDateQuantityProjection.aggregateRecord(from: aggregate)
                        aggregate = AppleWakeDateCorrelationProjection.aggregateRecord(from: aggregate)
                    }
                    return aggregate
                },
                registry: context.registry,
                customization: frozenSettings.formatCustomization,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
                captureContext: wakeDateContext,
                includeArchiveExtensions: wakeDateContext == nil
            )
            let semanticFrames = semanticBatches.map(\.data)
            var renderOptions = HealthMdRenderInputAdapter.Options(
                requestID: identity.requestID,
                formats: frozenSettings.exportFormats
                    .sorted(by: { $0.rawValue < $1.rawValue })
                    .map(Self.renderFormatIdentifier)
            )
            renderOptions.renderProfileRevision = pin.renderProfileRevision
            renderOptions.unitSystem = frozenSettings.formatCustomization.unitPreference == .imperial
                ? "imperial"
                : "metric"
            renderOptions.includeMetadata = frozenSettings.includeMetadata
            renderOptions.groupByCategory = frozenSettings.groupByCategory
            renderOptions.rangeOnly = wakeDateContext != nil && isRangeOnly && requestedMode == .rust
            renderOptions.includePlatformExtensions = false
            renderOptions.composeWorkoutRecordsNatively = wakeDateContext != nil
            renderOptions.composeStateOfMindRecordsNatively = wakeDateContext != nil
            let captureStatuses = Set(preparedExports.map {
                Self.rawCaptureStatusIdentifier($0.filteredData.healthKitRecordCaptureStatus)
            })
            guard let captureStatus = captureStatuses.first else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            if captureStatuses.count != 1 && wakeDateContext == nil {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            // Per-day archive diagnostics and native composition retain each exact status.
            renderOptions.rawCaptureStatus = captureStatuses.count == 1 ? captureStatus : "not_requested"
            // Both planners return fresh artifacts. The native writer applies the frozen
            // Append or Update behavior later using the actual destination file.
            renderOptions.writeMode = "overwrite"
            if !settingsSnapshot.operationRollupPeriods.isEmpty {
                renderOptions.rollupGeneratedAt = HealthRollupDateFormatting.timestampString(
                    identity.capturedAt
                )
            }
            renderOptions.baseDirectory = ExportPathPlanner.normalizedRelativePath(
                settingsSnapshot.healthSubfolder ?? ""
            )
            renderOptions.filenameTemplate = frozenSettings.filenameFormat
            renderOptions.folderTemplate = ExportPathPlanner.normalizedRelativePath(
                frozenSettings.folderStructure
            )
            if frozenSettings.organizeFormatsIntoFolders {
                renderOptions.markdownFolder = ExportFormat.markdown.formatFolderName
                renderOptions.basesFolder = ExportFormat.obsidianBases.formatFolderName
                renderOptions.jsonFolder = ExportFormat.json.formatFolderName
                renderOptions.csvFolder = ExportFormat.csv.formatFolderName
            }

            let presentationByOwnerDate: [String: HealthData]
            if requestedMode == .shadow || wakeDateContext != nil {
                // Successor JSON preparation is explicit, not a call to a historical writer.
                presentationByOwnerDate = Dictionary(
                    uniqueKeysWithValues: zip(ownerDates, preparedExports.map { prepared in
                        var aggregate = prepared.filteredData
                        if wakeDateContext != nil {
                            aggregate.providers = nil
                            aggregate = AppleWakeDateQuantityProjection.aggregateRecord(from: aggregate)
                            aggregate = AppleWakeDateCorrelationProjection.aggregateRecord(from: aggregate)
                            aggregate = AppleWakeDateSleepStageProjection.aggregatePresentation(from: aggregate)
                        }
                        return aggregate
                    })
                )
            } else {
                // Rust authority must not call `toMarkdown`, `toCSVThrowing`, or
                // `toJSONThrowing` through native profile-document capture.
                presentationByOwnerDate = [:]
            }
            func encodeRenderInput(_ semanticResult: Data) throws -> HealthMdRenderInputAdapter.EncodedInput {
                try HealthMdRenderInputAdapter.encode(
                    semanticResult: semanticResult,
                    registry: context.registry,
                    calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
                    options: renderOptions,
                    presentationByOwnerDate: presentationByOwnerDate,
                    allowNativeProfileDocuments: requestedMode == .shadow || wakeDateContext != nil,
                    presentationCustomization: frozenSettings.formatCustomization,
                    captureContext: wakeDateContext
                )
            }
            var selectedPreview: (semantic: Data, input: HealthMdRenderInputAdapter.EncodedInput, plan: NativeExportArtifactPlan)?
#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW))
            if let candidate = syntheticDailyPreview, surface == .preview, requestedMode == .rust,
               settingsSnapshot.detailPolicy == .summary,
               candidate.supportsRollups(settingsSnapshot.operationRollupPeriods, hasRange: requestedRange != nil),
               !isRangeOnly,
               !settingsSnapshot.dailyNoteInjection.enabled, !settingsSnapshot.individualTracking.globalEnabled,
               !settingsSnapshot.archiveExportFiles, dailyOutputOwnerDates == Set(ownerDates),
               ownerDates.count <= 31, candidate.admits(identity, pin: pin) {
                do {
                    let paths = try Dictionary(uniqueKeysWithValues: zip(ownerDates, preparedExports).map { owner, prepared in
                        let byPath = try Self.pureRustDailyFormatsByPath(
                            preparedExports: [prepared], dailyOutputOwnerDates: [owner], settings: frozenSettings,
                            healthSubfolder: settingsSnapshot.healthSubfolder ?? "",
                            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
                        )
                        return (owner, Dictionary(uniqueKeysWithValues: byPath.map { path, format in
                            (Self.renderFormatIdentifier(format), path)
                        }))
                    })
                    let semantic = try await candidate.processSemantics(semanticConfiguration, semanticFrames)
                    try Task.checkCancellation()
                    let input = try encodeRenderInput(semantic)
                    let mediaByFormat = Dictionary(uniqueKeysWithValues: frozenSettings.exportFormats.map {
                        (Self.renderFormatIdentifier($0), Self.mediaType(for: $0))
                    })
                    if let plan = try await candidate.plan(input: input, paths: paths, mediaByFormat: mediaByFormat, pin: pin,
                        mixedSemantic: requestedRange == nil ? nil : semantic) {
                        selectedPreview = (semantic, input, plan)
                    }
                } catch {
                    // Cancellation from an isolated candidate is a refusal while the preview is active.
                    try Task.checkCancellation()
                }
                candidate.record(selectedPreview == nil ? .refused : .selected)
            }
#endif
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
            let previewCandidate = surface == .preview && isRangeOnly && requestedMode == .rust
                && settingsSnapshot.detailPolicy == .summary ? syntheticRangePreview : nil
            // Candidate semantic bytes may reach only candidate planning. A refusal
            // replays the captured configuration and frames through both native stages.
            if let previewCandidate, previewCandidate.usesTypeScriptSemantics,
               let semantic = try await previewCandidate.semanticResult(
                   configuration: semanticConfiguration, batches: semanticFrames, pin: pin, registry: context.registry),
               let input = try? encodeRenderInput(semantic),
               let plan = try await previewCandidate.plan(configuration: input.configuration, semanticResult: semantic,
                   pin: pin, semanticInput: (semanticConfiguration, semanticFrames)) {
                selectedPreview = (semantic, input, plan)
            }
#endif
            try Task.checkCancellation()
            let semanticResult: Data
            if let selectedPreview {
                semanticResult = selectedPreview.semantic
            } else {
                semanticResult = try await coreExecutor.processSemantic(configuration: semanticConfiguration, batches: semanticFrames)
            }
            if wakeDateContext != nil {
                sourceOutputKeys = try AppleWakeDateWorkoutProjection.selectedOutputKeys(from: semanticResult)
            }
            let renderInput = try selectedPreview?.input ?? encodeRenderInput(semanticResult)
            let selectedRender: NativeExportArtifactPlan?
#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
            if let previewCandidate, !previewCandidate.usesTypeScriptSemantics {
                selectedRender = try await previewCandidate.plan(
                    configuration: renderInput.configuration, semanticResult: semanticResult, pin: pin)
            } else {
                selectedRender = selectedPreview?.plan
            }
#else
            selectedRender = nil
#endif
            let completePlan: NativeExportArtifactPlan
            if let selectedRender {
                completePlan = selectedRender
            } else {
                let corePlan = try await coreExecutor.render(configuration: renderInput.configuration,
                    semanticResult: semanticResult, batches: renderInput.batches)
                completePlan = try CoreArtifactPlanConverter.convert(corePlan, pin: pin)
            }
#if os(macOS) && DEBUG
            if AppleV8SyntheticVaultComparison.isCapturing {
                syntheticVaultFrames = (semanticConfiguration, semanticBatches.map(\.data))
            }
#endif
#if os(macOS)
            if AppleV8SavedTypeScriptShadow.isEnabled,
               let program = AppleV8SavedTypeScriptShadow.program(
                   surface: surface, savedPin: suppliedPin,
                   ownerDates: ownerDates, hasRange: requestedRange != nil,
                   formats: settingsSnapshot.exportFormats,
                   isFrozenOverwrite: settingsSnapshot.appleExportEngineAuthorityIsFrozen
                       && settingsSnapshot.writeMode == .overwrite
               ) {
                typeScriptShadowRequest = AppleV8SavedTypeScriptShadow.Request(
                    program: program, identity: identity, pin: pin,
                    semanticConfiguration: semanticConfiguration,
                    semanticBatches: semanticBatches.map(\.data), semanticResult: semanticResult,
                    renderConfiguration: renderInput.configuration, renderBatches: renderInput.batches
                )
            }
#endif
#if os(macOS) && DEBUG && HEALTHMD_APPLE_V7_TYPESCRIPT_SHADOW
            historicalV7ShadowRequest = AppleV7SavedTypeScriptShadow.Request(
                surface: surface, savedPin: suppliedPin, ownerDates: ownerDates,
                hasRollups: requestedRange != nil || !settingsSnapshot.operationRollupPeriods.isEmpty,
                formats: settingsSnapshot.exportFormats,
                isFrozenOverwrite: settingsSnapshot.appleExportEngineAuthorityIsFrozen
                    && settingsSnapshot.writeMode == .overwrite,
                identity: identity, semanticBatchCount: semanticBatches.count,
                semanticResult: semanticResult, renderConfiguration: renderInput.configuration,
                renderBatches: renderInput.batches
            )
#endif
            if requestedMode == .shadow {
                rustPlan = try Self.filterPlan(
                    completePlan,
                    expectedRelativePaths: Set(expectedOutputs.map(\.relativePath)),
                    pin: pin
                )
            } else {
                let dailyFormatsByPath = try Self.pureRustDailyFormatsByPath(
                    preparedExports: preparedExports,
                    dailyOutputOwnerDates: dailyOutputOwnerDates,
                    settings: frozenSettings,
                    healthSubfolder: settingsSnapshot.healthSubfolder ?? "",
                    calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
                )
                rustPlan = try Self.filterPureRustPlan(
                    completePlan,
                    dailyPaths: Set(dailyFormatsByPath.keys),
                    healthSubfolder: settingsSnapshot.healthSubfolder ?? "",
                    pin: pin
                )
                expectedOutputs = try Self.pureRustOutputs(
                    from: rustPlan,
                    semanticResult: semanticResult,
                    dailyFormatsByPath: dailyFormatsByPath,
                    settings: settingsSnapshot,
                    healthSubfolder: settingsSnapshot.healthSubfolder ?? ""
                )
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if requestedMode == .shadow {
                await emitRustFailure(pin: pin)
                let shadowNativePlan = try Self.requireShadowNativePlan(nativePlan)
                return try Self.plannedOperation(
                    authority: .shadow,
                    identity: identity,
                    pin: pin,
                    nativePlan: shadowNativePlan,
                    selectedPlan: shadowNativePlan,
                    expectedOutputs: expectedOutputs
                )
            }
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }

        if wakeDateContext != nil,
           settingsSnapshot.detailPolicy.includesCanonicalArchive || preparedExports.contains(where: {
               !$0.snapshot.partialFailures.isEmpty || $0.snapshot.providers?.isEmpty == false
                   || AppleWakeDateQuantityProjection(data: $0.filteredData).hasRecords
                   || !$0.filteredData.sleep.stages.isEmpty
                   || !$0.filteredData.vitals.bloodPressureSamples.isEmpty
                   || !$0.filteredData.workouts.isEmpty
                   || !$0.filteredData.mindfulness.exportedStateOfMindEntries.isEmpty
           }) {
            rustPlan = try await AppleWakeDateArchiveComposer.compose(plan: rustPlan, pin: pin,
                prepared: preparedExports, settings: frozenSettings, sourceOutputKeys: sourceOutputKeys,
                healthSubfolder: settingsSnapshot.healthSubfolder ?? "",
                dailyOutputOwnerDates: dailyOutputOwnerDates)
        }

        switch requestedMode {
        case .shadow:
            let shadowNativePlan = try Self.requireShadowNativePlan(nativePlan)
            let diagnostics = NativeExportPlanComparator.compare(
                native: shadowNativePlan,
                rust: rustPlan,
                pin: pin,
                options: comparisonOptions
            )
            await diagnosticSink(.comparisonCompleted(
                ShadowExportComparisonCompletedDiagnostic(
                    profile: AppleExportEnginePin.profileID,
                    semanticProfileRevision: pin.semanticProfileRevision,
                    renderProfileRevision: pin.renderProfileRevision,
                    matches: diagnostics.isEmpty,
                    mismatchCount: UInt32(clamping: diagnostics.count)
                )
            ))
            for diagnostic in diagnostics {
                await diagnosticSink(.planMismatch(diagnostic))
            }
#if os(macOS)
            if let typeScriptShadowRequest, shadowNativePlan == rustPlan {
                await AppleV8SavedTypeScriptShadow.observe(typeScriptShadowRequest, incumbent: shadowNativePlan)
            }
#endif
#if os(macOS) && DEBUG
            if let syntheticVaultFrames, shadowNativePlan == rustPlan {
                AppleV8SyntheticVaultComparison.offer(
                    surface: surface, configuration: syntheticVaultFrames.configuration, batches: syntheticVaultFrames.batches,
                    incumbent: shadowNativePlan
                )
            }
#endif
#if os(macOS) && DEBUG && HEALTHMD_APPLE_V7_TYPESCRIPT_SHADOW
            if let historicalV7ShadowRequest {
                await AppleV7SavedTypeScriptShadow.observe(
                    historicalV7ShadowRequest, native: shadowNativePlan, rust: rustPlan
                )
            }
#endif
            return try Self.plannedOperation(
                authority: .shadow,
                identity: identity,
                pin: pin,
                nativePlan: shadowNativePlan,
                selectedPlan: shadowNativePlan,
                expectedOutputs: expectedOutputs
            )
        case .rust:
            do {
                return try Self.plannedOperation(
                    authority: .rust,
                    identity: identity,
                    pin: pin,
                    nativePlan: nativePlan,
                    selectedPlan: rustPlan,
                    expectedOutputs: expectedOutputs
                )
            } catch {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
        case .legacy:
            return .legacy
        }
    }

    private static func wakeDateCaptureContext(
        records: [HealthData], settings: ExportSettingsSnapshot
    ) throws -> AppleSleepCaptureContext? {
        let context = settings.sleepCaptureContext
        let requestsWakeDate = context?.sleepDayAttribution == .morningEnds
            || settings.appleExportEnginePin?.isWakeDate == true
            || records.contains { $0.timeContext.sleepDayAttribution == .morningEnds }
        guard requestsWakeDate else { return nil }
        guard let context, context.sleepDayAttribution == .morningEnds,
              context.exportProfileID == "apple-v11",
              let identifier = settings.calendarTimeZoneIdentifier,
              TimeZone(identifier: identifier)?.identifier == context.calendarTimeZoneIdentifier,
              settings.appleExportEnginePin?.calendarTimeZoneIdentifier == identifier,
              records.allSatisfy({
                  $0.timeContext.sleepDayAttribution == .morningEnds
                      && TimeZone(identifier: $0.timeContext.calendarTimeZoneIdentifier)?.identifier
                          == context.calendarTimeZoneIdentifier
              }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return context
    }

    private static func supportsWakeDate(
        records: [HealthData], settings: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        surface.supportsWakeDateFiles
            && !settings.exportFormats.isEmpty && settings.exportFormats.isSubset(of: Set(ExportFormat.allCases))
            // Provider facts are composed natively after aggregate attestation.
            // Registry 2's original workout extrema fold as sums. Keep those immutable rules
            // out of new workout range planning until separately versioned rules are qualified.
            && !(settings.generateRangeSummary && settings.appleExportEnginePin?.registryVersion == 2
                && settings.metricSelection.enabledMetricIDs.contains("workouts")
                && records.contains { !$0.workouts.isEmpty })
    }

    static func supports(
        healthData: HealthData,
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        supports(
            healthData: [healthData],
            settingsSnapshot: settingsSnapshot,
            surface: surface
        )
    }

    static func supports(
        healthData: [HealthData],
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        !healthData.isEmpty
            && supports(settingsSnapshot: settingsSnapshot, surface: surface)
            && healthData.allSatisfy {
                ($0.healthKitRecordArchive == nil
                    || (settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds
                        && settingsSnapshot.detailPolicy.includesCanonicalArchive))
                    && settingsSnapshot.calendarTimeZoneIdentifier
                        == $0.timeContext.calendarTimeZoneIdentifier
            }
    }

    /// Settings-only half of the strict simple-operation gate. Connected receivers use it before
    /// accepting streamed work, then repeat the complete immutable-record gate before each write.
    static func supports(
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        supportsSettings(settingsSnapshot: settingsSnapshot, surface: surface,
            allowsUnpinnedWakeDateDetails: false)
    }

    /// Configuration preflight before acquiring a fresh successor pin. Actual
    /// artifact planning still requires the complete compatible immutable pin.
    static func supportsNewWakeDateSettings(
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        guard settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds,
              settingsSnapshot.sleepCaptureContext?.exportProfileID == "apple-v11",
              settingsSnapshot.appleExportEnginePin == nil,
              surface.supportsWakeDateFiles else { return false }
        let rendering: ExportSettingsSnapshot
        if settingsSnapshot.dailyNoteInjection.enabled {
            guard supportsWakeDateNoteSurface(surface) else { return false }
            rendering = settingsForComposedNotes(settingsSnapshot)
        } else { rendering = settingsSnapshot }
        return supportsSettings(settingsSnapshot: rendering, surface: surface,
            allowsUnpinnedWakeDateDetails: true)
    }

    static func settingsForComposedNotes(_ snapshot: ExportSettingsSnapshot) -> ExportSettingsSnapshot {
        var rendering = snapshot
        rendering.dailyNoteInjection.enabled = false
        rendering.dailyNoteInjection.dailyNotesOnly = false
        if snapshot.dailyNotesOnlyModeEnabled {
            rendering.exportFormats = [.json]
            rendering.archiveExportFiles = false
            rendering.summaryOnlyExport = false
            rendering.generateRangeSummary = false
            rendering = rendering.forDailyArtifactPreview()
            rendering.individualTracking.globalEnabled = false
        }
        return rendering
    }

    private static func supportsWakeDateNoteSurface(_ surface: AppleExportOperationSurface) -> Bool {
        [.localVaultWithoutSideEffects, .localVaultRangeWithoutSideEffects, .localVaultRangeWithProviderSidecars,
         .preview, .connectedReceivedRangeWithoutSideEffects, .connectedReceivedRangeWithProviderSidecars,
         .directGeneratedFilesWithoutSideEffects, .directGeneratedFilesWithProviderSidecars].contains(surface)
    }

    static func supportsComposedWakeDateNotes(settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface) -> Bool {
        settingsSnapshot.dailyNoteInjection.enabled && settingsSnapshot.appleExportEnginePin?.hasExplicitWakeDateContracts == true
            && supportsWakeDateNoteSurface(surface)
            && supportsSettings(settingsSnapshot: settingsForComposedNotes(settingsSnapshot), surface: surface,
                allowsUnpinnedWakeDateDetails: false)
    }

    private static func supportsSettings(
        settingsSnapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface,
        allowsUnpinnedWakeDateDetails: Bool
    ) -> Bool {
        guard (surface != .localVaultRangeWithProviderSidecars && surface != .directGeneratedFilesWithProviderSidecars
                && surface != .connectedReceivedRangeWithProviderSidecars)
                || settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds else { return false }
        let supportsWakeDateDetails = settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds
            && settingsSnapshot.sleepCaptureContext?.exportProfileID == "apple-v11"
            && (allowsUnpinnedWakeDateDetails
                || (settingsSnapshot.appleExportEnginePin?.isWakeDate == true
                    && settingsSnapshot.appleExportEnginePin?.engine == .rust))
            && surface.supportsWakeDateFiles
        let hasConfiguredRollups = !settingsSnapshot.operationRollupPeriods.isEmpty
        let isRangeSurface = surface == .localVaultRangeWithoutSideEffects
            || surface == .localVaultRangeWithProviderSidecars
            || surface == .directGeneratedFilesWithoutSideEffects
            || surface == .directGeneratedFilesWithProviderSidecars
            || surface == .connectedReceivedRangeWithoutSideEffects
            || surface == .connectedReceivedRangeWithProviderSidecars
            || (surface == .preview && settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds)
        let isSummaryOnly = settingsSnapshot.summaryOnlyExport
            && hasConfiguredRollups
            && !settingsSnapshot.exportFormats.isEmpty
        let supportsWakeDateLocalCompanions = supportsWakeDateDetails
            && (surface == .localVaultRangeWithoutSideEffects
                || surface == .localVaultRangeWithProviderSidecars || surface == .preview)
        let supportsWakeDateCompanions = supportsWakeDateLocalCompanions
            || (supportsWakeDateDetails && (surface == .connectedReceivedRangeWithoutSideEffects
                || surface == .connectedReceivedRangeWithProviderSidecars
                || surface == .directGeneratedFilesWithoutSideEffects || surface == .directGeneratedFilesWithProviderSidecars))
        guard surface == .localVaultWithoutSideEffects
                || surface == .localVaultRangeWithoutSideEffects
                || surface == .localVaultRangeWithProviderSidecars
                || surface == .directGeneratedFilesWithoutSideEffects
                || surface == .directGeneratedFilesWithProviderSidecars
                || surface == .connectedReceivedFilesWithoutSideEffects
                || surface == .connectedReceivedRangeWithoutSideEffects
                || surface == .connectedReceivedRangeWithProviderSidecars
                || surface == .preview,
              settingsSnapshot.healthSubfolder != nil,
              let calendarTimeZoneIdentifier = settingsSnapshot.calendarTimeZoneIdentifier,
              AppleExportEnginePin.isIANAIdentifier(calendarTimeZoneIdentifier),
              TimeZone(identifier: calendarTimeZoneIdentifier) != nil,
              (settingsSnapshot.writeMode == .overwrite || supportsWakeDateDetails),
              !settingsSnapshot.exportFormats.isEmpty,
              settingsSnapshot.exportFormats.isSubset(of: Set(ExportFormat.allCases)),
              (!settingsSnapshot.archiveExportFiles || supportsWakeDateCompanions),
              (!settingsSnapshot.summaryOnlyExport
                || (isSummaryOnly && isRangeSurface)
                || (!hasConfiguredRollups && isRangeSurface)),
              (!settingsSnapshot.detailPolicy.hasAnyDetail || supportsWakeDateDetails),
              (!hasConfiguredRollups || isRangeSurface),
              !settingsSnapshot.dailyNoteInjection.enabled,
              (!settingsSnapshot.individualTracking.globalEnabled || supportsWakeDateCompanions) else {
            return false
        }
        return true
    }

    private func emitRustFailure(pin: AppleExportEnginePin?) async {
        await diagnosticSink(.rustRenderFailed(ShadowExportFailureDiagnostic(
            profile: pin?.profile ?? AppleExportEnginePin.profileID,
            semanticProfileRevision: pin?.semanticProfileRevision ?? 1,
            renderProfileRevision: pin?.renderProfileRevision ?? 2,
            kind: .rustRenderFailed
        )))
    }

    private static func requireShadowNativePlan(
        _ plan: NativeExportArtifactPlan?
    ) throws -> NativeExportArtifactPlan {
        guard let plan else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return plan
    }

    private struct ExpectedOutput {
        let kind: AppleLooseDailyArtifactKind
        let format: ExportFormat
        let relativePath: String
        /// Present only for shadow's native-authoritative plan. Rust authority carries descriptors
        /// derived from the selected Rust plan and never asks a native renderer for bytes.
        let nativeContent: String?
    }

    private static func expectedOutputs(
        preparedExports: [PreparedHealthDataExport],
        dailyOutputOwnerDates: Set<String>,
        sourceHealthData: [HealthData],
        settings: AdvancedExportSettings,
        healthSubfolder: String,
        generatedAt: Date,
        calendarTimeZoneIdentifier: String,
        requestedRange: HealthRollupRangeRequest?,
        historicalCalendarPeriods: [HealthRollupPeriod]? = nil
    ) throws -> [ExpectedOutput] {
        let root = URL(fileURLWithPath: "/__HealthMdPlanningRoot__", isDirectory: true)
        let daily = try preparedExports.flatMap { preparedExport -> [ExpectedOutput] in
            let ownerDate = HealthKitDailyOwnershipMetadata.ownerDate(
                for: preparedExport.filteredData.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
            guard dailyOutputOwnerDates.contains(ownerDate) else { return [] }
            return try ExportPathPlanner.aggregateOutputTargets(
                vaultURL: root,
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: preparedExport.filteredData.date
            ).map { target in
                ExpectedOutput(
                    kind: .daily,
                    format: target.format,
                    relativePath: target.relativePath,
                    nativeContent: try preparedExport.content(
                        format: target.format,
                        settings: settings
                    )
                )
            }
        }
        let summaries: [HealthRollupSummary]
        if let periods = historicalCalendarPeriods, !periods.isEmpty {
            var calendar = Calendar.current
            calendar.timeZone = TimeZone(identifier: calendarTimeZoneIdentifier) ?? .gmt
            summaries = HealthRollupExporter.makeSummaries(
                from: sourceHealthData, settings: settings, periods: periods,
                generatedAt: generatedAt, calendar: calendar
            )
        } else if let requestedRange, !settings.enabledRollupPeriods.isEmpty {
            summaries = HealthRollupExporter.makeSummaries(
                from: sourceHealthData, requestedRange: requestedRange,
                settings: settings, generatedAt: generatedAt
            )
        } else {
            return daily
        }
        let rollups = HealthRollupExporter.outputTargets(
            for: summaries,
            healthSubfolder: healthSubfolder,
            settings: settings
        ).map {
            ExpectedOutput(
                kind: .rollup,
                format: $0.format,
                relativePath: $0.relativePath,
                nativeContent: $0.content
            )
        }
        return daily + rollups
    }

    private static func makeNativePlan(
        outputs: [ExpectedOutput],
        identity: AppleExportOperationIdentity,
        pin: AppleExportEnginePin
    ) throws -> NativeExportArtifactPlan {
        let artifacts = try outputs.map { output in
            guard let originalContent = output.nativeContent else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            let nativeContent = try HealthMdRenderInputAdapter.historicalNativeContent(
                originalContent, format: output.format, profile: pin.profile
            )
            let data = Data(nativeContent.utf8)
            let digest = NativeExportArtifact.sha256(of: data)
            let mediaType = mediaType(for: output.format)
            let writeMode = CoreArtifactWriteMode.overwrite
            return try NativeExportArtifact(
                role: .file,
                id: NativeExportArtifactPlan.artifactID(
                    requestID: identity.requestID,
                    sessionID: identity.sessionID,
                    profile: pin.coreProfile,
                    relativePath: output.relativePath,
                    mediaType: mediaType,
                    writeMode: writeMode,
                    contentSHA256: digest
                ),
                relativePath: output.relativePath,
                mediaType: mediaType,
                writeMode: writeMode,
                inlineData: data,
                byteCount: UInt64(data.count),
                sha256: digest
            )
        }
        return try NativeExportArtifactPlan(
            artifactPlanVersion: pin.artifactPlanVersion,
            requestID: identity.requestID,
            sessionID: identity.sessionID,
            profile: pin.coreProfile,
            artifacts: artifacts,
            totalByteCount: artifacts.reduce(0) { $0 + $1.byteCount },
            pin: pin
        )
    }

    private static func filterPlan(
        _ plan: NativeExportArtifactPlan,
        expectedRelativePaths: Set<String>,
        pin: AppleExportEnginePin
    ) throws -> NativeExportArtifactPlan {
        let artifacts = plan.artifacts.filter { expectedRelativePaths.contains($0.relativePath) }
        guard artifacts.count == expectedRelativePaths.count else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return try NativeExportArtifactPlan(
            artifactPlanVersion: plan.artifactPlanVersion,
            requestID: plan.requestID,
            sessionID: plan.sessionID,
            profile: plan.profile,
            artifacts: artifacts,
            totalByteCount: artifacts.reduce(0) { $0 + $1.byteCount },
            pin: pin
        )
    }

    private static func pureRustDailyFormatsByPath(
        preparedExports: [PreparedHealthDataExport],
        dailyOutputOwnerDates: Set<String>,
        settings: AdvancedExportSettings,
        healthSubfolder: String,
        calendarTimeZoneIdentifier: String
    ) throws -> [String: ExportFormat] {
        let root = URL(fileURLWithPath: "/__HealthMdPlanningRoot__", isDirectory: true)
        var formatsByPath: [String: ExportFormat] = [:]
        for preparedExport in preparedExports {
            let ownerDate = HealthKitDailyOwnershipMetadata.ownerDate(
                for: preparedExport.filteredData.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
            guard dailyOutputOwnerDates.contains(ownerDate) else { continue }
            for target in try ExportPathPlanner.aggregateOutputTargets(
                vaultURL: root,
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: preparedExport.filteredData.date
            ) {
                guard formatsByPath.updateValue(target.format, forKey: target.relativePath) == nil else {
                    throw AppleLooseDailyExportPlannerError.rustPlanningFailed
                }
            }
        }
        return formatsByPath
    }

    private static func filterPureRustPlan(
        _ plan: NativeExportArtifactPlan,
        dailyPaths: Set<String>,
        healthSubfolder: String,
        pin: AppleExportEnginePin
    ) throws -> NativeExportArtifactPlan {
        let prefix = rollupPathPrefix(healthSubfolder: healthSubfolder)
        let artifacts = plan.artifacts.filter {
            dailyPaths.contains($0.relativePath) || $0.relativePath.hasPrefix(prefix)
        }
        return try NativeExportArtifactPlan(
            artifactPlanVersion: plan.artifactPlanVersion,
            requestID: plan.requestID,
            sessionID: plan.sessionID,
            profile: plan.profile,
            artifacts: artifacts,
            totalByteCount: artifacts.reduce(0) { $0 + $1.byteCount },
            pin: pin
        )
    }

    private static func pureRustOutputs(
        from plan: NativeExportArtifactPlan,
        semanticResult: Data,
        dailyFormatsByPath: [String: ExportFormat],
        settings: ExportSettingsSnapshot,
        healthSubfolder: String
    ) throws -> [ExpectedOutput] {
        guard let root = try JSONSerialization.jsonObject(with: semanticResult) as? [String: Any],
              root["schema"] as? String == "healthmd.semantic_result",
              root["state"] as? String == "completed",
              let rollups = root["rollups"] as? [[String: Any]] else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let prefix = rollupPathPrefix(healthSubfolder: healthSubfolder)
        let formats = settings.exportFormats.sorted { $0.rawValue < $1.rawValue }
        var expectedFormatsByPath: [String: ExportFormat] = [:]
        for rollup in rollups {
            guard let period = rollup["period"] as? String,
                  let startDate = rollup["start_date"] as? String,
                  let endDate = rollup["end_date"] as? String else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            let (periodFolder, periodIdentifier) = try pureRustPeriodPath(
                period: period,
                startDate: startDate,
                endDate: endDate,
                settings: settings
            )
            for format in formats {
                let formatFolder = settings.organizeFormatsIntoFolders
                    ? "\(format.formatFolderName)/"
                    : ""
                let basesSuffix = format == .obsidianBases
                    && !settings.organizeFormatsIntoFolders ? "-bases" : ""
                let path = "\(prefix)\(formatFolder)\(periodFolder)/"
                    + "\(periodIdentifier)\(basesSuffix).\(format.fileExtension)"
                guard expectedFormatsByPath.updateValue(format, forKey: path) == nil else {
                    throw AppleLooseDailyExportPlannerError.rustPlanningFailed
                }
            }
        }
        guard plan.artifacts.count == expectedFormatsByPath.count + dailyFormatsByPath.count else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return try plan.artifacts.map { artifact in
            let dailyFormat = dailyFormatsByPath[artifact.relativePath]
            let rollupFormat = expectedFormatsByPath[artifact.relativePath]
            guard artifact.role == .file,
                  let format = dailyFormat ?? rollupFormat,
                  (dailyFormat == nil) != (rollupFormat == nil),
                  artifact.mediaType == mediaType(for: format),
                  artifact.writeMode == .overwrite else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return ExpectedOutput(
                kind: dailyFormat == nil ? .rollup : .daily,
                format: format,
                relativePath: artifact.relativePath,
                nativeContent: nil
            )
        }
    }

    private static func pureRustPeriodPath(
        period: String,
        startDate: String,
        endDate: String,
        settings: ExportSettingsSnapshot
    ) throws -> (folder: String, identifier: String) {
        let pieces = startDate.split(separator: "-", omittingEmptySubsequences: false)
        guard pieces.count == 3,
              pieces[0].count == 4,
              pieces[1].count == 2,
              pieces[2].count == 2,
              let year = Int(pieces[0]),
              let month = Int(pieces[1]),
              let day = Int(pieces[2]) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .gmt
        var dateComponents = DateComponents()
        dateComponents.calendar = calendar
        dateComponents.timeZone = .gmt
        dateComponents.year = year
        dateComponents.month = month
        dateComponents.day = day
        guard let date = calendar.date(from: dateComponents),
              calendar.component(.year, from: date) == year,
              calendar.component(.month, from: date) == month,
              calendar.component(.day, from: date) == day else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        switch period {
        case "range":
            guard settings.generateRangeSummary,
                  let requestedRange = try? HealthRollupRangeRequest(
                    ownerDateIdentifiers: [startDate, endDate],
                    calendarTimeZoneIdentifier: settings.calendarTimeZoneIdentifier ?? ""
                  ),
                  requestedRange.periodID == "\(startDate)_to_\(endDate)" else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return ("Range", requestedRange.periodID)
        case "iso_week":
            guard settings.generateWeeklyRollups,
                  calendar.component(.weekday, from: date) == 2 else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return (
                "Weekly",
                String(
                    format: "%04d-W%02d",
                    calendar.component(.yearForWeekOfYear, from: date),
                    calendar.component(.weekOfYear, from: date)
                )
            )
        case "calendar_month":
            guard settings.generateMonthlyRollups, day == 1 else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return ("Monthly", String(format: "%04d-%02d", year, month))
        case "calendar_year":
            guard settings.generateYearlyRollups, month == 1, day == 1 else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return ("Yearly", String(format: "%04d", year))
        default:
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
    }

    private static func rollupPathPrefix(healthSubfolder: String) -> String {
        let base = ExportPathPlanner.normalizedRelativePath(healthSubfolder)
        return base.isEmpty ? "Rollups/" : "\(base)/Rollups/"
    }

    private static func plannedOperation(
        authority: ExportEngineMode,
        identity: AppleExportOperationIdentity,
        pin: AppleExportEnginePin,
        nativePlan: NativeExportArtifactPlan?,
        selectedPlan: NativeExportArtifactPlan,
        expectedOutputs: [ExpectedOutput]
    ) throws -> AppleLooseDailyPlanResolution {
        guard selectedPlan.requestID == identity.requestID,
              selectedPlan.sessionID == identity.sessionID,
              selectedPlan.artifacts.count == expectedOutputs.count else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }

        let artifacts = try zip(expectedOutputs, selectedPlan.artifacts).map { output, artifact in
            guard artifact.role == .file,
                  artifact.relativePath == output.relativePath,
                  artifact.mediaType == mediaType(for: output.format),
                  artifact.writeMode == .overwrite else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            return AppleLooseDailyPlannedArtifact(
                kind: output.kind,
                format: output.format,
                artifact: artifact
            )
        }
        return .planned(AppleLooseDailyPlannedOperation(
            authority: authority,
            identity: identity,
            pin: pin,
            nativePlan: nativePlan,
            selectedPlan: selectedPlan,
            artifacts: artifacts
        ))
    }

    private static func renderFormatIdentifier(_ format: ExportFormat) -> String {
        switch format {
        case .markdown: "markdown"
        case .obsidianBases: "obsidian_bases"
        case .json: "json"
        case .csv: "csv"
        }
    }

    private static func mediaType(for format: ExportFormat) -> String {
        switch format {
        case .markdown, .obsidianBases: "text/markdown; charset=utf-8"
        case .json: "application/json"
        case .csv: "text/csv; charset=utf-8"
        }
    }

    private static func rawCaptureStatusIdentifier(
        _ status: HealthKitRecordCaptureStatus
    ) -> String {
        switch status {
        case .complete: "complete"
        case .partial: "partial"
        case .notRequested: "not_requested"
        case .legacyUnavailable: "legacy_unavailable"
        }
    }
}

nonisolated struct AppleLooseDailyPreviewArtifact: Equatable, Sendable {
    let format: ExportFormat
    let relativePath: String
    let preview: ExportArtifactTextPreview
}

/// Async, destination-free helper used by preview UI. `nil` means the operation is deliberately
/// legacy; a Rust planning failure is thrown and never converted into a legacy preview.
@MainActor
enum AppleLooseDailyExportPreviewPlanner {
    static func rangeArtifacts(
        healthData: [HealthData], requestedRange: HealthRollupRangeRequest,
        settingsSnapshot: ExportSettingsSnapshot,
        planner: any AppleLooseDailyRangeExportPlanning
    ) async throws -> [AppleLooseDailyPlannedArtifact] {
        guard settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds,
              settingsSnapshot.generateRangeSummary else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        guard !settingsSnapshot.dailyNotesOnlyModeEnabled else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        var rendering = settingsSnapshot
        rendering.dailyNoteInjection.enabled = false
        rendering.dailyNoteInjection.dailyNotesOnly = false
        let resolution = try await planner.planRange(healthData: healthData,
            dailyOutputOwnerDates: [], requestedRange: requestedRange,
            settingsSnapshot: rendering, surface: .preview, operationIdentity: nil)
        guard case .planned(let operation) = resolution,
              operation.artifacts.allSatisfy({ $0.kind == .rollup }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return operation.artifacts
    }

    static func artifacts(
        healthData: HealthData,
        settingsSnapshot: ExportSettingsSnapshot,
        planner: any AppleLooseDailyExportPlanning
    ) async throws -> [AppleLooseDailyPreviewArtifact]? {
        var rendering = settingsSnapshot.forDailyArtifactPreview()
        if rendering.sleepCaptureContext?.sleepDayAttribution == .morningEnds && rendering.dailyNoteInjection.enabled {
            if rendering.dailyNotesOnlyModeEnabled { return [] }
            rendering.dailyNoteInjection.enabled = false
            rendering.dailyNoteInjection.dailyNotesOnly = false
        }
        switch try await planner.plan(
            healthData: healthData,
            settingsSnapshot: rendering,
            surface: .preview
        ) {
        case .legacy:
            return nil
        case .planned(let operation):
            let previews = try await textPreviews(for: operation.artifacts.map(\.artifact))
            return zip(operation.artifacts, previews).map { planned, preview in
                AppleLooseDailyPreviewArtifact(format: planned.format,
                    relativePath: planned.artifact.relativePath, preview: preview)
            }
        }
    }

    static func textPreviews(for artifacts: [NativeExportArtifact]) async throws -> [ExportArtifactTextPreview] {
        let worker = Task.detached(priority: .utility) {
            try artifacts.map { try ExportArtifactTextPreview.make(from: $0) }
        }
        return try await withTaskCancellationHandler { try await worker.value } onCancel: { worker.cancel() }
    }

}
