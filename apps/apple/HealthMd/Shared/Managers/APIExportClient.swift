import Foundation
#if DEBUG
import CryptoKit
import Security
#endif

struct APIExportUploadResult {
    let statusCode: Int
    let responseBodyPreview: String?
}

enum APIExportClientError: LocalizedError {
    case accessDenied
    case invalidEndpoint
    case invalidPayload
    case invalidResponse
    case responseTooLarge(statusCode: Int?, maximumBytes: Int)
    case serverRejected(statusCode: Int, body: String?)

    var errorDescription: String? {
        switch self {
        case .accessDenied:
            return "This destination is not covered by your access."
        case .invalidEndpoint:
            return "Configure a valid HTTP or HTTPS API endpoint before exporting."
        case .invalidPayload:
            return "Health.md could not prepare the API export payload."
        case .invalidResponse:
            return "The API endpoint returned an invalid response."
        case .responseTooLarge(let statusCode, let maximumBytes):
            let status = statusCode.map { " (HTTP \($0))" } ?? ""
            return "API endpoint response\(status) exceeded the \(maximumBytes)-byte safety limit."
        case .serverRejected(let statusCode, _):
            // Endpoint response bodies are untrusted and may echo request data
            // or authorization values. Keep durable/UI errors status-only.
            return "API endpoint returned HTTP \(statusCode)."
        }
    }
}

struct APIExportClient {
    typealias AccessAuthorizer = @MainActor (URL) async -> ClinicExportDecision
    typealias ClinicContext = @MainActor (URL) -> (managed: Bool, authorization: String?)
    nonisolated static let defaultMaximumResponseBytes = 64 * 1_024
    #if DEBUG
    static let debugPinnedCertificateSHA256Key =
        "HealthMd.ExportPerformanceLab.apiServerCertificateSHA256"
    #endif

    private let responseLoader: BoundedURLSessionDataLoader
    private let clinicResponseLoader: BoundedURLSessionDataLoader
    private let authorizeAccess: AccessAuthorizer
    private let clinicContext: ClinicContext
    private let maximumResponseBytes: Int

    init(
        maximumResponseBytes: Int = APIExportClient.defaultMaximumResponseBytes,
        authorizeAccess: @escaping AccessAuthorizer = APIExportClient.productionAuthorization,
        clinicContext: @escaping ClinicContext = APIExportClient.productionClinicContext
    ) {
        self.authorizeAccess = authorizeAccess
        self.clinicContext = clinicContext
        self.clinicResponseLoader = BoundedURLSessionDataLoader(configuration: .ephemeral,
            redirectHandler: { _, _ in nil })
        #if DEBUG
        if ExportPerformanceInstrumentation.currentRunContext?.target == .apiEndpoint,
           let endpointValue = UserDefaults.standard.string(
                forKey: APIExportSettings.endpointURLStorageKey
           ),
           let host = URL(string: endpointValue)?.host,
           let digest = UserDefaults.standard.string(
                forKey: Self.debugPinnedCertificateSHA256Key
           ),
           digest.utf8.count == 64 {
            self.responseLoader = BoundedURLSessionDataLoader(
                configuration: URLSession.shared.configuration,
                challengeHandler: Self.pinnedChallengeHandler(
                    expectedHost: host,
                    expectedDigest: digest
                )
            )
        } else {
            self.responseLoader = BoundedURLSessionDataLoader(
                configuration: URLSession.shared.configuration
            )
        }
        #else
        self.responseLoader = BoundedURLSessionDataLoader(
            configuration: URLSession.shared.configuration
        )
        #endif
        self.maximumResponseBytes = max(1, maximumResponseBytes)
    }

    init(
        session: URLSession,
        maximumResponseBytes: Int = APIExportClient.defaultMaximumResponseBytes,
        authorizeAccess: @escaping AccessAuthorizer = APIExportClient.productionAuthorization,
        clinicContext: @escaping ClinicContext = APIExportClient.productionClinicContext
    ) {
        self.authorizeAccess = authorizeAccess
        self.clinicContext = clinicContext
        self.clinicResponseLoader = BoundedURLSessionDataLoader(configuration: session.configuration,
            redirectHandler: { _, _ in nil })
        self.responseLoader = BoundedURLSessionDataLoader(session: session)
        self.maximumResponseBytes = max(1, maximumResponseBytes)
    }

    /// `managed` is true for every clinic-bound endpoint (S1), allowed or not: such a send uses
    /// only the clinic credential and never follows redirects.
    @MainActor
    private static func productionClinicContext(_ endpoint: URL) -> (managed: Bool, authorization: String?) {
        clinicContext(endpoint, clinic: .shared)
    }

    @MainActor
    static func clinicContext(_ endpoint: URL, clinic: ClinicSponsorshipManager) -> (managed: Bool, authorization: String?) {
        let value = endpoint.absoluteString
        return (clinic.isClinicEndpoint(value) || clinic.authorizeCached(endpoint: value).isAllowed,
                clinic.uploadAuthorization(endpoint: value))
    }

    @MainActor
    static func receiverCoverageHeaders(_ destination: APIExportDestinationSnapshot) async throws -> [String: String] {
        let access = await productionAuthorization(destination.endpointURL)
        let clinic = productionClinicContext(destination.endpointURL)
        // Managed credentials rotate independently at upload. Until upload supports a pinned
        // effective credential, receiver selection is restricted to personal API destinations.
        guard access == .allowedPersonal, !clinic.managed else { throw APIExportClientError.accessDenied }
        return destination.authorizationHeaderValue.map { ["Authorization": $0] } ?? [:]
    }

    /// A clinic-bound endpoint is decided by the clinic alone (S1): an active verified grant,
    /// consent and sharing on, whatever the person has purchased. Never personal access.
    @MainActor
    private static func productionAuthorization(_ endpoint: URL) async -> ClinicExportDecision {
        await authorization(endpoint, clinic: .shared) {
            await PurchaseManager.shared.refreshStatus()
            return PurchaseManager.shared.canExport
        }
    }

    @MainActor
    static func authorization(_ endpoint: URL, clinic: ClinicSponsorshipManager,
                              personalAccess: @MainActor () async -> Bool) async -> ClinicExportDecision {
        if clinic.isClinicEndpoint(endpoint.absoluteString) {
            return await clinic.authorizeClinicSend(endpoint: endpoint.absoluteString)
        }
        if await personalAccess() { return .allowedPersonal }
        await clinic.refresh()
        return clinic.authorizeCached(endpoint: endpoint.absoluteString)
    }

    @MainActor
    func upload(
        records: [HealthData],
        failedDateDetails: [FailedDateDetail],
        externalRecords: [ExternalDailyRecord] = [],
        settings: AdvancedExportSettings,
        apiSettings: APIExportSettings,
        dateRangeStart: Date,
        dateRangeEnd: Date
    ) async throws -> APIExportUploadResult {
        guard let destination = apiSettings.destinationSnapshot else {
            throw APIExportClientError.invalidEndpoint
        }
        return try await upload(
            records: records,
            failedDateDetails: failedDateDetails,
            externalRecords: externalRecords,
            settings: settings,
            destination: destination,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd
        )
    }

    @MainActor
    func upload(
        records: [HealthData],
        failedDateDetails: [FailedDateDetail],
        externalRecords: [ExternalDailyRecord] = [],
        settings: AdvancedExportSettings,
        destination: APIExportDestinationSnapshot,
        dateRangeStart: Date,
        dateRangeEnd: Date
    ) async throws -> APIExportUploadResult {
        let body = try Self.makePayload(
            records: records,
            failedDateDetails: failedDateDetails,
            externalRecords: externalRecords,
            settings: settings,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd
        )
        return try await upload(payload: body, destination: destination)
    }

    /// Sends a message of its own type to the approved clinic endpoint, apart from the
    /// daily upload: refresh-request registration, or the lab results the patient chose
    /// to send (health data, without identity). Same binding, credential and redirect
    /// rejection as clinic uploads. Personal destinations never receive one.
    @MainActor
    func sendClinicControlMessage(
        _ body: Data,
        messageType: String,
        endpoint: URL
    ) async throws {
        guard !body.isEmpty else { throw APIExportClientError.invalidPayload }
        let access = await authorizeAccess(endpoint)
        let clinic = clinicContext(endpoint)
        guard access.isAllowed, clinic.managed else { throw APIExportClientError.accessDenied }

        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Health.md iOS API Export", forHTTPHeaderField: "User-Agent")
        request.setValue(messageType, forHTTPHeaderField: "X-HealthMd-Message")
        if let credential = clinic.authorization {
            request.setValue(credential, forHTTPHeaderField: "Authorization")
        }
        request.httpBody = body

        let response: URLResponse
        do {
            (_, response) = try await clinicResponseLoader.data(for: request, maximumBytes: maximumResponseBytes)
        } catch let error as BoundedURLSessionDataLoaderError {
            switch error {
            case .responseTooLarge(let statusCode, let maximumBytes, _):
                throw APIExportClientError.responseTooLarge(statusCode: statusCode, maximumBytes: maximumBytes)
            }
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIExportClientError.invalidResponse
        }
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw APIExportClientError.serverRejected(statusCode: httpResponse.statusCode, body: nil)
        }
    }

    /// Uploads an already encoded API envelope. The runner uses this overload
    /// so the payload measured for byte-aware batching is exactly the payload
    /// placed on the wire.
    @MainActor
    func upload(
        payload: Data,
        destination: APIExportDestinationSnapshot
    ) async throws -> APIExportUploadResult {
        guard !payload.isEmpty else { throw APIExportClientError.invalidPayload }
        let access = await authorizeAccess(destination.endpointURL)
        guard access.isAllowed else { throw APIExportClientError.accessDenied }
        let clinic = clinicContext(destination.endpointURL)
        let managedClinic = clinic.managed
        // S1: a clinic-bound send goes out only as an allowed clinic delivery, never personally.
        guard !managedClinic || access == .allowedClinicDestination else { throw APIExportClientError.accessDenied }
        let loader = access == .allowedClinicDestination || managedClinic ? clinicResponseLoader : responseLoader

        var request = URLRequest(url: destination.endpointURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Health.md iOS API Export", forHTTPHeaderField: "User-Agent")
        if access == .allowedPersonal, !managedClinic, let authorization = destination.authorizationHeaderValue {
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
        }
        if let credential = clinic.authorization {
            request.setValue(credential, forHTTPHeaderField: "Authorization")
        }
        #if DEBUG
        if let context = ExportPerformanceInstrumentation.currentRunContext,
           context.target == .apiEndpoint {
            request.setValue(
                context.runID,
                forHTTPHeaderField: "X-HealthMd-Export-Lab-Run"
            )
        }
        #endif
        request.httpBody = payload

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await loader.data(
                for: request,
                maximumBytes: maximumResponseBytes
            )
        } catch let error as BoundedURLSessionDataLoaderError {
            switch error {
            case .responseTooLarge(let statusCode, let maximumBytes, _):
                throw APIExportClientError.responseTooLarge(
                    statusCode: statusCode,
                    maximumBytes: maximumBytes
                )
            }
        } catch {
            #if DEBUG
            Self.recordTransportFailure(error)
            #endif
            throw error
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIExportClientError.invalidResponse
        }

        let responsePreview = access == .allowedPersonal && !managedClinic ? Self.responsePreview(from: data) : nil
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw APIExportClientError.serverRejected(
                statusCode: httpResponse.statusCode,
                body: responsePreview
            )
        }

        return APIExportUploadResult(
            statusCode: httpResponse.statusCode,
            responseBodyPreview: responsePreview
        )
    }

    @MainActor
    func upload(
        payloadArtifact: ExportArtifactFile,
        destination: APIExportDestinationSnapshot
    ) async throws -> APIExportUploadResult {
        guard payloadArtifact.descriptor.byteCount > 0 else {
            throw APIExportClientError.invalidPayload
        }
        let access = await authorizeAccess(destination.endpointURL)
        guard access.isAllowed else { throw APIExportClientError.accessDenied }
        let clinic = clinicContext(destination.endpointURL)
        let managedClinic = clinic.managed
        // S1: a clinic-bound send goes out only as an allowed clinic delivery, never personally.
        guard !managedClinic || access == .allowedClinicDestination else { throw APIExportClientError.accessDenied }
        let loader = access == .allowedClinicDestination || managedClinic ? clinicResponseLoader : responseLoader

        try payloadArtifact.validateIntegrity()

        var request = URLRequest(url: destination.endpointURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Health.md iOS API Export", forHTTPHeaderField: "User-Agent")
        if access == .allowedPersonal, !managedClinic, let authorization = destination.authorizationHeaderValue {
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
        }
        if let credential = clinic.authorization {
            request.setValue(credential, forHTTPHeaderField: "Authorization")
        }
        #if DEBUG
        if let context = ExportPerformanceInstrumentation.currentRunContext,
           context.target == .apiEndpoint {
            request.setValue(
                context.runID,
                forHTTPHeaderField: "X-HealthMd-Export-Lab-Run"
            )
        }
        #endif

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await loader.upload(
                for: request,
                fromFile: payloadArtifact.url,
                maximumBytes: maximumResponseBytes
            )
        } catch let error as BoundedURLSessionDataLoaderError {
            switch error {
            case .responseTooLarge(let statusCode, let maximumBytes, _):
                throw APIExportClientError.responseTooLarge(
                    statusCode: statusCode,
                    maximumBytes: maximumBytes
                )
            }
        } catch {
            #if DEBUG
            Self.recordTransportFailure(error)
            #endif
            throw error
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIExportClientError.invalidResponse
        }
        let responsePreview = access == .allowedPersonal && !managedClinic ? Self.responsePreview(from: data) : nil
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw APIExportClientError.serverRejected(
                statusCode: httpResponse.statusCode,
                body: responsePreview
            )
        }
        return APIExportUploadResult(
            statusCode: httpResponse.statusCode,
            responseBodyPreview: responsePreview
        )
    }

    #if DEBUG
    private static func pinnedChallengeHandler(
        expectedHost: String,
        expectedDigest: String
    ) -> BoundedURLSessionDataLoader.ChallengeHandler {
        { @Sendable challenge, completion in
            guard challenge.protectionSpace.authenticationMethod
                    == NSURLAuthenticationMethodServerTrust,
                  challenge.protectionSpace.host == expectedHost,
                  let trust = challenge.protectionSpace.serverTrust,
                  let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
                  let certificate = chain.first else {
                completion(.performDefaultHandling, nil)
                return
            }
            let certificateData = SecCertificateCopyData(certificate) as Data
            let actualDigest = SHA256.hash(data: certificateData)
                .map { String(format: "%02x", $0) }
                .joined()
            guard actualDigest == expectedDigest else {
                completion(.cancelAuthenticationChallenge, nil)
                return
            }
            completion(.useCredential, URLCredential(trust: trust))
        }
    }

    private static func recordTransportFailure(_ error: Error) {
        let phase: String
        switch (error as? URLError)?.code {
        case .serverCertificateHasBadDate, .serverCertificateUntrusted,
             .secureConnectionFailed, .clientCertificateRejected,
             .clientCertificateRequired:
            phase = "transport-tls"
        case .cannotConnectToHost:
            phase = "transport-connect"
        case .cannotFindHost, .dnsLookupFailed:
            phase = "transport-dns"
        case .timedOut:
            phase = "transport-timeout"
        case .networkConnectionLost:
            phase = "transport-disconnected"
        case .notConnectedToInternet:
            phase = "transport-offline"
        default:
            phase = "transport-failure"
        }
        ExportPerformanceInstrumentation.beginSpan(
            pipeline: "api-endpoint",
            phase: phase
        ).finish(outcome: .failure)
    }
    #endif

    @MainActor
    static func makePayload(
        records: [HealthData],
        failedDateDetails: [FailedDateDetail],
        externalRecords: [ExternalDailyRecord] = [],
        settings: AdvancedExportSettings,
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date = Date(),
        connectedAppsEnabled: Bool? = nil
    ) throws -> Data {
        let recordData = try records.map {
            try makeRecordJSONData($0, settings: settings)
        }
        let failedDateData = try failedDateDetails.map {
            try makeJSONData(from: $0)
        }
        let externalRecordData = try externalRecords
            .filter(\.shouldExport)
            .map { try makeJSONData(from: $0) }
        return try makePayload(
            recordData: recordData,
            failedDateData: failedDateData,
            externalRecordData: externalRecordData,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            exportedAt: exportedAt,
            connectedAppsEnabled: connectedAppsEnabled ?? ConnectedAppsFeature.isEnabled,
            calendarTimeZone: settings.exportTimeZoneOverride ?? .current,
            dailyRecordIdentity: try dailyRecordIdentity(records)
        )
    }

    /// Encodes one selected daily record once. Batch sizing and upload reuse the
    /// exact compact bytes rather than rebuilding canonical JSON object graphs.
    @MainActor
    static func makeRecordJSONData(
        _ record: HealthData,
        settings: AdvancedExportSettings
    ) throws -> Data {
        try makeSelectedRecordJSONData(
            record.filtered(by: settings.metricSelection),
            settings: settings
        )
    }

    /// Encodes a record whose capture boundary already applied `settings.metricSelection`.
    /// APIEndpointExportRunner uses this after HealthKitDailyCapture filtering so a
    /// lossless archive graph is not traversed repeatedly before serialization.
    @MainActor
    static func makeSelectedRecordJSONData(
        _ record: HealthData,
        settings: AdvancedExportSettings
    ) throws -> Data {
        try record.toJSONDataThrowing(
            customization: settings.formatCustomization,
            outputFormatting: [.sortedKeys]
        )
    }

    @MainActor
    static func makeSelectedRecordJSONArtifact(
        _ record: HealthData,
        settings: AdvancedExportSettings,
        directoryURL: URL
    ) throws -> ExportArtifactFile {
        try ExportArtifactIO.renderTemporary(
            in: directoryURL,
            prefix: "api-daily-record",
            mediaType: "application/json"
        ) { sink in
            try record.writeJSONThrowing(
                to: sink,
                customization: settings.formatCustomization,
                outputFormatting: [.sortedKeys]
            )
        }
    }

    /// The version and profile an envelope declares for its Night begins daily records.
    struct DailyRecordIdentity: Hashable {
        let schemaVersion: Int
        let schemaProfile: String?

        static let current = Self(schemaVersion: HealthMdExportSchema.version, schemaProfile: nil)
        static let appleV8 = Self(schemaVersion: HealthMdExportSchema.appleV8Version, schemaProfile: nil)
        static let appleV12 = Self(
            schemaVersion: AppleDetailExpansionSchema.version,
            schemaProfile: AppleDetailExpansionSchema.profile
        )

        init(schemaVersion: Int, schemaProfile: String?) {
            self.schemaVersion = schemaVersion
            self.schemaProfile = schemaProfile
        }

        init(_ record: HealthData) {
            self = record.exportsAppleV12DetailExpansion
                ? .appleV12 : Self(schemaVersion: record.dailySchemaVersion, schemaProfile: nil)
        }
    }

    /// One envelope declares one daily-record identity. Every record of an operation shares
    /// the sanitized detail policy, so a mixed batch is an invalid payload rather than a guess.
    static func dailyRecordIdentity(
        _ records: [HealthData],
        whenEmpty emptyIdentity: DailyRecordIdentity = .current
    ) throws -> DailyRecordIdentity {
        let identities = Set(records.map(DailyRecordIdentity.init))
        guard identities.count <= 1 else { throw APIExportClientError.invalidPayload }
        return identities.first ?? emptyIdentity
    }

    private enum EnvelopeSegment {
        case data(Data)
        case file(ExportArtifactFile)

        var byteCount: UInt64 {
            switch self {
            case .data(let data): UInt64(data.count)
            case .file(let file): file.descriptor.byteCount
            }
        }

        func write(to sink: ExportByteSink) throws {
            switch self {
            case .data(let data):
                try sink.write(data)
            case .file(let file):
                try file.forEachChunk { try sink.write($0) }
            }
        }
    }

    @MainActor
    static func makePayload(
        recordData: [Data],
        failedDateData: [Data],
        externalRecordData: [Data],
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date,
        connectedAppsEnabled: Bool,
        calendarTimeZone: TimeZone = .current,
        dailyRecordIdentity: DailyRecordIdentity = .current
    ) throws -> Data {
        let segments = try envelopeSegments(
            recordValues: recordData.map { [.data($0)] },
            failedDateData: failedDateData,
            externalRecordData: externalRecordData,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            exportedAt: exportedAt,
            connectedAppsEnabled: connectedAppsEnabled,
            calendarTimeZone: calendarTimeZone,
            dailyRecordIdentity: dailyRecordIdentity
        )
        let byteCount = try exactByteCount(segments)
        let sink = MemoryExportByteSink(
            mediaType: "application/json",
            reservingCapacity: byteCount
        )
        for segment in segments { try segment.write(to: sink) }
        _ = try sink.finish()
        return sink.data
    }

    @MainActor
    static func makePayloadArtifact(
        recordArtifacts: [ExportArtifactFile],
        failedDateData: [Data],
        externalRecordData: [Data],
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date,
        connectedAppsEnabled: Bool,
        calendarTimeZone: TimeZone = .current,
        directoryURL: URL,
        captureContext: AppleSleepCaptureContext? = nil,
        dailyRecordIdentity: DailyRecordIdentity = .current
    ) throws -> ExportArtifactFile {
        let segments = try envelopeSegments(
            recordValues: recordArtifacts.map { [.file($0)] },
            failedDateData: failedDateData,
            externalRecordData: externalRecordData,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            exportedAt: exportedAt,
            connectedAppsEnabled: connectedAppsEnabled,
            calendarTimeZone: calendarTimeZone,
            captureContext: captureContext,
            dailyRecordIdentity: dailyRecordIdentity
        )
        return try ExportArtifactIO.renderTemporary(
            in: directoryURL,
            prefix: "api-envelope",
            mediaType: "application/json"
        ) { sink in
            for segment in segments { try segment.write(to: sink) }
        }
    }

    @MainActor
    static func payloadByteCount(
        recordData: [Data],
        failedDateData: [Data],
        externalRecordData: [Data],
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date,
        connectedAppsEnabled: Bool,
        calendarTimeZone: TimeZone = .current
    ) throws -> Int {
        try exactByteCount(envelopeSegments(
            recordValues: recordData.map { [.data($0)] },
            failedDateData: failedDateData,
            externalRecordData: externalRecordData,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            exportedAt: exportedAt,
            connectedAppsEnabled: connectedAppsEnabled,
            calendarTimeZone: calendarTimeZone
        ))
    }

    @MainActor
    static func payloadByteCount(
        recordArtifacts: [ExportArtifactFile],
        failedDateData: [Data],
        externalRecordData: [Data],
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date,
        connectedAppsEnabled: Bool,
        calendarTimeZone: TimeZone = .current,
        captureContext: AppleSleepCaptureContext? = nil,
        dailyRecordIdentity: DailyRecordIdentity = .current
    ) throws -> Int {
        try exactByteCount(envelopeSegments(
            recordValues: recordArtifacts.map { [.file($0)] },
            failedDateData: failedDateData,
            externalRecordData: externalRecordData,
            dateRangeStart: dateRangeStart,
            dateRangeEnd: dateRangeEnd,
            exportedAt: exportedAt,
            connectedAppsEnabled: connectedAppsEnabled,
            calendarTimeZone: calendarTimeZone,
            captureContext: captureContext,
            dailyRecordIdentity: dailyRecordIdentity
        ))
    }

    @MainActor
    private static func envelopeSegments(
        recordValues: [[EnvelopeSegment]],
        failedDateData: [Data],
        externalRecordData: [Data],
        dateRangeStart: Date,
        dateRangeEnd: Date,
        exportedAt: Date,
        connectedAppsEnabled: Bool,
        calendarTimeZone: TimeZone,
        captureContext: AppleSleepCaptureContext? = nil,
        dailyRecordIdentity: DailyRecordIdentity = .current
    ) throws -> [EnvelopeSegment] {
        func scalar(_ value: String) throws -> [EnvelopeSegment] {
            [.data(try makeJSONData(from: value))]
        }

        func integer(_ value: Int) -> [EnvelopeSegment] {
            [.data(Data(String(value).utf8))]
        }

        func array(_ values: [[EnvelopeSegment]]) -> [EnvelopeSegment] {
            var segments: [EnvelopeSegment] = [.data(Data("[".utf8))]
            for (index, value) in values.enumerated() {
                if index > 0 { segments.append(.data(Data(",".utf8))) }
                segments.append(contentsOf: value)
            }
            segments.append(.data(Data("]".utf8)))
            return segments
        }

        func object(_ members: [(String, [EnvelopeSegment])]) throws -> [EnvelopeSegment] {
            let sorted = members.sorted { $0.0 < $1.0 }
            var segments: [EnvelopeSegment] = [.data(Data("{".utf8))]
            for (index, member) in sorted.enumerated() {
                if index > 0 { segments.append(.data(Data(",".utf8))) }
                segments.append(.data(try makeJSONData(from: member.0)))
                segments.append(.data(Data(":".utf8)))
                segments.append(contentsOf: member.1)
            }
            segments.append(.data(Data("}".utf8)))
            return segments
        }

        if let captureContext {
            guard captureContext.sleepDayAttribution == .morningEnds,
                  captureContext.exportProfileID == "apple-v11",
                  captureContext.calendarTimeZoneIdentifier == calendarTimeZone.identifier else {
                throw APIExportClientError.invalidPayload
            }
        }
        // apple-v12 is a Night begins successor; it never shares an envelope with apple-v11.
        if dailyRecordIdentity == .appleV12, captureContext != nil {
            throw APIExportClientError.invalidPayload
        }
        let dailyRecordSchemaVersion = captureContext != nil ? 11 : dailyRecordIdentity.schemaVersion
        let dateRange = try object([
            ("start", try scalar(dayString(from: dateRangeStart, timeZone: calendarTimeZone))),
            ("end", try scalar(dayString(from: dateRangeEnd, timeZone: calendarTimeZone)))
        ])
        var members: [(String, [EnvelopeSegment])] = [
            ("schema", try scalar("healthmd.api_export")),
            ("schema_version", integer(connectedAppsEnabled ? 2 : 1)),
            ("daily_record_schema", try scalar(HealthMdExportSchema.identifier)),
            ("daily_record_schema_version", integer(dailyRecordSchemaVersion)),
            ("exported_at", try scalar(timestampString(from: exportedAt))),
            ("source", try scalar("ios")),
            ("date_range", dateRange),
            ("record_count", integer(recordValues.count)),
            ("records", array(recordValues)),
            ("failed_date_details", array(failedDateData.map { [.data($0)] }))
        ]
        if let profile = dailyRecordIdentity.schemaProfile {
            members.append(("daily_record_schema_profile", try scalar(profile)))
        }
        if let captureContext {
            members.append(("daily_record_schema_profile", try scalar("apple-v11")))
            members.append(("daily_record_time_context", try object([
                ("calendar_timezone", try scalar(captureContext.calendarTimeZoneIdentifier)),
                ("timestamp_timezone", try scalar("UTC")),
                ("sleep_day_attribution", try scalar("morning_ends")),
                ("sleep_owner_day_rule", try scalar("session_end_date")),
                ("sleep_interval_clipping", try scalar("none"))
            ])))
        }
        if connectedAppsEnabled {
            members.append(contentsOf: [
                ("external_record_schema", try scalar(ExternalDailyRecord.schema)),
                ("external_record_schema_version", integer(ExternalDailyRecord.schemaVersion)),
                ("external_record_count", integer(externalRecordData.count)),
                ("external_records", array(externalRecordData.map { [.data($0)] }))
            ])
        }
        return try object(members)
    }

    private static func exactByteCount(_ segments: [EnvelopeSegment]) throws -> Int {
        var total: UInt64 = 0
        for segment in segments {
            let addition = total.addingReportingOverflow(segment.byteCount)
            guard !addition.overflow else { throw APIExportClientError.invalidPayload }
            total = addition.partialValue
        }
        guard let result = Int(exactly: total) else {
            throw APIExportClientError.invalidPayload
        }
        return result
    }

    static func dayString(from date: Date, timeZone: TimeZone = .current) -> String {
        let cacheKey = "healthmd.api-day.\(timeZone.identifier)"
        let formatter: DateFormatter
        if let cached = Thread.current.threadDictionary[cacheKey] as? DateFormatter {
            formatter = cached
        } else {
            let created = DateFormatter()
            created.calendar = Calendar(identifier: .gregorian)
            created.locale = Locale(identifier: "en_US_POSIX")
            created.timeZone = timeZone
            created.dateFormat = "yyyy-MM-dd"
            Thread.current.threadDictionary[cacheKey] = created
            formatter = created
        }
        return formatter.string(from: date)
    }

    static func timestampString(from date: Date) -> String {
        let cacheKey = "healthmd.api-iso8601-fractional"
        let formatter: ISO8601DateFormatter
        if let cached = Thread.current.threadDictionary[cacheKey]
            as? ISO8601DateFormatter {
            formatter = cached
        } else {
            let created = ISO8601DateFormatter()
            created.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            Thread.current.threadDictionary[cacheKey] = created
            formatter = created
        }
        return formatter.string(from: date)
    }

    private static func responsePreview(from data: Data) -> String? {
        guard !data.isEmpty,
              let text = String(data: data, encoding: .utf8) else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.count <= 500 { return trimmed }
        return String(trimmed.prefix(500)) + "…"
    }

    static func makeJSONData<T: Encodable>(from value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }
}
