import Combine
import CryptoKit
import Darwin
import Foundation
import HealthMdCoreRust
import SwiftUI
import os.log
#if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
import HealthMdJavaScriptHost
#endif
#if DEBUG && ((os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)) || (os(iOS) && targetEnvironment(simulator) && (HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT || HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND)))
import os
#endif

nonisolated struct RenderedHealthDataArchiveEntryFile: Sendable {
    let date: Date
    let archivePath: String
    let order: Int
    let url: URL
    let acceptedArtifact: ExportArtifactFile?

    init(date: Date, archivePath: String, order: Int, url: URL, acceptedArtifact: ExportArtifactFile? = nil) {
        self.date = date; self.archivePath = archivePath; self.order = order; self.url = url
        self.acceptedArtifact = acceptedArtifact
    }
}

nonisolated private enum HealthDataArchiveSource: Sendable {
    case inMemory(HealthData)
    case file(RenderedHealthDataArchiveEntryFile)

    var date: Date {
        switch self {
        case .inMemory(let record): return record.date
        case .file(let file): return file.date
        }
    }

    var order: Int {
        switch self {
        case .inMemory: return 0
        case .file(let file): return file.order
        }
    }
}

nonisolated private enum AggregateFileWriteBehavior: Sendable {
    case overwrite
    case append
    case mergeMarkdown
}

nonisolated private enum AggregateFileWriteSource: Sendable {
    case text(String)
    case artifact(ExportArtifactFile)
}

nonisolated private struct AggregateFileWriteRequest: Sendable {
    let fileURL: URL
    let filename: String
    let source: AggregateFileWriteSource
    let behavior: AggregateFileWriteBehavior
    let secureDestination: SecureDestination?

    struct SecureDestination: Sendable {
        let rootURL: URL
        let relativePath: String
        let binding: AppleVaultDestinationBinding
        let beforeCommit: (@Sendable () throws -> Void)?
        let afterValidationBeforeRename: (@Sendable () throws -> Void)?
    }

    init(
        fileURL: URL,
        filename: String,
        newContent: String,
        behavior: AggregateFileWriteBehavior,
        secureDestination: SecureDestination? = nil
    ) {
        self.fileURL = fileURL
        self.filename = filename
        self.source = .text(newContent)
        self.behavior = behavior
        self.secureDestination = secureDestination
    }

    init(
        fileURL: URL,
        filename: String,
        artifact: ExportArtifactFile,
        behavior: AggregateFileWriteBehavior,
        secureDestination: SecureDestination? = nil
    ) {
        self.fileURL = fileURL
        self.filename = filename
        self.source = .artifact(artifact)
        self.behavior = behavior
        self.secureDestination = secureDestination
    }

    func replacingFileURL(_ fileURL: URL) -> AggregateFileWriteRequest {
        switch source {
        case .text(let content):
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: filename,
                newContent: content,
                behavior: behavior,
                secureDestination: secureDestination
            )
        case .artifact(let artifact):
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: filename,
                artifact: artifact,
                behavior: behavior,
                secureDestination: secureDestination
            )
        }
    }

    func replacingSecureRootURL(_ rootURL: URL) -> AggregateFileWriteRequest {
        guard let secureDestination else { return self }
        let routedDestination = SecureDestination(
            rootURL: rootURL,
            relativePath: secureDestination.relativePath,
            binding: secureDestination.binding,
            beforeCommit: secureDestination.beforeCommit,
            afterValidationBeforeRename: secureDestination.afterValidationBeforeRename
        )
        switch source {
        case .text(let content):
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: filename,
                newContent: content,
                behavior: behavior,
                secureDestination: routedDestination
            )
        case .artifact(let artifact):
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: filename,
                artifact: artifact,
                behavior: behavior,
                secureDestination: routedDestination
            )
        }
    }
}

nonisolated private struct AggregateFileWriteOutcome: Sendable {
    let fileURL: URL
    let filename: String
    let action: String
}

#if DEBUG && ((os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)) || (os(iOS) && targetEnvironment(simulator) && (HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT || HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND)))
nonisolated enum AppleSyntheticWriteComparison: Equatable, Sendable {
    case matched
    case different
    case unavailable
}
#endif

nonisolated private struct WrittenAggregateFile: Sendable {
    let fileURL: URL
    let filename: String
    let relativePath: String
    let format: ExportFormat
}

nonisolated private final class AggregateWriteCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }

    func check() throws {
        lock.lock()
        let isCancelled = cancelled
        lock.unlock()
        if isCancelled { throw CancellationError() }
    }
}

/// Serializes each aggregate read/modify/write transaction away from MainActor.
/// Awaiting callers still return only after the atomic write and directory sync.
nonisolated private final class AggregateFileWriter: Sendable {
    private static let queue = DispatchQueue(
        label: "com.healthexporter.aggregate-file-writer",
        qos: .utility
    )
    private let fileSystem: FileSystemAccessing
    private let fileCoordinator: FileCoordinating
    #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
    private let writeComparison: (@Sendable (AppleSyntheticWriteComparison) -> Void)?

    init(fileSystem: FileSystemAccessing, fileCoordinator: FileCoordinating,
         writeComparison: (@Sendable (AppleSyntheticWriteComparison) -> Void)? = nil) {
        self.fileSystem = fileSystem
        self.fileCoordinator = fileCoordinator
        self.writeComparison = writeComparison
    }
    #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    private typealias FileAppendHost = AppleSyntheticFileBackedAppendHost
    private let observeFileAppend: (@Sendable (FileAppendHost.Observation) -> Void)?

    init(fileSystem: FileSystemAccessing, fileCoordinator: FileCoordinating,
         observeFileAppend: (@Sendable (AppleSyntheticFileBackedAppendHost.Observation) -> Void)? = nil) {
        self.fileSystem = fileSystem
        self.fileCoordinator = fileCoordinator
        self.observeFileAppend = observeFileAppend
    }
    #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    private let observeTextWrite: (@Sendable (AppleSyntheticDestinationTextHost.Observation) -> Void)?

    init(fileSystem: FileSystemAccessing, fileCoordinator: FileCoordinating,
         observeTextWrite: (@Sendable (AppleSyntheticDestinationTextHost.Observation) -> Void)? = nil) {
        self.fileSystem = fileSystem
        self.fileCoordinator = fileCoordinator
        self.observeTextWrite = observeTextWrite
    }
    #else
    init(fileSystem: FileSystemAccessing, fileCoordinator: FileCoordinating) {
        self.fileSystem = fileSystem
        self.fileCoordinator = fileCoordinator
    }
    #endif

    func writeSynchronously(
        _ request: AggregateFileWriteRequest
    ) throws -> AggregateFileWriteOutcome {
        try Self.queue.sync {
            try performWrite(request)
        }
    }

    func write(
        _ request: AggregateFileWriteRequest
    ) async throws -> AggregateFileWriteOutcome {
        let cancellation = AggregateWriteCancellation()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                Self.queue.async { [self] in
                    do {
                        try cancellation.check()
                        continuation.resume(returning: try performWrite(
                            request,
                            cancellationCheck: cancellation.check
                        ))
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
            }
        } onCancel: {
            cancellation.cancel()
        }
    }

    func inspectExactArtifact(
        rootURL: URL,
        relativePath: String,
        expectedData: Data,
        binding: AppleVaultDestinationBinding,
        fallbackFileURL: URL,
        behavior: AggregateFileWriteBehavior = .overwrite
    ) async throws -> AppleExactDestinationState {
        try await withCheckedThrowingContinuation { continuation in
            Self.queue.async { [self] in
                do {
                    if behavior != .overwrite {
                        let existing: Data?
                        if fileSystem is SystemFileSystem {
                            existing = try SecureExactArtifactIO.read(rootURL: rootURL, relativePath: relativePath, binding: binding)
                        } else {
                            existing = fileSystem.fileExists(atPath: fallbackFileURL.path)
                                ? Data(try fileSystem.contentsOfFile(at: fallbackFileURL).utf8) : nil
                        }
                        guard let existing else { continuation.resume(returning: .missing); return }
                        guard let incoming = String(data: expectedData, encoding: .utf8) else { throw AppleExactDestinationError.invalidUTF8 }
                        let desired = try secureMergedContent(existingData: existing, newContent: incoming, behavior: behavior)
                        continuation.resume(returning: Data(desired.content.utf8) == existing ? .exact : .different)
                    } else if fileSystem is SystemFileSystem {
                        continuation.resume(returning: try SecureExactArtifactIO.inspect(
                            rootURL: rootURL,
                            relativePath: relativePath,
                            expectedData: expectedData,
                            binding: binding
                        ))
                    } else if fileSystem.fileExists(atPath: fallbackFileURL.path) {
                        let content = try fileSystem.contentsOfFile(at: fallbackFileURL)
                        continuation.resume(
                            returning: Data(content.utf8) == expectedData ? .exact : .different
                        )
                    } else {
                        continuation.resume(returning: .missing)
                    }
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func overwriteExactArtifact(
        rootURL: URL,
        relativePath: String,
        data: Data,
        binding: AppleVaultDestinationBinding,
        fallbackRequest: AggregateFileWriteRequest,
        beforeCommit: (@Sendable () throws -> Void)? = nil
    ) async throws {
        try await withCheckedThrowingContinuation { continuation in
            Self.queue.async { [self] in
                do {
                    if fallbackRequest.behavior != .overwrite {
                        guard let incoming = String(data: data, encoding: .utf8) else { throw AppleExactDestinationError.invalidUTF8 }
                        let request = AggregateFileWriteRequest(fileURL: fallbackRequest.fileURL,
                            filename: fallbackRequest.filename, newContent: incoming, behavior: fallbackRequest.behavior,
                            secureDestination: .init(rootURL: rootURL, relativePath: relativePath, binding: binding,
                                beforeCommit: beforeCommit, afterValidationBeforeRename: nil))
                        _ = try performWrite(request)
                    } else if fileSystem is SystemFileSystem {
                        try SecureExactArtifactIO.overwrite(
                            rootURL: rootURL,
                            relativePath: relativePath,
                            data: data,
                            binding: binding,
                            beforeCommit: beforeCommit
                        )
                    } else {
                        _ = try performWrite(fallbackRequest)
                    }
                    continuation.resume()
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private func performWrite(
        _ request: AggregateFileWriteRequest,
        cancellationCheck: () throws -> Void = { try Task.checkCancellation() }
    ) throws -> AggregateFileWriteOutcome {
        do {
            return try fileCoordinator.coordinateWriting(
                at: request.fileURL,
                intent: .replace,
                cancellationCheck: cancellationCheck
            ) { coordinatedURL in
                let coordinatedRequest = request.replacingFileURL(coordinatedURL)
                if let destination = coordinatedRequest.secureDestination,
                   fileSystem is SystemFileSystem {
                    let coordinatedRootURL = try SecureExactArtifactIO.coordinatedRootURL(
                        for: coordinatedURL,
                        rootURL: destination.rootURL,
                        relativePath: destination.relativePath,
                        binding: destination.binding
                    )
                    return try performSecureWrite(
                        coordinatedRequest.replacingSecureRootURL(coordinatedRootURL),
                        cancellationCheck: cancellationCheck
                    )
                }
                return try performCoordinatedWrite(
                    coordinatedRequest,
                    cancellationCheck: cancellationCheck
                )
            }
        } catch FileCoordinationError.destinationChanged {
            throw ExportError.destinationChanged
        } catch AppleExactDestinationError.destinationRebound {
            throw ExportError.destinationChanged
        }
    }

    private func performSecureWrite(
        _ request: AggregateFileWriteRequest,
        cancellationCheck: () throws -> Void
    ) throws -> AggregateFileWriteOutcome {
        guard let destination = request.secureDestination else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        try cancellationCheck()
        let action: String
        switch request.source {
        case .artifact(let artifact) where request.behavior != .mergeMarkdown:
            let existingData = request.behavior == .append
                ? try SecureExactArtifactIO.read(
                    rootURL: destination.rootURL,
                    relativePath: destination.relativePath,
                    binding: destination.binding
                )
                : nil
            if request.behavior == .append, let existingData {
                let artifactData = try Data(contentsOf: artifact.url)
                let alreadyContains = AppleFileBackedAppendPolicy.alreadyContains(existing: existingData, incoming: artifactData)
                #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
                compareSecureAppend(existing: existingData, incoming: artifactData,
                                    sourceBytes: artifact.descriptor.byteCount, alreadyContains: alreadyContains,
                                    cancellationCheck: cancellationCheck)
                #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
                recordFileAppend(destination: .data(existingData), source: .data(artifactData),
                                 sourceBytes: artifact.descriptor.byteCount, alreadyContains: alreadyContains)
                #endif
                if alreadyContains {
                    return AggregateFileWriteOutcome(
                        fileURL: request.fileURL,
                        filename: request.filename,
                        action: "Already present in"
                    )
                }
                try SecureExactArtifactIO.overwrite(
                    rootURL: destination.rootURL,
                    relativePath: destination.relativePath,
                    binding: destination.binding,
                    beforeCommit: destination.beforeCommit,
                    afterValidationBeforeRename: destination.afterValidationBeforeRename
                ) { descriptor in
                    try Self.writeAll(existingData, descriptor: descriptor)
                    try Self.writeAll(AppleFileBackedAppendPolicy.separator, descriptor: descriptor)
                    let input = try FileHandle(forReadingFrom: artifact.url)
                    defer { try? input.close() }
                    while let bytes = try input.read(upToCount: 64 * 1024), !bytes.isEmpty {
                        try cancellationCheck()
                        try Self.writeAll(bytes, descriptor: descriptor)
                    }
                }
                action = "Appended to"
            } else {
                #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
                if request.behavior == .append {
                    compareSecureAppend(existing: nil, incoming: nil,
                                        sourceBytes: artifact.descriptor.byteCount, alreadyContains: false,
                                        cancellationCheck: cancellationCheck)
                }
                #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
                if request.behavior == .append {
                    recordFileAppend(destination: nil, source: .file(try FileAppendHost.OpenedFile(artifact.url)),
                                     sourceBytes: artifact.descriptor.byteCount, alreadyContains: false)
                }
                #endif
                try SecureExactArtifactIO.overwrite(
                    rootURL: destination.rootURL,
                    relativePath: destination.relativePath,
                    sourceFileURL: artifact.url,
                    binding: destination.binding,
                    expectedByteCount: artifact.descriptor.byteCount,
                    expectedSHA256: artifact.descriptor.sha256,
                    beforeCommit: destination.beforeCommit,
                    afterValidationBeforeRename: destination.afterValidationBeforeRename,
                    cancellationCheck: cancellationCheck
                )
                action = "Exported to"
            }
        case .artifact(let artifact):
            guard let newContent = String(data: try Data(contentsOf: artifact.url), encoding: .utf8) else {
                throw CocoaError(.fileReadInapplicableStringEncoding)
            }
            let existingData = try SecureExactArtifactIO.read(
                rootURL: destination.rootURL,
                relativePath: destination.relativePath,
                binding: destination.binding
            )
            let result = try secureMergedContent(
                existingData: existingData,
                newContent: newContent,
                behavior: request.behavior
            )
            try SecureExactArtifactIO.overwrite(
                rootURL: destination.rootURL,
                relativePath: destination.relativePath,
                data: Data(result.content.utf8),
                binding: destination.binding,
                beforeCommit: destination.beforeCommit,
                afterValidationBeforeRename: destination.afterValidationBeforeRename
            )
            action = result.action
        case .text(let newContent):
            let existingData = request.behavior == .overwrite
                ? nil
                : try SecureExactArtifactIO.read(
                    rootURL: destination.rootURL,
                    relativePath: destination.relativePath,
                    binding: destination.binding
                )
            let result = try secureMergedContent(
                existingData: existingData,
                newContent: newContent,
                behavior: request.behavior
            )
            try SecureExactArtifactIO.overwrite(
                rootURL: destination.rootURL,
                relativePath: destination.relativePath,
                data: Data(result.content.utf8),
                binding: destination.binding,
                beforeCommit: destination.beforeCommit,
                afterValidationBeforeRename: destination.afterValidationBeforeRename
            )
            action = result.action
        }
        return AggregateFileWriteOutcome(
            fileURL: request.fileURL,
            filename: request.filename,
            action: action
        )
    }

    private func secureMergedContent(
        existingData: Data?,
        newContent: String,
        behavior: AggregateFileWriteBehavior
    ) throws -> (content: String, action: String) {
        guard let existingData else {
            if behavior == .append {
                let plan = planInlineAppend(existing: nil, incoming: newContent)
                return (plan.content, plan.action.nativeDescription)
            }
            #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
            if behavior == .mergeMarkdown {
                compareMarkdownUpdate(existing: nil, incoming: newContent, native: .merged(newContent))
            }
            #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
            if behavior == .mergeMarkdown {
                recordMarkdownUpdate(existing: nil, incoming: newContent, native: .merged(newContent))
            }
            #endif
            return (newContent, "Exported to")
        }
        guard let existing = String(data: existingData, encoding: .utf8) else {
            throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        switch behavior {
        case .overwrite:
            return (newContent, "Exported to")
        case .mergeMarkdown:
            switch planMarkdownUpdate(existing: existing, incoming: newContent) {
            case .merged(let content): return (content, "Updated")
            case .rejected: return (existing, "Updated")
            }
        case .append:
            let plan = planInlineAppend(existing: existing, incoming: newContent)
            return (plan.content, plan.action.nativeDescription)
        }
    }

    private func planMarkdownUpdate(existing: String, incoming: String) -> MarkdownMerger.MergeOutcome {
        let native = MarkdownMerger.mergeOutcome(existing: existing, new: incoming)
        #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
        compareMarkdownUpdate(existing: existing, incoming: incoming, native: native)
        #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
        recordMarkdownUpdate(existing: existing, incoming: incoming, native: native)
        #endif
        return native
    }

    #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
    private func compareMarkdownUpdate(existing: String?, incoming: String, native: MarkdownMerger.MergeOutcome) {
        guard let writeComparison else { return }
        guard let candidate = try? HealthMdAppleMarkdownUpdateHost.plan(
            existing: existing, incoming: incoming, preservePreamble: false
        ) else {
            writeComparison(.unavailable)
            return
        }
        switch (native, candidate) {
        case (.merged(let expected), .merged(let actual)):
            writeComparison(expected.utf8.elementsEqual(actual.utf8) ? .matched : .different)
        case (.rejected, .rejected):
            writeComparison(.matched)
        default:
            writeComparison(.different)
        }
    }
    #endif

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    private func recordMarkdownUpdate(existing: String?, incoming: String, native: MarkdownMerger.MergeOutcome) {
        guard let observeTextWrite else { return }
        let decision: AppleSyntheticDestinationTextHost.Decision = switch native {
        case .merged(let content): .merged(content)
        case .rejected: .rejected
        }
        observeTextWrite(.init(mode: .markdownUpdate(preservePreamble: false), existing: existing,
                               incoming: incoming, native: decision))
    }
    #endif

    private func planInlineAppend(existing: String?, incoming: String) -> (action: AppleInlineAppendPolicy.Action, content: String) {
        let native = AppleInlineAppendPolicy.plan(existing: existing, incoming: incoming)
        #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
        if let writeComparison {
            if let candidate = try? HealthMdAppleInlineAppendHost.plan(existing: existing, incoming: incoming) {
                let exact = candidate.action.rawValue == native.action.rawValue
                    && candidate.content.utf8.elementsEqual(native.content.utf8)
                writeComparison(exact ? .matched : .different)
            } else {
                writeComparison(.unavailable)
            }
        }
        #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
        if let observeTextWrite {
            let decision: AppleSyntheticDestinationTextHost.Decision = switch native.action {
            case .create: .create(native.content)
            case .keep: .keep(native.content)
            case .append: .append(native.content)
            }
            observeTextWrite(.init(mode: .inlineAppend, existing: existing, incoming: incoming, native: decision))
        }
        #endif
        return native
    }

    private static func writeAll(_ data: Data, descriptor: Int32) throws {
        var offset = 0
        try data.withUnsafeBytes { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            while offset < data.count {
                let count = Darwin.write(descriptor, baseAddress.advanced(by: offset), data.count - offset)
                if count < 0 {
                    if errno == EINTR { continue }
                    throw AppleExactDestinationError.destinationUnavailable
                }
                guard count > 0 else { throw AppleExactDestinationError.destinationUnavailable }
                offset += count
            }
        }
    }

    private func performCoordinatedWrite(
        _ request: AggregateFileWriteRequest,
        cancellationCheck: () throws -> Void
    ) throws -> AggregateFileWriteOutcome {
        try cancellationCheck()
        let parentURL = request.fileURL.deletingLastPathComponent()
        if !fileSystem.fileExists(atPath: parentURL.path) {
            try fileSystem.createDirectory(at: parentURL, withIntermediateDirectories: true)
        }

        if case .artifact(let artifact) = request.source,
           fileSystem is SystemFileSystem,
           request.behavior != .mergeMarkdown {
            return try performSystemArtifactWrite(
                request,
                artifact: artifact,
                cancellationCheck: cancellationCheck
            )
        }

        let newContent: String
        switch request.source {
        case .text(let value):
            newContent = value
        case .artifact(let artifact):
            guard let value = String(data: try Data(contentsOf: artifact.url), encoding: .utf8) else {
                throw CocoaError(.fileReadInapplicableStringEncoding)
            }
            newContent = value
        }

        let finalContent: String
        let action: String
        if fileSystem.fileExists(atPath: request.fileURL.path) {
            switch request.behavior {
            case .append:
                let existing = try fileSystem.contentsOfFile(at: request.fileURL)
                let plan = planInlineAppend(existing: existing, incoming: newContent)
                finalContent = plan.content
                action = plan.action.nativeDescription
            case .mergeMarkdown:
                let existing = try fileSystem.contentsOfFile(at: request.fileURL)
                switch planMarkdownUpdate(existing: existing, incoming: newContent) {
                case .merged(let content):
                    finalContent = content
                    action = "Updated"
                case .rejected:
                    throw ExportError.markdownMergeRejected
                }
            case .overwrite:
                finalContent = newContent
                action = "Exported to"
            }
        } else if request.behavior == .append {
            let plan = planInlineAppend(existing: nil, incoming: newContent)
            finalContent = plan.content
            action = plan.action.nativeDescription
        } else {
            #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
            if request.behavior == .mergeMarkdown {
                compareMarkdownUpdate(existing: nil, incoming: newContent, native: .merged(newContent))
            }
            #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
            if request.behavior == .mergeMarkdown {
                recordMarkdownUpdate(existing: nil, incoming: newContent, native: .merged(newContent))
            }
            #endif
            finalContent = newContent
            action = "Exported to"
        }

        try cancellationCheck()
        try fileSystem.writeString(finalContent, to: request.fileURL, atomically: true)
        return AggregateFileWriteOutcome(
            fileURL: request.fileURL,
            filename: request.filename,
            action: action
        )
    }

    private func performSystemArtifactWrite(
        _ request: AggregateFileWriteRequest,
        artifact: ExportArtifactFile,
        cancellationCheck: () throws -> Void
    ) throws -> AggregateFileWriteOutcome {
        try cancellationCheck()
        let exists = FileManager.default.fileExists(atPath: request.fileURL.path)
        let alreadyContains = try exists && request.behavior == .append && destinationAlreadyContains(
            request.fileURL, artifact: artifact, cancellationCheck: cancellationCheck
        )
        #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
        if request.behavior == .append {
            compareOrdinaryAppend(destination: exists ? request.fileURL : nil, artifact: artifact,
                                  alreadyContains: alreadyContains, cancellationCheck: cancellationCheck)
        }
        #elseif DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
        if request.behavior == .append {
            recordFileAppend(destination: exists ? .file(try FileAppendHost.OpenedFile(request.fileURL)) : nil,
                             source: .file(try FileAppendHost.OpenedFile(artifact.url)),
                             sourceBytes: artifact.descriptor.byteCount, alreadyContains: alreadyContains)
        }
        #endif
        if alreadyContains {
            return AggregateFileWriteOutcome(
                fileURL: request.fileURL,
                filename: request.filename,
                action: "Already present in"
            )
        }

        try AtomicFileWriter.writeFile(
            to: request.fileURL,
            beforeCommit: cancellationCheck
        ) { temporaryURL in
            let output = try FileHandle(forWritingTo: temporaryURL)
            do {
                if exists, request.behavior == .append {
                    try copyFile(
                        request.fileURL,
                        to: output,
                        cancellationCheck: cancellationCheck
                    )
                    try output.write(contentsOf: AppleFileBackedAppendPolicy.separator)
                }
                try copyFile(
                    artifact.url,
                    to: output,
                    expectedByteCount: artifact.descriptor.byteCount,
                    cancellationCheck: cancellationCheck
                )
                try output.synchronize()
                try output.close()
                try cancellationCheck()
            } catch {
                try? output.close()
                throw error
            }
        }

        return AggregateFileWriteOutcome(
            fileURL: request.fileURL,
            filename: request.filename,
            action: exists && request.behavior == .append ? "Appended to" : "Exported to"
        )
    }

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    private func recordFileAppend(
        destination: @autoclosure () throws -> FileAppendHost.Snapshot?,
        source: @autoclosure () throws -> FileAppendHost.Snapshot,
        sourceBytes: UInt64, alreadyContains: Bool
    ) {
        guard let observeFileAppend, let capturedSource = try? source(),
              capturedSource.bytes == sourceBytes else { return }
        let capturedDestination: FileAppendHost.Snapshot?
        do {
            capturedDestination = try destination()
        } catch {
            return
        }

        let native: FileAppendHost.Decision
        if let bytes = capturedDestination?.bytes {
            if alreadyContains {
                native = .keep(bytes: bytes)
            } else {
                let (withSeparator, prefixOverflow) = bytes.addingReportingOverflow(UInt64(AppleFileBackedAppendPolicy.separator.count))
                let (total, outputOverflow) = withSeparator.addingReportingOverflow(sourceBytes)
                guard !prefixOverflow, !outputOverflow else { return }
                native = .append(bytes: total)
            }
        } else {
            native = .create(bytes: sourceBytes)
        }
        observeFileAppend(.init(destination: capturedDestination, source: capturedSource, native: native))
    }
    #endif

    #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
    private func compareSecureAppend(
        existing: Data?, incoming: Data?, sourceBytes: UInt64, alreadyContains: Bool,
        cancellationCheck: () throws -> Void
    ) {
        guard writeComparison != nil else { return }
        func reader(_ bytes: Data?) -> HealthMdAppleFileBackedAppendHost.ReadAt {
            { offset, length in
                guard let bytes, offset <= UInt64(bytes.count), UInt64(length) <= UInt64(bytes.count) - offset else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                return bytes.subdata(in: Int(offset)..<(Int(offset) + length))
            }
        }
        compareAppend(destinationBytes: existing.map { UInt64($0.count) }, sourceBytes: sourceBytes,
                      alreadyContains: alreadyContains, readDestination: reader(existing), readSource: reader(incoming),
                      cancellationCheck: cancellationCheck)
    }

    private func compareOrdinaryAppend(
        destination: URL?, artifact: ExportArtifactFile, alreadyContains: Bool, cancellationCheck: () throws -> Void
    ) {
        guard let writeComparison else { return }
        var destinationBytes: UInt64?
        if let destination {
            guard let values = try? destination.resourceValues(forKeys: [.fileSizeKey]),
                  let size = values.fileSize, size >= 0 else {
                writeComparison(.unavailable)
                return
            }
            destinationBytes = UInt64(size)
        }
        compareAppend(destinationBytes: destinationBytes, sourceBytes: artifact.descriptor.byteCount,
                      alreadyContains: alreadyContains, readDestination: { offset, length in
            guard let destination else { throw CocoaError(.fileReadCorruptFile) }
            return try Self.readAppendObservation(destination, offset: offset, length: length)
        }, readSource: { offset, length in
            try Self.readAppendObservation(artifact.url, offset: offset, length: length)
        }, cancellationCheck: cancellationCheck)
    }

    private static func readAppendObservation(_ url: URL, offset: UInt64, length: Int) throws -> Data {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        try file.seek(toOffset: offset)
        return try file.read(upToCount: length) ?? Data()
    }

    private func compareAppend(
        destinationBytes: UInt64?, sourceBytes: UInt64, alreadyContains: Bool,
        readDestination: @escaping HealthMdAppleFileBackedAppendHost.ReadAt,
        readSource: @escaping HealthMdAppleFileBackedAppendHost.ReadAt, cancellationCheck: () throws -> Void
    ) {
        guard let writeComparison else { return }
        let expected: HealthMdAppleFileBackedAppendHost.Decision
        if let destinationBytes {
            let (sourceWithSeparator, blockOverflow) = sourceBytes.addingReportingOverflow(2)
            let (appendedBytes, outputOverflow) = destinationBytes.addingReportingOverflow(sourceWithSeparator)
            if alreadyContains {
                expected = .keep(bytes: destinationBytes)
            } else if blockOverflow || outputOverflow {
                writeComparison(.unavailable)
                return
            } else {
                expected = .append(bytes: appendedBytes)
            }
        } else {
            expected = .create(bytes: sourceBytes)
        }
        guard (try? cancellationCheck()) != nil else {
            writeComparison(.unavailable)
            return
        }
        let actual = try? HealthMdAppleFileBackedAppendHost.plan(
            destinationBytes: destinationBytes, sourceBytes: sourceBytes,
            readDestination: readDestination, readSource: readSource
        )
        writeComparison(actual.map { $0 == expected ? .matched : .different } ?? .unavailable)
    }
    #endif

    private func destinationAlreadyContains(
        _ destinationURL: URL,
        artifact: ExportArtifactFile,
        cancellationCheck: () throws -> Void
    ) throws -> Bool {
        try cancellationCheck()
        let attributes = try FileManager.default.attributesOfItem(atPath: destinationURL.path)
        guard let number = attributes[.size] as? NSNumber else { return false }
        switch AppleFileBackedAppendPolicy.duplicateProbe(destinationBytes: number.uint64Value,
            sourceBytes: artifact.descriptor.byteCount) {
        case .wholeFile:
            return try filesMatch(
                destinationURL,
                offset: 0,
                artifact.url,
                byteCount: artifact.descriptor.byteCount,
                cancellationCheck: cancellationCheck
            )
        case .none:
            return false
        case .appendedBlock(let offset):
            let separator = AppleFileBackedAppendPolicy.separator
            let handle = try FileHandle(forReadingFrom: destinationURL)
            defer { try? handle.close() }
            try handle.seek(toOffset: offset)
            guard try handle.read(upToCount: separator.count) == separator else { return false }
            return try filesMatch(
                destinationURL,
                offset: offset + UInt64(separator.count),
                artifact.url,
                byteCount: artifact.descriptor.byteCount,
                cancellationCheck: cancellationCheck
            )
        }
    }

    private func filesMatch(
        _ leftURL: URL,
        offset: UInt64,
        _ rightURL: URL,
        byteCount: UInt64,
        cancellationCheck: () throws -> Void
    ) throws -> Bool {
        let left = try FileHandle(forReadingFrom: leftURL)
        let right = try FileHandle(forReadingFrom: rightURL)
        defer {
            try? left.close()
            try? right.close()
        }
        try left.seek(toOffset: offset)
        var compared: UInt64 = 0
        while compared < byteCount {
            try cancellationCheck()
            let length = Int(min(UInt64(128 * 1_024), byteCount - compared))
            guard let leftChunk = try left.read(upToCount: length),
                  let rightChunk = try right.read(upToCount: length),
                  leftChunk.count == length,
                  rightChunk.count == length,
                  leftChunk == rightChunk else {
                return false
            }
            compared += UInt64(length)
        }
        return true
    }

    private func copyFile(
        _ sourceURL: URL,
        to output: FileHandle,
        expectedByteCount: UInt64? = nil,
        cancellationCheck: () throws -> Void
    ) throws {
        let input = try FileHandle(forReadingFrom: sourceURL)
        defer { try? input.close() }
        var copied: UInt64 = 0
        while let chunk = try input.read(upToCount: 128 * 1_024), !chunk.isEmpty {
            try cancellationCheck()
            try output.write(contentsOf: chunk)
            copied += UInt64(chunk.count)
        }
        if let expectedByteCount, copied != expectedByteCount {
            throw CocoaError(.fileReadCorruptFile)
        }
    }
}

struct ExportPresentationTarget: Equatable, Sendable {
    let fileURL: URL
    let folderURL: URL
    let securityScopedRootURL: URL?

    init(fileURL: URL, securityScopedRootURL: URL?) {
        self.fileURL = fileURL
        folderURL = fileURL.deletingLastPathComponent()
        self.securityScopedRootURL = securityScopedRootURL
    }
}

nonisolated struct AppleLooseDailyArchiveMaterialization: Equatable, Sendable {
    let relativePath: String
    let artifact: ExportArtifactFile
}

nonisolated struct AppleLooseDailyArchiveWriteResult: Equatable, Sendable {
    let fileURL: URL
    let notes: AppleLooseDailyRangeWriteResult
}

nonisolated struct AppleLooseDailyRangeWriteResult: Equatable, Sendable {
    let dailyFileCount: Int
    let rollupFileCount: Int
    /// Data-dictionary artifact written beside the planned range outputs.
    /// Defaults to zero so stored journals and older call sites stay valid.
    let dataDictionaryFileCount: Int
    let providerSidecarFileCount: Int
    let individualEntryFileCount: Int
    let archiveFileCount: Int
    let dailyNoteUpdatedDates: [Date]
    let dailyNoteSkippedDates: [Date]
    var dailyNoteUpdatedCount: Int { dailyNoteUpdatedDates.count }
    var dailyNoteSkippedCount: Int { dailyNoteSkippedDates.count }

    init(
        dailyFileCount: Int,
        rollupFileCount: Int,
        dataDictionaryFileCount: Int = 0,
        providerSidecarFileCount: Int = 0,
        individualEntryFileCount: Int = 0,
        archiveFileCount: Int = 0,
        dailyNoteUpdatedDates: [Date] = [], dailyNoteSkippedDates: [Date] = []
    ) {
        self.dailyFileCount = max(dailyFileCount, 0)
        self.rollupFileCount = max(rollupFileCount, 0)
        self.dataDictionaryFileCount = max(dataDictionaryFileCount, 0)
        self.providerSidecarFileCount = max(providerSidecarFileCount, 0)
        self.individualEntryFileCount = max(individualEntryFileCount, 0)
        self.archiveFileCount = max(archiveFileCount, 0)
        self.dailyNoteUpdatedDates = dailyNoteUpdatedDates
        self.dailyNoteSkippedDates = dailyNoteSkippedDates
    }

    var totalFileCount: Int {
        dailyFileCount + rollupFileCount + dataDictionaryFileCount + providerSidecarFileCount + individualEntryFileCount + archiveFileCount
    }
}

nonisolated struct AppleLooseDailyMaterializedFile: Equatable, Sendable {
    let relativePath: String
    let mediaType: String
    let data: Data
}

/// Exact provider bytes live behind a cleanup lease, not in the retained range corpus.
nonisolated struct AppleLooseDailyProviderSidecar: Equatable, Sendable {
    let relativePath: String
    let artifact: ExportArtifactFile
}

nonisolated struct AppleLooseDailyIndividualEntry: Equatable, Sendable {
    let relativePath: String
    let artifact: ExportArtifactFile
}

nonisolated struct AppleLooseDailyRangeDestination: Sendable {
    let rootURL: URL
    let binding: AppleVaultDestinationBinding?
}

nonisolated struct AppleLooseDailyRangeMaterialization: Equatable, Sendable {
    let operation: AppleLooseDailyPlannedOperation
    let dataDictionary: AppleLooseDailyMaterializedFile?
    let result: AppleLooseDailyRangeWriteResult
    let providerSidecars: [AppleLooseDailyProviderSidecar]
    let individualEntries: [AppleLooseDailyIndividualEntry]
    let dailyNotes: [DailyNoteInjector.PreparedContent]

    init(operation: AppleLooseDailyPlannedOperation, dataDictionary: AppleLooseDailyMaterializedFile?,
         result: AppleLooseDailyRangeWriteResult, providerSidecars: [AppleLooseDailyProviderSidecar] = [],
         individualEntries: [AppleLooseDailyIndividualEntry] = [],
         dailyNotes: [DailyNoteInjector.PreparedContent] = []) {
        self.operation = operation
        self.dataDictionary = dataDictionary
        self.result = result
        self.providerSidecars = providerSidecars
        self.individualEntries = individualEntries
        self.dailyNotes = dailyNotes
    }

    func addingProviderSidecars(_ files: [AppleLooseDailyProviderSidecar]) -> Self {
        let all = providerSidecars + files
        return Self(operation: operation, dataDictionary: dataDictionary,
            result: AppleLooseDailyRangeWriteResult(dailyFileCount: result.dailyFileCount,
                rollupFileCount: result.rollupFileCount, dataDictionaryFileCount: result.dataDictionaryFileCount,
                providerSidecarFileCount: all.count, individualEntryFileCount: individualEntries.count),
            providerSidecars: all, individualEntries: individualEntries, dailyNotes: dailyNotes)
    }

    func addingIndividualEntries(_ files: [AppleLooseDailyIndividualEntry]) throws -> Self {
        var unique: [String: AppleLooseDailyIndividualEntry] = [:]
        for file in individualEntries + files {
            if let existing = unique[file.relativePath], existing.artifact != file.artifact {
                throw AppleExactDestinationError.unsafeRelativePath
            }
            unique[file.relativePath] = file
        }
        let entries = unique.values.sorted { $0.relativePath < $1.relativePath }
        return Self(operation: operation, dataDictionary: dataDictionary,
            result: .init(dailyFileCount: result.dailyFileCount, rollupFileCount: result.rollupFileCount,
                dataDictionaryFileCount: result.dataDictionaryFileCount, providerSidecarFileCount: providerSidecars.count,
                individualEntryFileCount: entries.count), providerSidecars: providerSidecars, individualEntries: entries, dailyNotes: dailyNotes)
    }

    /// Merge already materialized portions of one successor operation without reopening sources.
    static func combining(_ parts: [Self]) throws -> Self {
        guard let first = parts.first,
              first.operation.pin.hasExplicitWakeDateContracts,
              parts.allSatisfy({ $0.operation.authority == .rust
                  && $0.operation.identity == first.operation.identity
                  && $0.operation.pin == first.operation.pin }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let dictionaries = parts.compactMap(\.dataDictionary)
        guard dictionaries.count <= 1 else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        let artifacts = parts.flatMap { $0.operation.artifacts }
        let total = try artifacts.reduce(UInt64(0)) { total, planned in
            let next = total.addingReportingOverflow(planned.artifact.byteCount)
            guard !next.overflow else { throw NativeExportArtifactPlan.ValidationError.invalidTotalByteCount }
            return next.partialValue
        }
        let identity = first.operation.identity
        let pin = first.operation.pin
        let plan = try NativeExportArtifactPlan(artifactPlanVersion: pin.artifactPlanVersion,
            requestID: identity.requestID, sessionID: identity.sessionID, profile: pin.coreProfile,
            artifacts: artifacts.map(\.artifact), totalByteCount: total, pin: pin)
        return try Self(operation: AppleLooseDailyPlannedOperation(authority: .rust, identity: identity,
            pin: pin, nativePlan: nil, selectedPlan: plan, artifacts: artifacts),
            dataDictionary: dictionaries.first,
            result: AppleLooseDailyRangeWriteResult(dailyFileCount: artifacts.count { $0.kind == .daily },
                rollupFileCount: artifacts.count { $0.kind == .rollup }, dataDictionaryFileCount: dictionaries.count),
            dailyNotes: parts.flatMap(\.dailyNotes))
            .addingProviderSidecars(parts.flatMap(\.providerSidecars))
            .addingIndividualEntries(parts.flatMap(\.individualEntries))
    }
}

nonisolated struct AppleVaultDestinationBinding: Codable, Equatable, Sendable {
    let standardizedPath: String
    let resolvedPath: String
    let deviceID: UInt64
    let inode: UInt64
}

nonisolated enum AppleExactDestinationState: Equatable, Sendable {
    case missing
    case exact
    case different
}

nonisolated enum AppleExactDestinationError: String, Error, Equatable, Sendable {
    case destinationUnavailable = "apple_exact_destination_unavailable"
    case destinationRebound = "apple_exact_destination_rebound"
    case unsafeRelativePath = "apple_exact_destination_unsafe_relative_path"
    case invalidUTF8 = "apple_exact_destination_invalid_utf8"
}

/// Descriptor-relative exact-file I/O for production durable range commits. No path component is
/// followed as a symlink, and the opened root must retain the device/inode captured before the
/// first side effect. Atomic replacement therefore cannot escape through a rename or symlink race.
nonisolated enum SecureExactArtifactIO {
    static func coordinatedRootURL(
        for coordinatedURL: URL,
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding
    ) throws -> URL {
        let components = try validatedComponents(relativePath)
        let standardizedExpected = components.reduce(rootURL.standardizedFileURL) {
            $0.appendingPathComponent($1, isDirectory: false)
        }.standardizedFileURL.path
        let resolvedExpected = components.reduce(
            URL(fileURLWithPath: binding.resolvedPath, isDirectory: true)
        ) { $0.appendingPathComponent($1, isDirectory: false) }.standardizedFileURL.path
        let coordinatedPath = coordinatedURL.standardizedFileURL.path
        if coordinatedPath == standardizedExpected {
            return rootURL.standardizedFileURL
        }
        if coordinatedPath == resolvedExpected {
            return URL(fileURLWithPath: binding.resolvedPath, isDirectory: true)
        }
        throw FileCoordinationError.destinationChanged
    }

    static func inspect(
        rootURL: URL,
        relativePath: String,
        expectedData: Data,
        binding: AppleVaultDestinationBinding
    ) throws -> AppleExactDestinationState {
        let rootDescriptor = try openBoundRoot(rootURL, binding: binding)
        defer { Darwin.close(rootDescriptor) }
        let (parentDescriptor, filename) = try openParent(
            rootDescriptor: rootDescriptor,
            relativePath: relativePath,
            createDirectories: false
        )
        guard let parentDescriptor else { return .missing }
        defer { Darwin.close(parentDescriptor) }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        let descriptor = filename.withCString {
            Darwin.openat(parentDescriptor, $0, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        }
        if descriptor < 0 {
            if errno == ENOENT { return .missing }
            if errno == ELOOP || errno == ENOTDIR {
                throw AppleExactDestinationError.unsafeRelativePath
            }
            throw AppleExactDestinationError.destinationUnavailable
        }
        defer { Darwin.close(descriptor) }
        var metadata = stat()
        guard Darwin.fstat(descriptor, &metadata) == 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        guard metadata.st_mode & S_IFMT == S_IFREG,
              metadata.st_nlink == 1 else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        guard metadata.st_size >= 0,
              UInt64(metadata.st_size) == UInt64(expectedData.count) else {
            return .different
        }
        let state: AppleExactDestinationState = try readAll(
            descriptor: descriptor,
            count: expectedData.count
        ) == expectedData ? .exact : .different
        var finalMetadata = stat()
        guard Darwin.fstat(descriptor, &finalMetadata) == 0,
              finalMetadata.st_dev == metadata.st_dev,
              finalMetadata.st_ino == metadata.st_ino,
              finalMetadata.st_nlink == 1,
              finalMetadata.st_size == metadata.st_size else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        guard try liveFilenameMatches(
            parentDescriptor: parentDescriptor,
            filename: filename,
            openedMetadata: finalMetadata
        ) else {
            return .different
        }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        if state == .exact {
            guard Darwin.fsync(descriptor) == 0,
                  Darwin.fsync(parentDescriptor) == 0,
                  try liveFilenameMatches(
                    parentDescriptor: parentDescriptor,
                    filename: filename,
                    openedMetadata: finalMetadata
                  ) else {
                throw AppleExactDestinationError.destinationUnavailable
            }
        }
        return state
    }

    private static func liveFilenameMatches(
        parentDescriptor: Int32,
        filename: String,
        openedMetadata: stat
    ) throws -> Bool {
        var liveMetadata = stat()
        let result = filename.withCString {
            Darwin.fstatat(parentDescriptor, $0, &liveMetadata, AT_SYMLINK_NOFOLLOW)
        }
        if result != 0 {
            if errno == ENOENT { return false }
            throw AppleExactDestinationError.destinationUnavailable
        }
        guard liveMetadata.st_mode & S_IFMT == S_IFREG,
              liveMetadata.st_nlink == 1 else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        return liveMetadata.st_dev == openedMetadata.st_dev
            && liveMetadata.st_ino == openedMetadata.st_ino
            && liveMetadata.st_size == openedMetadata.st_size
    }

    static func read(
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding,
        maximumByteCount: Int? = nil
    ) throws -> Data? {
        let rootDescriptor = try openBoundRoot(rootURL, binding: binding)
        defer { Darwin.close(rootDescriptor) }
        let (openedParent, filename) = try openParent(
            rootDescriptor: rootDescriptor,
            relativePath: relativePath,
            createDirectories: false
        )
        guard let parentDescriptor = openedParent else { return nil }
        defer { Darwin.close(parentDescriptor) }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        let descriptor = filename.withCString {
            Darwin.openat(parentDescriptor, $0, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        }
        if descriptor < 0 {
            if errno == ENOENT { return nil }
            if errno == ELOOP || errno == ENOTDIR {
                throw AppleExactDestinationError.unsafeRelativePath
            }
            throw AppleExactDestinationError.destinationUnavailable
        }
        defer { Darwin.close(descriptor) }
        var metadata = stat()
        guard Darwin.fstat(descriptor, &metadata) == 0,
              metadata.st_mode & S_IFMT == S_IFREG,
              metadata.st_nlink == 1,
              metadata.st_size >= 0,
              metadata.st_size <= off_t(Int.max) else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        if let maximumByteCount {
            guard maximumByteCount >= 0, metadata.st_size <= off_t(maximumByteCount) else {
                throw CocoaError(.fileReadTooLarge)
            }
        }
        let data = try readAll(descriptor: descriptor, count: Int(metadata.st_size))
        var finalMetadata = stat()
        guard Darwin.fstat(descriptor, &finalMetadata) == 0,
              finalMetadata.st_dev == metadata.st_dev,
              finalMetadata.st_ino == metadata.st_ino,
              finalMetadata.st_size == metadata.st_size,
              try liveFilenameMatches(
                  parentDescriptor: parentDescriptor,
                  filename: filename,
                  openedMetadata: finalMetadata
              ) else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        return data
    }

    static func overwrite(
        rootURL: URL,
        relativePath: String,
        data: Data,
        binding: AppleVaultDestinationBinding,
        beforeCommit: (@Sendable () throws -> Void)? = nil,
        afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil,
        cancellationCheck: () throws -> Void = {}
    ) throws {
        try overwrite(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            beforeCommit: beforeCommit,
            afterValidationBeforeRename: afterValidationBeforeRename,
            cancellationCheck: cancellationCheck
        ) { descriptor in
            try writeAll(data, descriptor: descriptor)
        }
    }

    static func overwrite(
        rootURL: URL,
        relativePath: String,
        sourceFileURL: URL,
        binding: AppleVaultDestinationBinding,
        expectedByteCount: UInt64? = nil,
        expectedSHA256: String? = nil,
        chunkSize: Int = 64 * 1024,
        beforeCommit: (@Sendable () throws -> Void)? = nil,
        afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil,
        cancellationCheck: () throws -> Void = {}
    ) throws {
        try overwrite(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            beforeCommit: beforeCommit,
            afterValidationBeforeRename: afterValidationBeforeRename,
            cancellationCheck: cancellationCheck
        ) { descriptor in
            let input = try FileHandle(forReadingFrom: sourceFileURL)
            defer { try? input.close() }
            var copiedByteCount: UInt64 = 0
            var hasher = SHA256()
            while true {
                try cancellationCheck()
                guard let bytes = try input.read(upToCount: chunkSize), !bytes.isEmpty else {
                    break
                }
                let nextCount = copiedByteCount.addingReportingOverflow(UInt64(bytes.count))
                guard !nextCount.overflow else {
                    throw AppleExactDestinationError.destinationUnavailable
                }
                copiedByteCount = nextCount.partialValue
                hasher.update(data: bytes)
                try writeAll(bytes, descriptor: descriptor)
            }
            if let expectedByteCount, copiedByteCount != expectedByteCount {
                throw AppleExactDestinationError.destinationUnavailable
            }
            if let expectedSHA256 {
                let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
                guard digest == expectedSHA256 else { throw CocoaError(.fileReadCorruptFile) }
            }
        }
    }

    static func overwrite(
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding,
        beforeCommit: (@Sendable () throws -> Void)? = nil,
        afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil,
        cancellationCheck: () throws -> Void = {},
        writeTemporaryFile: (Int32) throws -> Void
    ) throws {
        let rootDescriptor = try openBoundRoot(rootURL, binding: binding)
        defer { Darwin.close(rootDescriptor) }
        let (openedParent, filename) = try openParent(
            rootDescriptor: rootDescriptor,
            relativePath: relativePath,
            createDirectories: true
        )
        guard let parentDescriptor = openedParent else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        // This canonical pathname is derived solely from the originally captured binding.
        // Never ask the opened descriptor for its pathname during the commit window: F_GETPATH
        // follows directory renames and could otherwise adopt an attacker-controlled location.
        let boundParentPath = resolvedParentPath(
            relativePath: relativePath,
            binding: binding
        )
        defer { Darwin.close(parentDescriptor) }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )

        var existing = stat()
        let existingResult = filename.withCString {
            Darwin.fstatat(parentDescriptor, $0, &existing, AT_SYMLINK_NOFOLLOW)
        }
        if existingResult == 0 {
            guard existing.st_mode & S_IFMT == S_IFREG else {
                throw AppleExactDestinationError.unsafeRelativePath
            }
        } else if errno != ENOENT {
            if errno == ELOOP || errno == ENOTDIR {
                throw AppleExactDestinationError.unsafeRelativePath
            }
            throw AppleExactDestinationError.destinationUnavailable
        }

        let temporaryName = ".healthmd-exact-\(UUID().uuidString).tmp"
        let temporaryDescriptor = temporaryName.withCString {
            Darwin.openat(
                parentDescriptor,
                $0,
                O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                mode_t(0o600)
            )
        }
        guard temporaryDescriptor >= 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        var temporaryIsPresent = true
        defer {
            Darwin.close(temporaryDescriptor)
            if temporaryIsPresent {
                _ = temporaryName.withCString {
                    Darwin.unlinkat(parentDescriptor, $0, 0)
                }
            }
        }
        try writeTemporaryFile(temporaryDescriptor)
        guard Darwin.fchmod(temporaryDescriptor, mode_t(0o600)) == 0,
              Darwin.fsync(temporaryDescriptor) == 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        let temporaryPath = URL(fileURLWithPath: boundParentPath, isDirectory: true)
            .appendingPathComponent(temporaryName).path
        let destinationPath = URL(fileURLWithPath: boundParentPath, isDirectory: true)
            .appendingPathComponent(filename).path
        try beforeCommit?()
        // The hook models arbitrary work and namespace changes between validation and commit.
        // Reopen from the bound root and compare the parent again immediately before rename.
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
        try afterValidationBeforeRename?()
        try cancellationCheck()
        let renameResult = temporaryPath.withCString { temporaryPointer in
            destinationPath.withCString { filenamePointer in
                Darwin.renamex_np(
                    temporaryPointer,
                    filenamePointer,
                    UInt32(RENAME_NOFOLLOW_ANY)
                )
            }
        }
        guard renameResult == 0 else {
            let renameError = errno
            // Prefer a stable rebinding diagnosis when the namespace moved after the final
            // precommit check; the absolute no-follow rename has not followed the moved parent.
            try validateOpenedNamespace(
                rootURL: rootURL,
                relativePath: relativePath,
                binding: binding,
                openedParentDescriptor: parentDescriptor,
                filename: filename
            )
            if renameError == EISDIR || renameError == ENOTDIR || renameError == ELOOP {
                throw AppleExactDestinationError.unsafeRelativePath
            }
            throw AppleExactDestinationError.destinationUnavailable
        }
        temporaryIsPresent = false
        guard Darwin.fsync(parentDescriptor) == 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        try validateOpenedNamespace(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            openedParentDescriptor: parentDescriptor,
            filename: filename
        )
    }

    private static func validateOpenedNamespace(
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding,
        openedParentDescriptor: Int32,
        filename: String
    ) throws {
        let rootDescriptor: Int32
        do {
            rootDescriptor = try openBoundRoot(rootURL, binding: binding)
        } catch AppleExactDestinationError.destinationUnavailable {
            throw AppleExactDestinationError.destinationRebound
        }
        defer { Darwin.close(rootDescriptor) }
        let reopened: (Int32?, String)
        do {
            reopened = try openParent(
                rootDescriptor: rootDescriptor,
                relativePath: relativePath,
                createDirectories: false
            )
        } catch AppleExactDestinationError.unsafeRelativePath {
            // The path was already opened and validated without following links. A later unsafe
            // component is therefore a namespace rebound, not an initially invalid destination.
            throw AppleExactDestinationError.destinationRebound
        }
        let (reopenedParent, reopenedFilename) = reopened
        guard let reopenedParent else {
            throw AppleExactDestinationError.destinationRebound
        }
        defer { Darwin.close(reopenedParent) }
        var openedMetadata = stat()
        var reopenedMetadata = stat()
        guard reopenedFilename == filename,
              Darwin.fstat(openedParentDescriptor, &openedMetadata) == 0,
              Darwin.fstat(reopenedParent, &reopenedMetadata) == 0,
              openedMetadata.st_mode & S_IFMT == S_IFDIR,
              reopenedMetadata.st_mode & S_IFMT == S_IFDIR,
              openedMetadata.st_dev == reopenedMetadata.st_dev,
              openedMetadata.st_ino == reopenedMetadata.st_ino else {
            throw AppleExactDestinationError.destinationRebound
        }

        let expectedParentPath = resolvedParentPath(
            relativePath: relativePath,
            binding: binding
        )
        let openedParentPath = try descriptorPath(openedParentDescriptor)
        let reopenedParentPath = try descriptorPath(reopenedParent)
        guard openedParentPath == expectedParentPath,
              reopenedParentPath == expectedParentPath else {
            throw AppleExactDestinationError.destinationRebound
        }
    }

    private static func resolvedParentPath(
        relativePath: String,
        binding: AppleVaultDestinationBinding
    ) -> String {
        relativePath.split(separator: "/", omittingEmptySubsequences: false)
            .dropLast()
            .reduce(binding.resolvedPath) { path, component in
                path + "/" + String(component)
            }
    }

    private static func descriptorPath(_ descriptor: Int32) throws -> String {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard Darwin.fcntl(descriptor, F_GETPATH, &buffer) == 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        return String(cString: buffer)
    }

    private static func openBoundRoot(
        _ rootURL: URL,
        binding: AppleVaultDestinationBinding
    ) throws -> Int32 {
        let descriptor = Darwin.open(
            rootURL.standardizedFileURL.path,
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        )
        guard descriptor >= 0 else {
            if errno == ELOOP || errno == ENOTDIR {
                throw AppleExactDestinationError.destinationRebound
            }
            throw AppleExactDestinationError.destinationUnavailable
        }
        var metadata = stat()
        guard Darwin.fstat(descriptor, &metadata) == 0,
              metadata.st_mode & S_IFMT == S_IFDIR,
              UInt64(metadata.st_dev) == binding.deviceID,
              UInt64(metadata.st_ino) == binding.inode else {
            Darwin.close(descriptor)
            throw AppleExactDestinationError.destinationRebound
        }
        return descriptor
    }

    private static func validatedComponents(_ relativePath: String) throws -> [String] {
        let components = relativePath.split(separator: "/", omittingEmptySubsequences: false)
            .map(String.init)
        guard !components.isEmpty,
              components.allSatisfy({ component in
                  !component.isEmpty && component != "." && component != ".."
              }) else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        return components
    }

    private static func openParent(
        rootDescriptor: Int32,
        relativePath: String,
        createDirectories: Bool
    ) throws -> (Int32?, String) {
        let components = try validatedComponents(relativePath)
        guard let filename = components.last else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        let duplicatedRoot = Darwin.fcntl(rootDescriptor, F_DUPFD_CLOEXEC, 0)
        guard duplicatedRoot >= 0 else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        var currentDescriptor = duplicatedRoot
        for component in components.dropLast() {
            var nextDescriptor = component.withCString {
                Darwin.openat(
                    currentDescriptor,
                    $0,
                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
                )
            }
            if nextDescriptor < 0, errno == ENOENT, createDirectories {
                let creationResult = component.withCString {
                    Darwin.mkdirat(currentDescriptor, $0, mode_t(0o700))
                }
                if creationResult != 0 && errno != EEXIST {
                    Darwin.close(currentDescriptor)
                    throw AppleExactDestinationError.destinationUnavailable
                }
                nextDescriptor = component.withCString {
                    Darwin.openat(
                        currentDescriptor,
                        $0,
                        O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
                    )
                }
            }
            if nextDescriptor < 0 {
                let failure = errno
                Darwin.close(currentDescriptor)
                if failure == ENOENT, !createDirectories { return (nil, filename) }
                if failure == ELOOP || failure == ENOTDIR {
                    throw AppleExactDestinationError.unsafeRelativePath
                }
                throw AppleExactDestinationError.destinationUnavailable
            }
            guard Darwin.fsync(currentDescriptor) == 0 else {
                Darwin.close(nextDescriptor)
                Darwin.close(currentDescriptor)
                throw AppleExactDestinationError.destinationUnavailable
            }
            Darwin.close(currentDescriptor)
            currentDescriptor = nextDescriptor
        }
        guard Darwin.fsync(currentDescriptor) == 0 else {
            Darwin.close(currentDescriptor)
            throw AppleExactDestinationError.destinationUnavailable
        }
        return (currentDescriptor, filename)
    }

    private static func readAll(descriptor: Int32, count: Int) throws -> Data {
        var result = Data(count: count)
        var offset = 0
        while offset < count {
            let readCount = result.withUnsafeMutableBytes { buffer -> Int in
                guard let baseAddress = buffer.baseAddress else { return 0 }
                return Darwin.read(
                    descriptor,
                    baseAddress.advanced(by: offset),
                    count - offset
                )
            }
            if readCount < 0 {
                if errno == EINTR { continue }
                throw AppleExactDestinationError.destinationUnavailable
            }
            guard readCount > 0 else { throw AppleExactDestinationError.destinationUnavailable }
            offset += readCount
        }
        return result
    }

    private static func writeAll(_ data: Data, descriptor: Int32) throws {
        var offset = 0
        try data.withUnsafeBytes { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            while offset < data.count {
                let writeCount = Darwin.write(
                    descriptor,
                    baseAddress.advanced(by: offset),
                    data.count - offset
                )
                if writeCount < 0 {
                    if errno == EINTR { continue }
                    throw AppleExactDestinationError.destinationUnavailable
                }
                guard writeCount > 0 else {
                    throw AppleExactDestinationError.destinationUnavailable
                }
                offset += writeCount
            }
        }
    }
}

struct DailyExportWriteResult {
    let aggregateFileCount: Int
    let individualEntryFileCount: Int
    let dataDictionaryFileCount: Int
    /// Individually tracked metrics that could not produce entries because the
    /// canonical archive (Lossless) structurally lacks their source records.
    /// Surfaced so operation callers can append them to user-visible warnings.
    let individualEntryCoverageGaps: [ExportPartialFailure]
    let dailyNoteResult: DailyNoteInjector.InjectionResult?

    init(
        aggregateFileCount: Int,
        individualEntryFileCount: Int,
        dataDictionaryFileCount: Int = 0,
        individualEntryCoverageGaps: [ExportPartialFailure] = [],
        dailyNoteResult: DailyNoteInjector.InjectionResult?
    ) {
        self.aggregateFileCount = max(aggregateFileCount, 0)
        self.individualEntryFileCount = max(individualEntryFileCount, 0)
        self.dataDictionaryFileCount = max(dataDictionaryFileCount, 0)
        self.individualEntryCoverageGaps = individualEntryCoverageGaps
        self.dailyNoteResult = dailyNoteResult
    }

    var totalGeneratedFileCount: Int {
        aggregateFileCount + individualEntryFileCount + dataDictionaryFileCount
    }

    var dailyNoteUpdatedCount: Int {
        if case .updated = dailyNoteResult { return 1 }
        return 0
    }

    var dailyNoteSkippedCount: Int {
        if case .skipped = dailyNoteResult { return 1 }
        return 0
    }

    var dailyNoteFailure: Error? {
        if case .failed(let error) = dailyNoteResult { return error }
        return nil
    }

    static let noOutput = DailyExportWriteResult(
        aggregateFileCount: 0,
        individualEntryFileCount: 0,
        dataDictionaryFileCount: 0,
        dailyNoteResult: nil
    )
}

enum VaultDestinationState: Equatable {
    case notSelected
    case available
    case temporarilyUnavailable
    case requiresReviewIdentityUnavailable
    case requiresReselectionDestinationChanged
    case requiresReselectionMissingExpectedPath
}

/// Operation-scoped ownership of one successful security-scope acquisition.
/// The exact URL is captured at acquisition time so destination refreshes,
/// clearing, reselection, or overlapping operations cannot retarget the stop.
@MainActor
final class VaultAccessLease {
    // Keep deallocation on the releasing thread (swiftlang/swift#85663);
    // the captured lease is released off the main actor during teardown.
    nonisolated deinit {}
    private let url: URL
    private let bookmarkResolver: BookmarkResolving
    private var isActive = true

    fileprivate init(url: URL, bookmarkResolver: BookmarkResolving) {
        self.url = url
        self.bookmarkResolver = bookmarkResolver
    }

    func stop() {
        guard isActive else { return }
        isActive = false
        bookmarkResolver.stopAccessing(url)
    }
}

@MainActor
final class VaultManager: ObservableObject {
    // Keep deallocation on the releasing thread. Avoid Swift 6.2+'s crashing
    // isolated-deinit executor hop (swiftlang/swift#85663), which aborted CI
    // test processes on older iOS runtimes when the last release happened off
    // the main actor. Matches the AdvancedExportSettings convention.
    nonisolated deinit {}
    static let defaultHealthSubfolder = ""

    private struct SavedVaultSelection: Codable, Equatable {
        let version: Int
        let standardizedPath: String
        let displayName: String
        let identity: VaultFolderIdentity?
    }

    @Published var vaultURL: URL?
    @Published var vaultName: String = "No vault selected"
    @Published private(set) var destinationState: VaultDestinationState = .notSelected
    @Published var healthSubfolder: String = VaultManager.defaultHealthSubfolder
    /// Whether `lastExportStatus` currently describes a fully successful
    /// export. Success cannot be inferred from the status copy: the local-export
    /// success status is the generated-file/data-day description, prefixed
    /// sniffing breaks under localization, and destination-error statuses are
    /// assigned directly. Assignment sites that know the outcome record it
    /// through `recordSuccessfulExportStatus`; any other assignment resets it.
    @Published private(set) var lastExportStatusIsSuccess = false
    @Published var lastExportStatus: String? {
        didSet {
            if oldValue != lastExportStatus { lastExportStatusIsSuccess = false }
        }
    }
    #if DEBUG && os(macOS)
    @Published private var marketingCaptureDisplayPath: String?
    private var marketingCaptureAccessOverride = false
    #endif

    var pathForDisplay: String? {
        #if DEBUG && os(macOS)
        if let marketingCaptureDisplayPath { return marketingCaptureDisplayPath }
        #endif
        return vaultURL?.path(percentEncoded: false) ?? defaults.string(forKey: vaultPathKey)
    }

    /// Localized semantic presentation for `lastExportStatus`. The stored value remains
    /// unchanged because it can contain paths or technical error detail.
    var localizedLastExportStatus: String? {
        guard let status = lastExportStatus else { return nil }
        switch status {
        case Self.staleBookmarkRefreshStatus:
            return String(localized: "Saved folder access needs to be refreshed. Reconnect or re-select the folder.")
        case Self.savedFolderUnavailableStatus:
            return String(localized: "Saved folder unavailable. Reconnect the location in Files or re-select the folder.")
        case Self.folderAccessDeniedStatus:
            return String(localized: "Cannot access the selected folder. Reconnect the location in Files or re-select the folder.")
        case Self.destinationChangedMessage:
            return String(localized: "The saved export folder now resolves to a different location. Health.md stopped before writing any files. Review the location in Files, then re-select the intended folder.")
        case Self.missingExpectedPathMessage:
            return String(localized: "Health.md cannot verify the saved export folder. Re-select the intended folder before exporting.")
        case "Failed to access folder":
            return String(localized: "Failed to access folder")
        case "Skipped daily files in summary-only mode":
            return String(localized: "Skipped daily files in summary-only mode")
        case "Daily note update was not performed":
            return String(localized: "Daily note update was not performed")
        case "Prepared files for ZIP archive":
            return String(localized: "Prepared files for ZIP archive")
        default:
            return String(localized: "Export status: \(status)")
        }
    }

    /// The exact file selected for post-export preview and its containing folder.
    /// This is transient UI state; the vault bookmark remains the durable access grant.
    @Published private(set) var lastExportPresentationTarget: ExportPresentationTarget?

    private let bookmarkKey = "obsidianVaultBookmark"
    private let vaultNameKey = "obsidianVaultName"
    private let vaultPathKey = "obsidianVaultPath"
    private let legacyVaultSelectionKey = "obsidianVaultSelectionV1"
    private let vaultSelectionKey = "obsidianVaultSelectionV2"
    private static let subfolderKey = "healthSubfolder"
    private static let savedSelectionVersion = 2

    private let defaults: UserDefaultsStoring
    private let fileSystem: FileSystemAccessing
    private let fileCoordinator: FileCoordinating
    private let aggregateFileWriter: AggregateFileWriter
    private let bookmarkResolver: BookmarkResolving
    private let identityProbe: VaultFolderIdentityProbing
    private let appleLooseDailyPlanner: any AppleLooseDailyExportPlanning
    private let providerSidecarStagingDirectory: URL

    #if DEBUG
    var archiveEntryWillAppendForTesting: (() -> Void)?
    /// Runs after a daily export has returned its committed output result, allowing
    /// callers to prove that later cancellation cannot erase that accounting.
    var dailyExportDidCommitForTesting: (() -> Void)?
    /// Runs after the ZIP's atomic rename has committed but before presentation
    /// state is recorded, allowing tests to prove committed success wins over a
    /// cancellation delivered after publication.
    var archiveDidPublishForTesting: (() -> Void)?
    var exactDestinationWillCommitForTesting: (@Sendable () throws -> Void)?
    var productionDestinationWillCommitForTesting: (@Sendable () throws -> Void)?
    var productionDestinationDidValidateForTesting: (@Sendable () throws -> Void)?
    #endif

    /// Individual entry exporter for granular tracking
    private let individualExporter: IndividualEntryExporter

    private static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "VaultDestination")
    private static let staleBookmarkRefreshStatus = "Saved folder access needs to be refreshed. Reconnect or re-select the folder."
    private static let savedFolderUnavailableStatus = "Saved folder unavailable. Reconnect the location in Files or re-select the folder."
    private static let folderAccessDeniedStatus = "Cannot access the selected folder. Reconnect the location in Files or re-select the folder."
    nonisolated static let destinationChangedMessage = "The saved export folder now resolves to a different location. Health.md stopped before writing any files. Review the location in Files, then re-select the intended folder."
    nonisolated static let missingExpectedPathMessage = "Health.md cannot verify the saved export folder. Re-select the intended folder before exporting."

    var requiresVaultReselection: Bool {
        switch destinationState {
        case .requiresReviewIdentityUnavailable,
             .requiresReselectionDestinationChanged,
             .requiresReselectionMissingExpectedPath:
            return true
        case .notSelected, .available, .temporarilyUnavailable:
            return false
        }
    }

    /// True only when the retained destination can be used right now. The local
    /// folder picker prompt is based on this (not on retained-selection metadata)
    /// so temporarily unavailable and review/reselection states still open the
    /// picker when their subtitle tells the user to tap to re-select.
    var isVaultDestinationUsable: Bool {
        destinationState == .available
    }

    var vaultIssueMessage: String? {
        switch destinationState {
        case .requiresReviewIdentityUnavailable:
            return Self.missingExpectedPathMessage
        case .requiresReselectionDestinationChanged:
            return Self.destinationChangedMessage
        case .requiresReselectionMissingExpectedPath:
            return Self.missingExpectedPathMessage
        case .temporarilyUnavailable:
            return Self.savedFolderUnavailableStatus
        case .notSelected, .available:
            return nil
        }
    }

    var vaultRecoveryMessage: String? {
        switch destinationState {
        case .requiresReviewIdentityUnavailable,
             .requiresReselectionDestinationChanged,
             .requiresReselectionMissingExpectedPath:
            return String(localized: "Review the location in Files, then re-select the intended folder.")
        case .temporarilyUnavailable:
            return String(localized: "Reconnect the location in Files or re-select the folder.")
        case .notSelected, .available:
            return nil
        }
    }

    init(
        defaults: UserDefaultsStoring = SystemUserDefaults(),
        fileSystem: FileSystemAccessing = SystemFileSystem(),
        fileCoordinator: FileCoordinating? = nil,
        bookmarkResolver: BookmarkResolving = SystemBookmarkResolver(),
        identityProbe: VaultFolderIdentityProbing = SystemVaultFolderIdentityProbe(),
        appleLooseDailyPlanner: (any AppleLooseDailyExportPlanning)? = nil,
        providerSidecarStagingDirectory: URL? = nil
    ) {
        self.defaults = defaults
        self.fileSystem = fileSystem
        let resolvedFileCoordinator = fileCoordinator
            ?? (fileSystem is SystemFileSystem
                ? NSFileCoordinatorAdapter()
                : PassthroughFileCoordinator())
        self.fileCoordinator = resolvedFileCoordinator
        aggregateFileWriter = AggregateFileWriter(
            fileSystem: fileSystem,
            fileCoordinator: resolvedFileCoordinator
        )
        individualExporter = IndividualEntryExporter(
            fileSystem: fileSystem,
            fileCoordinator: resolvedFileCoordinator
        )
        self.bookmarkResolver = bookmarkResolver
        self.identityProbe = identityProbe
        self.appleLooseDailyPlanner = appleLooseDailyPlanner ?? AppleLooseDailyExportPlanner()
        self.providerSidecarStagingDirectory = providerSidecarStagingDirectory ?? FileManager.default.temporaryDirectory
        loadSavedSettings()
    }

    #if DEBUG && ((os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)) || (os(iOS) && targetEnvironment(simulator) && (HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT || HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND)))
    enum SyntheticWriteSource {
        case fileBacked(Data)
        case inline(String)
        case markdownUpdate(String, asArtifact: Bool)

        var byteCount: Int {
            switch self {
            case .fileBacked(let data): data.count
            case .inline(let content), .markdownUpdate(let content, _): content.utf8.count
            }
        }
    }

    private static func prepareSyntheticWrite(
        existing: Data?, incoming: SyntheticWriteSource, secure: Bool
    ) throws -> (root: URL, target: URL, request: AggregateFileWriteRequest) {
        let limit = 1024 * 1024
        guard incoming.byteCount <= limit, (existing?.count ?? 0) <= limit else {
            throw CocoaError(.fileReadTooLarge)
        }
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("healthmd-synthetic-write-\(UUID().uuidString)", isDirectory: true)
        try fileManager.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        do {
            let target = root.appendingPathComponent("destination")
            if let existing { try existing.write(to: target) }
            let secureDestination = try secure ? AggregateFileWriteRequest.SecureDestination(
                rootURL: root, relativePath: target.lastPathComponent, binding: destinationBinding(for: root),
                beforeCommit: nil, afterValidationBeforeRename: nil
            ) : nil
            func artifactRequest(_ bytes: Data, behavior: AggregateFileWriteBehavior) throws -> AggregateFileWriteRequest {
                let artifact = try ExportArtifactIO.renderTemporary(in: root, prefix: "incoming", mediaType: "application/octet-stream") {
                    try $0.write(bytes)
                }
                return AggregateFileWriteRequest(fileURL: target, filename: target.lastPathComponent, artifact: artifact,
                                                 behavior: behavior, secureDestination: secureDestination)
            }
            let request: AggregateFileWriteRequest
            switch incoming {
            case .fileBacked(let bytes):
                request = try artifactRequest(bytes, behavior: .append)
            case .inline(let content):
                request = AggregateFileWriteRequest(fileURL: target, filename: target.lastPathComponent, newContent: content,
                                                    behavior: .append, secureDestination: secureDestination)
            case .markdownUpdate(let content, let asArtifact):
                request = try asArtifact ? artifactRequest(Data(content.utf8), behavior: .mergeMarkdown)
                    : AggregateFileWriteRequest(fileURL: target, filename: target.lastPathComponent, newContent: content,
                                                behavior: .mergeMarkdown, secureDestination: secureDestination)
            }
            return (root, target, request)
        } catch {
            try? fileManager.removeItem(at: root)
            throw error
        }
    }
    #endif

    #if DEBUG && os(macOS) && (HEALTHMD_SYNTHETIC_APPLE_APPEND_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_MARKDOWN_COMPARISON)
    /// Exercises the native writer in a directory owned solely by this synthetic invocation.
    static func compareSyntheticWrite(
        existing: Data?, incoming: SyntheticWriteSource, secure: Bool
    ) throws -> (comparison: AppleSyntheticWriteComparison?, action: String?, output: Data) {
        let fixture = try prepareSyntheticWrite(existing: existing, incoming: incoming, secure: secure)
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let comparison = OSAllocatedUnfairLock(initialState: Optional<AppleSyntheticWriteComparison>.none)
        let writer = AggregateFileWriter(
            fileSystem: SystemFileSystem(), fileCoordinator: NSFileCoordinatorAdapter(),
            writeComparison: { result in comparison.withLock { $0 = result } }
        )
        do {
            let outcome = try writer.writeSynchronously(fixture.request)
            return (comparison.withLock { $0 }, outcome.action, try Data(contentsOf: outcome.fileURL))
        } catch ExportError.markdownMergeRejected {
            return (comparison.withLock { $0 }, nil, try Data(contentsOf: fixture.target))
        }
    }
    #endif

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    /// Compares a completed synthetic writer transaction without waiting on Hermes inside the writer queue.
    static func compareSyntheticDestinationText(
        existing: Data?, incoming: SyntheticWriteSource, secure: Bool,
        plan: @Sendable (AppleSyntheticDestinationTextHost.Mode, String?, String) async throws -> AppleSyntheticDestinationTextHost.Decision =
            AppleSyntheticDestinationTextHost.plan
    ) async throws -> (comparison: AppleSyntheticWriteComparison, action: String?, output: Data) {
        let fixture = try prepareSyntheticWrite(existing: existing, incoming: incoming, secure: secure)
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let observations = OSAllocatedUnfairLock(initialState: [AppleSyntheticDestinationTextHost.Observation]())
        let writer = AggregateFileWriter(
            fileSystem: SystemFileSystem(), fileCoordinator: NSFileCoordinatorAdapter(),
            observeTextWrite: { observation in observations.withLock { $0.append(observation) } }
        )
        let action: String?
        let outputURL: URL
        do {
            let outcome = try await writer.write(fixture.request)
            action = outcome.action
            outputURL = outcome.fileURL
        } catch ExportError.markdownMergeRejected {
            action = nil
            outputURL = fixture.target
        }
        let output = try Data(contentsOf: outputURL)
        let captured = observations.withLock { $0 }
        guard captured.count == 1, let observation = captured.first else { return (.unavailable, action, output) }
        do {
            let candidate = try await plan(observation.mode, observation.existing, observation.incoming)
            return (candidate.matches(observation.native) ? .matched : .different, action, output)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return (.unavailable, action, output)
        }
    }
    #endif

    #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
    /// The native transaction finishes before Hermes reads the captured pre-write snapshot.
    static func compareSyntheticFileBackedAppend(
        existing: Data?, incoming: Data, secure: Bool,
        plan: @Sendable (AppleSyntheticFileBackedAppendHost.Observation) async throws -> AppleSyntheticFileBackedAppendHost.Decision =
            { try await $0.plan() }
    ) async throws -> (comparison: AppleSyntheticWriteComparison, action: String, output: Data) {
        let fixture = try prepareSyntheticWrite(existing: existing, incoming: .fileBacked(incoming), secure: secure)
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let observations = OSAllocatedUnfairLock(initialState: [AppleSyntheticFileBackedAppendHost.Observation]())
        let writer = AggregateFileWriter(
            fileSystem: SystemFileSystem(), fileCoordinator: NSFileCoordinatorAdapter(),
            observeFileAppend: { observation in observations.withLock { $0.append(observation) } }
        )
        let outcome = try await writer.write(fixture.request)
        let output = try Data(contentsOf: outcome.fileURL)
        let captured = observations.withLock { $0 }
        guard captured.count == 1, let observation = captured.first else { return (.unavailable, outcome.action, output) }
        do {
            let candidate = try await plan(observation)
            let matches = candidate == observation.native && candidate.outputBytes == UInt64(output.count)
            return (matches ? .matched : .different, outcome.action, output)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return (.unavailable, outcome.action, output)
        }
    }
    #endif

    private func productionDestinationBinding(
        for rootURL: URL
    ) throws -> AppleVaultDestinationBinding? {
        guard fileSystem is SystemFileSystem else { return nil }
        do {
            return try Self.destinationBinding(for: rootURL)
        } catch AppleExactDestinationError.destinationRebound {
            throw ExportError.destinationChanged
        }
    }

    private func secureDestination(
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding
    ) -> AggregateFileWriteRequest.SecureDestination? {
        guard fileSystem is SystemFileSystem else { return nil }
        #if DEBUG
        let beforeCommit = productionDestinationWillCommitForTesting
        let afterValidationBeforeRename = productionDestinationDidValidateForTesting
        #else
        let beforeCommit: (@Sendable () throws -> Void)? = nil
        let afterValidationBeforeRename: (@Sendable () throws -> Void)? = nil
        #endif
        return AggregateFileWriteRequest.SecureDestination(
            rootURL: rootURL,
            relativePath: relativePath,
            binding: binding,
            beforeCommit: beforeCommit,
            afterValidationBeforeRename: afterValidationBeforeRename
        )
    }

    private func secureRequest(
        _ request: AggregateFileWriteRequest,
        rootURL: URL,
        relativePath: String,
        binding: AppleVaultDestinationBinding?
    ) -> AggregateFileWriteRequest {
        guard let binding else { return request }
        switch request.source {
        case .text(let content):
            return AggregateFileWriteRequest(
                fileURL: request.fileURL,
                filename: request.filename,
                newContent: content,
                behavior: request.behavior,
                secureDestination: secureDestination(
                    rootURL: rootURL,
                    relativePath: relativePath,
                    binding: binding
                )
            )
        case .artifact(let artifact):
            return AggregateFileWriteRequest(
                fileURL: request.fileURL,
                filename: request.filename,
                artifact: artifact,
                behavior: request.behavior,
                secureDestination: secureDestination(
                    rootURL: rootURL,
                    relativePath: relativePath,
                    binding: binding
                )
            )
        }
    }

    // MARK: - Bookmark Management

    static func savedHealthSubfolder(
        defaults: UserDefaultsStoring = SystemUserDefaults()
    ) -> String {
        defaults.string(forKey: subfolderKey) ?? defaultHealthSubfolder
    }

    private func loadSavedSettings() {
        healthSubfolder = Self.savedHealthSubfolder(defaults: defaults)

        guard let bookmarkData = defaults.data(forKey: bookmarkKey) else {
            vaultURL = nil
            vaultName = "No vault selected"
            destinationState = .notSelected
            lastExportStatus = nil
            clearLastExportPresentationTarget()
            return
        }

        let expectedSelection: SavedVaultSelection?
        let savedSelectionData = defaults.data(forKey: vaultSelectionKey)
            ?? defaults.data(forKey: legacyVaultSelectionKey)
        if let savedSelectionData,
           let decoded = try? JSONDecoder().decode(SavedVaultSelection.self, from: savedSelectionData),
           (decoded.version == 1 || decoded.version == Self.savedSelectionVersion),
           !decoded.standardizedPath.isEmpty {
            expectedSelection = decoded
        } else if let legacyPath = defaults.string(forKey: vaultPathKey),
                  !legacyPath.isEmpty {
            expectedSelection = SavedVaultSelection(
                version: 1,
                standardizedPath: URL(fileURLWithPath: legacyPath).standardizedFileURL.path,
                displayName: defaults.string(forKey: vaultNameKey)
                    ?? URL(fileURLWithPath: legacyPath).lastPathComponent,
                identity: nil
            )
        } else {
            expectedSelection = nil
        }

        guard let expectedSelection else {
            vaultURL = nil
            vaultName = defaults.string(forKey: vaultNameKey) ?? "Saved vault needs review"
            destinationState = .requiresReselectionMissingExpectedPath
            lastExportStatus = Self.missingExpectedPathMessage
            Self.logger.error("Vault bookmark blocked because no trusted expected path exists")
            return
        }

        do {
            let (resolvedURL, isStale) = try bookmarkResolver.resolveBookmark(data: bookmarkData)
            guard bookmarkResolver.startAccessing(resolvedURL) else {
                setTemporarilyUnavailable(selection: expectedSelection)
                Self.logger.error("Vault security-scoped access temporarily unavailable")
                return
            }
            defer { bookmarkResolver.stopAccessing(resolvedURL) }

            let resolvedIdentity = try identityProbe.persistentIdentity(for: resolvedURL)
            let pathMatches = resolvedURL.standardizedFileURL.path == expectedSelection.standardizedPath

            if let expectedIdentity = expectedSelection.identity,
               let resolvedIdentity,
               expectedIdentity != resolvedIdentity {
                setDestinationChanged(selection: expectedSelection)
                Self.logger.error("Vault persistent identity mismatch blocked")
                return
            }

            // Acceptance evidence for a resolved bookmark, strongest first:
            // 1. The resolved path matches the trusted selection path.
            // 2. Persistent identity proves the same folder across a provider
            //    move (volumes that report persistent IDs).
            // 3. Neither side offers identity evidence. File-provider volumes
            //    (iCloud Drive, Dropbox, and similar) commonly never expose
            //    persistent IDs, so a bookmark that resolves while security
            //    scope is acquired is the strongest same-resource evidence
            //    those providers can offer. Accepting the rebind keeps cloud
            //    destinations usable across provider path drift instead of
            //    demanding reselection on every launch (issue #140).
            // A confirmed identity mismatch stays a hard fail above, and
            // one-sided identity evidence across a moved path (evidence that
            // appears or disappears) still requires review below.
            let providerLacksIdentityEvidence = expectedSelection.identity == nil && resolvedIdentity == nil

            guard pathMatches
                || (expectedSelection.identity != nil && expectedSelection.identity == resolvedIdentity)
                || providerLacksIdentityEvidence
            else {
                vaultURL = nil
                vaultName = expectedSelection.displayName
                destinationState = .requiresReviewIdentityUnavailable
                lastExportStatus = Self.missingExpectedPathMessage
                clearLastExportPresentationTarget()
                Self.logger.error("Vault moved-path identity unavailable; review required")
                return
            }

            let acceptedName = pathMatches
                ? expectedSelection.displayName
                : Self.displayName(for: resolvedURL)
            let acceptedSelection = SavedVaultSelection(
                version: Self.savedSelectionVersion,
                standardizedPath: resolvedURL.standardizedFileURL.path,
                displayName: acceptedName,
                identity: resolvedIdentity ?? expectedSelection.identity
            )
            let needsSelectionUpdate = acceptedSelection != expectedSelection
            let needsBookmarkRefresh = isStale || !pathMatches

            var refreshedBookmark: Data?
            var persistenceRefreshFailed = false
            do {
                if needsBookmarkRefresh {
                    refreshedBookmark = try bookmarkResolver.createBookmarkData(for: resolvedURL)
                }
                if needsSelectionUpdate {
                    let selectionData = try JSONEncoder().encode(acceptedSelection)
                    if let refreshedBookmark { defaults.set(refreshedBookmark, forKey: bookmarkKey) }
                    defaults.set(selectionData, forKey: vaultSelectionKey)
                    defaults.set(acceptedSelection.standardizedPath, forKey: vaultPathKey)
                    defaults.set(acceptedSelection.displayName, forKey: vaultNameKey)
                    defaults.removeObject(forKey: legacyVaultSelectionKey)
                } else if let refreshedBookmark {
                    defaults.set(refreshedBookmark, forKey: bookmarkKey)
                }
            } catch {
                persistenceRefreshFailed = true
                lastExportStatus = Self.staleBookmarkRefreshStatus
                Self.logger.error("Vault bookmark/selection refresh failed")
            }

            vaultURL = resolvedURL
            vaultName = acceptedName
            destinationState = .available
            if !persistenceRefreshFailed {
                clearTransientFolderStatusIfNeeded()
            }
            if providerLacksIdentityEvidence && !pathMatches {
                Self.logger.info("Vault bookmark rebound across provider path drift without identity evidence")
            } else {
                Self.logger.info("Vault bookmark resolution accepted after identity validation")
            }
        } catch {
            setTemporarilyUnavailable(selection: expectedSelection)
            Self.logger.error("Vault bookmark or identity probe temporarily unavailable")
        }
    }

    /// Records a fully successful export status. Must be assigned before the
    /// flag so the resetting `didSet` observe runs first.
    func recordSuccessfulExportStatus(_ status: String) {
        lastExportStatus = status
        lastExportStatusIsSuccess = true
    }

    private func setTemporarilyUnavailable(selection: SavedVaultSelection) {
        vaultURL = nil
        vaultName = selection.displayName
        destinationState = .temporarilyUnavailable
        lastExportStatus = Self.savedFolderUnavailableStatus
        clearLastExportPresentationTarget()
    }

    private func setDestinationChanged(selection: SavedVaultSelection) {
        vaultURL = nil
        vaultName = selection.displayName
        destinationState = .requiresReselectionDestinationChanged
        lastExportStatus = Self.destinationChangedMessage
        clearLastExportPresentationTarget()
    }

    /// Display name for a selected/resolved vault URL. File-provider roots
    /// report a raw provider identifier as their path name (the iCloud Drive
    /// root is `com~apple~CloudDocs`, whose tildes render like strikethroughs
    /// around "apple"); the localized name resource surfaces the name Files
    /// shows the user ("iCloud Drive") instead.
    private static func displayName(for url: URL) -> String {
        if let localized = try? url.resourceValues(forKeys: [.localizedNameKey]).localizedName,
           !localized.isEmpty {
            return localized
        }
        return url.lastPathComponent
    }

    /// Captures the trusted selection through the same bookmark round-trip that
    /// verifies it on later launches. File-provider destinations can normalize
    /// the picker URL differently from the bookmark-resolved URL, so storing the
    /// round-tripped path keeps save-time and load-time comparison symmetric and
    /// prevents spurious verification failures on cloud folders (issue #140).
    /// If the round-trip cannot run, the picked URL is stored; an unresolvable
    /// bookmark at load time is already treated as transient rather than trusted.
    private func makeSavedSelection(
        for url: URL
    ) throws -> (selection: SavedVaultSelection, bookmarkData: Data, selectionData: Data) {
        let bookmarkData = try bookmarkResolver.createBookmarkData(for: url)
        let canonicalURL: URL
        if let (resolvedURL, _) = try? bookmarkResolver.resolveBookmark(data: bookmarkData) {
            canonicalURL = resolvedURL
        } else {
            canonicalURL = url
        }
        let selection = SavedVaultSelection(
            version: Self.savedSelectionVersion,
            standardizedPath: canonicalURL.standardizedFileURL.path,
            displayName: Self.displayName(for: canonicalURL),
            identity: try identityProbe.persistentIdentity(for: canonicalURL)
        )
        return (selection, bookmarkData, try JSONEncoder().encode(selection))
    }

    private func clearTransientFolderStatusIfNeeded() {
        switch lastExportStatus {
        case Self.staleBookmarkRefreshStatus,
             Self.savedFolderUnavailableStatus,
             Self.folderAccessDeniedStatus,
             Self.destinationChangedMessage,
             Self.missingExpectedPathMessage:
            lastExportStatus = nil
        default:
            break
        }
    }

    func saveSubfolderSetting() {
        defaults.set(healthSubfolder, forKey: Self.subfolderKey)
    }

    /// Read-only view of the currently persisted vault destination, used by
    /// the export-profile destination store to seed or rebind profile-bound
    /// folders without duplicating bookmark-key knowledge outside this class.
    struct PersistedVaultSnapshot {
        let bookmarkData: Data
        let standardizedPath: String
        let displayName: String
        let identity: VaultFolderIdentity?
    }

    /// Returns the persisted bookmark and trusted selection when a complete,
    /// current vault selection exists; nil when no folder is saved.
    func persistedVaultSnapshot() -> PersistedVaultSnapshot? {
        guard let bookmarkData = defaults.data(forKey: bookmarkKey) else { return nil }

        if let savedData = defaults.data(forKey: vaultSelectionKey),
           let decoded = try? JSONDecoder().decode(SavedVaultSelection.self, from: savedData),
           decoded.version == Self.savedSelectionVersion,
           !decoded.standardizedPath.isEmpty {
            return PersistedVaultSnapshot(
                bookmarkData: bookmarkData,
                standardizedPath: decoded.standardizedPath,
                displayName: decoded.displayName,
                identity: decoded.identity
            )
        }

        guard let legacyPath = defaults.string(forKey: vaultPathKey), !legacyPath.isEmpty else {
            return nil
        }
        return PersistedVaultSnapshot(
            bookmarkData: bookmarkData,
            standardizedPath: URL(fileURLWithPath: legacyPath).standardizedFileURL.path,
            displayName: defaults.string(forKey: vaultNameKey)
                ?? URL(fileURLWithPath: legacyPath).lastPathComponent,
            identity: nil
        )
    }

    /// Loads a profile-bound folder destination as the active vault by writing
    /// its bookmark and trusted selection into the same keys the legacy
    /// single-vault flow uses, then re-running the verified load path. The
    /// destination-store row is authoritative only for storage; resolution,
    /// staleness, and expected-path verification remain VaultManager's.
    ///
    /// `identity` is the persistent identity evidence stored with the row.
    /// Rows saved before identity capture (and identity-less file providers)
    /// pass nil; the trusted identity is then re-captured through the row's
    /// own bookmark round-trip — the same round-trip that verified it at
    /// selection time — so identity-bearing volumes (local "On My iPhone"
    /// folders) keep durable evidence across profile adoption and a moved
    /// path can rebind through an identity match instead of demanding
    /// reselection on every launch (issue #143).
    ///
    /// Returns the post-verification persisted snapshot — healed identity,
    /// and the refreshed bookmark, standardized path, and display name when
    /// verification rebound a moved or stale bookmark — so callers persist
    /// every refreshed field back into the destination row instead of only
    /// the identity.
    @discardableResult
    func adoptPersistedVault(
        bookmarkData: Data,
        standardizedPath: String,
        displayName: String,
        identity: VaultFolderIdentity? = nil
    ) -> PersistedVaultSnapshot? {
        let trustedIdentity = identity
            ?? adoptableIdentity(fromBookmarkData: bookmarkData)
        defaults.set(bookmarkData, forKey: bookmarkKey)
        let selection = SavedVaultSelection(
            version: Self.savedSelectionVersion,
            standardizedPath: standardizedPath,
            displayName: displayName,
            identity: trustedIdentity
        )
        if let encoded = try? JSONEncoder().encode(selection) {
            defaults.set(encoded, forKey: vaultSelectionKey)
        }
        defaults.set(displayName, forKey: vaultNameKey)
        defaults.set(standardizedPath, forKey: vaultPathKey)
        loadSavedSettings()
        return persistedVaultSnapshot()
    }

    /// Adopts a profile-bound folder and writes every verified refresh back to
    /// the same destination row. Keeping this in one path prevents profile
    /// activation, Shortcuts, and scheduled exports from drifting on bookmark
    /// refresh behavior, including identity-less iCloud Drive and Dropbox rows.
    @discardableResult
    func adoptPersistedVault(
        destinationID: UUID?,
        from destinationStore: ProfileDestinationStore
    ) -> PersistedVaultSnapshot? {
        guard let destination = destinationStore.vault(id: destinationID) else {
            return nil
        }

        let refreshed = adoptPersistedVault(
            bookmarkData: destination.bookmarkData,
            standardizedPath: destination.standardizedPath,
            displayName: destination.name,
            identity: destination.identity
        )
        guard let refreshed else { return nil }

        if refreshed.standardizedPath != destination.standardizedPath
            || refreshed.displayName != destination.name
            || refreshed.bookmarkData != destination.bookmarkData
            || refreshed.identity != destination.identity {
            destinationStore.updateVault(
                id: destination.id,
                name: refreshed.displayName,
                standardizedPath: refreshed.standardizedPath,
                bookmarkData: refreshed.bookmarkData,
                identity: refreshed.identity
            )
        }
        return refreshed
    }

    /// Captures identity evidence for a destination row through its own
    /// bookmark round-trip while security scope is acquired. Mirrors
    /// `makeSavedSelection`'s round-trip capture so adoption-time and
    /// selection-time evidence agree. Any failure leaves the row without
    /// identity evidence; the verified load then applies its own rules.
    private func adoptableIdentity(fromBookmarkData bookmarkData: Data) -> VaultFolderIdentity? {
        guard let (resolvedURL, _) = try? bookmarkResolver.resolveBookmark(data: bookmarkData),
              bookmarkResolver.startAccessing(resolvedURL) else {
            return nil
        }
        defer { bookmarkResolver.stopAccessing(resolvedURL) }
        return try? identityProbe.persistentIdentity(for: resolvedURL)
    }

    // MARK: - Folder Selection

    /// Bookmark metadata for a folder picked outside the shared-vault flow
    /// (for example the profile editor's destination picker). Creates the
    /// security-scoped bookmark without changing the live shared vault
    /// selection — callers own where the resulting binding is applied.
    func selectionMetadata(
        for url: URL
    ) -> (bookmarkData: Data, standardizedPath: String, displayName: String, identity: VaultFolderIdentity?)? {
        guard bookmarkResolver.startAccessing(url) else {
            lastExportStatus = "Failed to access folder"
            return nil
        }
        defer { bookmarkResolver.stopAccessing(url) }

        do {
            let (selection, bookmarkData, _) = try makeSavedSelection(for: url)
            return (
                bookmarkData,
                selection.standardizedPath,
                selection.displayName,
                selection.identity
            )
        } catch {
            lastExportStatus = error.localizedDescription
            return nil
        }
    }

    /// Saves a user-picked destination. Returns true only after the bookmark
    /// and trusted selection metadata have both been persisted, allowing the
    /// profile coordinator to bind the new folder without replacing a valid
    /// profile destination when provider access or bookmark creation fails.
    @discardableResult
    func setVaultFolder(_ url: URL) -> Bool {
        guard bookmarkResolver.startAccessing(url) else {
            lastExportStatus = "Failed to access folder"
            return false
        }

        defer { bookmarkResolver.stopAccessing(url) }

        do {
            let (selection, bookmarkData, selectionData) = try makeSavedSelection(for: url)

            defaults.set(bookmarkData, forKey: bookmarkKey)
            defaults.set(selectionData, forKey: vaultSelectionKey)
            defaults.removeObject(forKey: legacyVaultSelectionKey)
            defaults.set(selection.displayName, forKey: vaultNameKey)
            defaults.set(selection.standardizedPath, forKey: vaultPathKey)

            vaultURL = url
            vaultName = selection.displayName
            destinationState = .available
            lastExportStatus = nil
            clearLastExportPresentationTarget()
            Self.logger.info("User explicitly selected an export destination")
            return true
        } catch {
            lastExportStatus = "Failed to save folder access: \(error.localizedDescription)"
            return false
        }
    }

    func clearVaultFolder() {
        defaults.removeObject(forKey: bookmarkKey)
        defaults.removeObject(forKey: vaultNameKey)
        defaults.removeObject(forKey: vaultPathKey)
        defaults.removeObject(forKey: legacyVaultSelectionKey)
        defaults.removeObject(forKey: vaultSelectionKey)
        vaultURL = nil
        vaultName = "No vault selected"
        destinationState = .notSelected
        lastExportStatus = nil
        clearLastExportPresentationTarget()
    }

    func recordExportPresentationTarget(
        fileURL: URL,
        securityScopedRootURL: URL?
    ) {
        lastExportPresentationTarget = ExportPresentationTarget(
            fileURL: fileURL,
            securityScopedRootURL: securityScopedRootURL
        )
    }

    func clearLastExportPresentationTarget() {
        lastExportPresentationTarget = nil
    }

    func startAccessingExportPresentationTarget(_ target: ExportPresentationTarget) -> Bool {
        guard let rootURL = target.securityScopedRootURL else { return true }
        return bookmarkResolver.startAccessing(rootURL)
    }

    func stopAccessingExportPresentationTarget(_ target: ExportPresentationTarget) {
        guard let rootURL = target.securityScopedRootURL else { return }
        bookmarkResolver.stopAccessing(rootURL)
    }

    /// Configures an app-container staging root for an authenticated direct CLI
    /// export. The root is ephemeral producer storage, never a user preference
    /// or a replacement for the normal security-scoped destination bookmark.
    func configureDirectTransportStagingRoot(
        _ url: URL,
        healthSubfolder: String
    ) throws {
        let containerRoots = [
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
            FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
            FileManager.default.temporaryDirectory
        ].compactMap { $0 }
        // iOS can expose the same container through /var and /private/var.
        // Compare resolved path components while retaining the root boundary.
        guard let standardized = AppContainerStagingRoot.validated(url, allowedRoots: containerRoots) else {
            throw ExportError.accessDenied
        }
        try FileManager.default.createDirectory(
            at: standardized,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        vaultURL = standardized
        vaultName = standardized.lastPathComponent
        destinationState = .available
        self.healthSubfolder = healthSubfolder
        lastExportStatus = nil
        clearLastExportPresentationTarget()
    }

    /// Set a fake vault for UI testing — avoids real bookmark/security-scoped access.
    func setTestVault() {
        var root = FileManager.default.temporaryDirectory
        #if DEBUG && targetEnvironment(simulator)
        if TestMode.isUITesting,
           ProcessInfo.processInfo.environment["UITEST_BROWSABLE_VAULT"] == "true" {
            precondition(Bundle.main.object(forInfoDictionaryKey: "HealthMdUITestBrowsableDocuments") as? Bool == true)
            guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
                preconditionFailure("Missing synthetic UI-test document directory")
            }
            root = documents
        }
        #endif
        let tempDir = root.appendingPathComponent("TestVault", isDirectory: true)
        try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        vaultURL = tempDir
        vaultName = "TestVault"
        destinationState = .available
    }

    #if DEBUG && os(macOS)
    /// Uses an isolated writable folder while displaying a stable anonymized path.
    func setMarketingCaptureVault() {
        guard MacMarketingCapture.isActive else { return }
        let captureRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("Health.md Demo", isDirectory: true)
            .appendingPathComponent("Exports", isDirectory: true)
        try? FileManager.default.createDirectory(
            at: captureRoot,
            withIntermediateDirectories: true
        )
        vaultURL = captureRoot
        vaultName = "Exports"
        destinationState = .available
        lastExportStatus = nil
        marketingCaptureDisplayPath = "~/Health.md Demo/Exports"
        marketingCaptureAccessOverride = true
    }
    #endif

    // MARK: - Background Access

    /// Check if we have a currently resolved vault URL (for background tasks).
    var hasVaultAccess: Bool {
        destinationState == .available && vaultURL != nil
    }

    /// True when the user previously selected a vault folder, even if the
    /// security-scoped bookmark cannot currently be resolved (for example, an
    /// SMB/File Provider location that Files has disconnected).
    var hasSavedVaultFolder: Bool {
        defaults.data(forKey: bookmarkKey) != nil
    }

    /// True when UI should present a retained folder selection, even while its
    /// bookmark is temporarily unavailable or requires review.
    var hasVaultSelection: Bool {
        destinationState != .notSelected
    }

    var vaultAvailabilityText: String {
        switch destinationState {
        case .notSelected: return String(localized: "Choose Folder")
        case .available: return String(localized: "Selected")
        case .temporarilyUnavailable: return String(localized: "Unavailable")
        case .requiresReviewIdentityUnavailable,
             .requiresReselectionDestinationChanged,
             .requiresReselectionMissingExpectedPath:
            return String(localized: "Needs Access")
        }
    }

    var isVaultConfigured: Bool {
        hasVaultSelection
    }

    /// Returns whether the selected vault folder can currently be accessed via
    /// its security-scoped bookmark. Used by the Mac export-agent readiness
    /// status before iOS sends an export job.
    func canAccessSelectedVaultFolder() -> Bool {
        #if DEBUG && os(macOS)
        if marketingCaptureAccessOverride { return true }
        #endif
        guard destinationState == .available, let vaultURL else { return false }
        guard bookmarkResolver.startAccessing(vaultURL) else { return false }
        bookmarkResolver.stopAccessing(vaultURL)
        return true
    }

    /// Refresh vault access for background tasks
    func refreshVaultAccess() {
        // UI tests intentionally use an in-memory folder without a persisted security bookmark.
        // Preserve that explicit fixture while keeping production bookmark validation unchanged.
        if TestMode.isUITesting, TestMode.vaultSelected { return }
        loadSavedSettings()
    }

    /// Begin operation-scoped vault access. The returned lease owns the exact
    /// URL that was successfully started and must be stopped by the caller.
    func beginVaultAccess() -> VaultAccessLease? {
        guard destinationState == .available, let url = vaultURL else {
            lastExportStatus = vaultIssueMessage
            return nil
        }
        guard bookmarkResolver.startAccessing(url) else {
            lastExportStatus = Self.folderAccessDeniedStatus
            return nil
        }
        return VaultAccessLease(url: url, bookmarkResolver: bookmarkResolver)
    }

    private var unavailableExportError: ExportError {
        if requiresVaultReselection { return .destinationChanged }
        if hasSavedVaultFolder || defaults.data(forKey: vaultSelectionKey) != nil {
            return .accessDenied
        }
        return .noVaultSelected
    }

    private func ensureCoordinatedDirectoryExists(at url: URL) throws {
        do {
            try fileCoordinator.coordinateWriting(
                at: url,
                intent: .createOrModify,
                cancellationCheck: { try Task.checkCancellation() }
            ) { coordinatedURL in
                if !fileSystem.fileExists(atPath: coordinatedURL.path) {
                    try fileSystem.createDirectory(
                        at: coordinatedURL,
                        withIntermediateDirectories: true
                    )
                }
            }
        } catch FileCoordinationError.destinationChanged {
            throw ExportError.destinationChanged
        }
    }

    /// Export health data without automatic security scope (for background tasks).
    /// The Boolean compatibility wrapper reports whether the configured primary
    /// output completed; callers that need Daily Note outcome details should use
    /// `exportHealthDataResult`.
    func exportHealthData(_ healthData: HealthData, for date: Date, settings: AdvancedExportSettings) -> Bool {
        do {
            let result = try exportHealthDataResult(healthData, for: date, settings: settings)
            return !settings.dailyNotesOnlyModeEnabled || result.dailyNoteUpdatedCount > 0
        } catch {
            lastExportStatus = error.localizedDescription
            print("Export failed: \(error)")
            return false
        }
    }

    func exportHealthDataResult(
        _ healthData: HealthData,
        for date: Date,
        settings: AdvancedExportSettings,
        writeDataDictionary shouldWriteDataDictionary: Bool = true,
        preparedExport suppliedPreparedExport: PreparedHealthDataExport? = nil
    ) throws -> DailyExportWriteResult {
        guard destinationState == .available, let vaultURL else {
            let error = unavailableExportError
            lastExportStatus = error.localizedDescription
            throw error
        }
        let preparedExport = suppliedPreparedExport
            ?? healthData.preparedExport(settings: settings)
        guard preparedExport.hasAnyData else {
            throw ExportError.noHealthData
        }
        guard settings.hasFileDestinationOutput else {
            throw ExportError.noFormatsSelected
        }
        guard !settings.summaryOnlyModeEnabled else {
            lastExportStatus = "Skipped daily files in summary-only mode"
            return .noOutput
        }

        return try writeHealthDataOutputs(
            healthData,
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings,
            shouldWriteDataDictionary: shouldWriteDataDictionary,
            preparedExport: preparedExport
        )
    }

    // MARK: - Export

    @discardableResult
    func exportHealthData(
        _ healthData: HealthData,
        settings: AdvancedExportSettings,
        healthSubfolder: String? = nil,
        writeDataDictionary shouldWriteDataDictionary: Bool = true,
        operationSurface: AppleExportOperationSurface = .legacyOnly,
        frozenSettingsSnapshot suppliedSettingsSnapshot: ExportSettingsSnapshot? = nil,
        preparedExport suppliedPreparedExport: PreparedHealthDataExport? = nil
    ) async throws -> DailyExportWriteResult {
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let settingsSnapshot = suppliedSettingsSnapshot ?? ExportSettingsSnapshot.from(
            settings,
            healthSubfolder: effectiveHealthSubfolder,
            appleExportEngineAuthorityIsFrozen: false,
            calendarTimeZoneIdentifier: settings.exportTimeZoneOverride?.identifier
                ?? healthData.timeContext.calendarTimeZoneIdentifier
        )
        let frozenSettings = settingsSnapshot.makeAdvancedExportSettings()
        frozenSettings.exportTimeZoneOverride = settings.exportTimeZoneOverride
        let preparedExport = suppliedPreparedExport
            ?? healthData.preparedExport(settings: frozenSettings)
        guard preparedExport.hasAnyData else {
            throw ExportError.noHealthData
        }
        guard frozenSettings.hasFileDestinationOutput else {
            throw ExportError.noFormatsSelected
        }
        guard !frozenSettings.summaryOnlyModeEnabled else {
            lastExportStatus = "Skipped daily files in summary-only mode"
            return .noOutput
        }

        // Resolve and fully materialize a non-legacy plan before opening destination access. The
        // default surface is legacy-only so connected/direct/scheduled callers remain untouched.
        func resolvePlan() async throws -> AppleLooseDailyPlanResolution {
            try await appleLooseDailyPlanner.plan(
                healthData: healthData,
                settingsSnapshot: settingsSnapshot,
                surface: operationSurface
            )
        }

#if os(macOS) && DEBUG
        let publication = if operationSurface == .localVaultWithoutSideEffects,
                             effectiveHealthSubfolder == "Health", !shouldWriteDataDictionary {
            AppleV8SyntheticVaultComparison.claim(at: vaultURL)
        } else {
            nil as AppleV8SyntheticVaultComparison.Publication?
        }
        let planResolution = try await AppleV8SyntheticVaultComparison.capture(for: publication, plan: resolvePlan)
#else
        let planResolution = try await resolvePlan()
#endif
        let result: DailyExportWriteResult
        do {
            guard bookmarkResolver.startAccessing(vaultURL) else {
                throw ExportError.accessDenied
            }
            defer { bookmarkResolver.stopAccessing(vaultURL) }
            switch planResolution {
            case .legacy:
                result = try await writeHealthDataOutputsOffMain(
                    healthData,
                    date: healthData.date,
                    vaultURL: vaultURL,
                    healthSubfolder: effectiveHealthSubfolder,
                    settings: frozenSettings,
                    shouldWriteDataDictionary: shouldWriteDataDictionary,
                    preparedExport: preparedExport
                )
            case .planned(let operation):
                result = try await writePlannedLooseDailyOutputsOffMain(
                    healthData,
                    date: healthData.date,
                    vaultURL: vaultURL,
                    healthSubfolder: effectiveHealthSubfolder,
                    settings: frozenSettings,
                    shouldWriteDataDictionary: shouldWriteDataDictionary,
                    operation: operation
                )
            }
            #if DEBUG
            dailyExportDidCommitForTesting?()
            #endif
        }
#if os(macOS) && DEBUG
        if let publication, case let .planned(operation) = planResolution, operation.authority == .shadow,
           result.aggregateFileCount == 1, result.totalGeneratedFileCount == 1, result.dailyNoteResult == nil {
            await publication.comparePublished(operation.selectedPlan)
        }
#endif
        return result
    }

    /// Materializes a complete simple-summary range without opening or mutating the selected
    /// destination. The returned bytes are immutable and may be protected by a durable caller
    /// before any external side effect. `nil` means the frozen operation is intentionally legacy.
    func materializeHealthDataRange(
        _ healthData: [HealthData],
        settingsSnapshot: ExportSettingsSnapshot,
        operationSurface: AppleExportOperationSurface,
        dailyOutputOwnerDates: Set<String>? = nil,
        requestedRange: HealthRollupRangeRequest? = nil,
        operationIdentity: AppleExportOperationIdentity? = nil,
        includeDataDictionary: Bool = true
    ) async throws -> AppleLooseDailyRangeMaterialization? {
        guard !healthData.isEmpty else { return nil }
        guard let rangePlanner = appleLooseDailyPlanner as? any AppleLooseDailyRangeExportPlanning else {
            return nil
        }
        let frozenSettings = settingsSnapshot.makeAdvancedExportSettings()
        guard frozenSettings.hasFileDestinationOutput else { throw ExportError.noFormatsSelected }
        let calendarTimeZoneIdentifier = settingsSnapshot.calendarTimeZoneIdentifier ?? ""
        let outputDates = dailyOutputOwnerDates ?? Set(healthData.map {
            HealthKitDailyOwnershipMetadata.ownerDate(
                for: $0.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
            )
        })
        let handlesNotes = settingsSnapshot.dailyNoteInjection.enabled
            && settingsSnapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds
        let wantsNotes = handlesNotes && !frozenSettings.summaryOnlyModeEnabled
        let notesOnly = wantsNotes && settingsSnapshot.dailyNotesOnlyModeEnabled
        if handlesNotes {
            guard [.localVaultWithoutSideEffects, .localVaultRangeWithoutSideEffects,
                .localVaultRangeWithProviderSidecars, .preview, .connectedReceivedRangeWithoutSideEffects,
                .connectedReceivedRangeWithProviderSidecars, .directGeneratedFilesWithoutSideEffects,
                .directGeneratedFilesWithProviderSidecars].contains(operationSurface) else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        }
        let identity = operationIdentity ?? AppleExportOperationIdentitySource().capture(
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier)
        var rendering = settingsSnapshot
        if handlesNotes { rendering.dailyNoteInjection.enabled = false; rendering.dailyNoteInjection.dailyNotesOnly = false }
        let noteRecords = wantsNotes ? healthData.filter { outputDates.contains(
            HealthKitDailyOwnershipMetadata.ownerDate(for: $0.date,
                calendarTimeZoneIdentifier: calendarTimeZoneIdentifier)) } : []
        var notes: [DailyNoteInjector.PreparedContent] = []
        for record in noteRecords {
            notes.append(try await prepareWakeDateDailyNote(record, settingsSnapshot: settingsSnapshot, operationIdentity: identity))
        }
        let operation: AppleLooseDailyPlannedOperation
        if notesOnly {
            guard let first = notes.first, notes.allSatisfy({ $0.pin == first.pin && $0.identity == identity }) else {
                throw AppleLooseDailyExportPlannerError.rustPlanningFailed
            }
            let empty = try NativeExportArtifactPlan(artifactPlanVersion: first.pin.artifactPlanVersion,
                requestID: identity.requestID, sessionID: identity.sessionID, profile: first.pin.coreProfile,
                artifacts: [], totalByteCount: 0, pin: first.pin)
            operation = AppleLooseDailyPlannedOperation(authority: .rust, identity: identity,
                pin: first.pin, nativePlan: nil, selectedPlan: empty, artifacts: [])
        } else {
        let resolution = try await rangePlanner.planRange(
            healthData: healthData,
            dailyOutputOwnerDates: outputDates,
            requestedRange: requestedRange,
            settingsSnapshot: rendering,
            surface: operationSurface,
            operationIdentity: wantsNotes ? identity : operationIdentity
        )
        guard case .planned(let planned) = resolution else { return nil }
        operation = planned
        }

        for planned in operation.artifacts {
            guard planned.artifact.writeMode == .overwrite else {
                throw CocoaError(.fileWriteInapplicableStringEncoding)
            }
            switch planned.artifact.content {
            case .inline(let data):
                guard String(data: data, encoding: .utf8) != nil else {
                    throw CocoaError(.fileWriteInapplicableStringEncoding)
                }
            case .file(let file):
                try file.validateIntegrity()
            }
        }
        let dictionary: AppleLooseDailyMaterializedFile?
        if includeDataDictionary && !notesOnly {
            let materializationRoot = URL(
                fileURLWithPath: "/__healthmd_range_materialization__",
                isDirectory: true
            )
            let request = try makeDataDictionaryWriteRequest(
                vaultURL: materializationRoot,
                healthSubfolder: settingsSnapshot.healthSubfolder ?? self.healthSubfolder,
                settings: frozenSettings
            )
            if let request {
                let rootPath = materializationRoot.standardizedFileURL.path + "/"
                let targetPath = request.fileURL.standardizedFileURL.path
                guard targetPath.hasPrefix(rootPath) else {
                    throw AppleExactDestinationError.unsafeRelativePath
                }
                guard case .text(let dictionaryContent) = request.source else {
                    throw AppleExactDestinationError.invalidUTF8
                }
                dictionary = AppleLooseDailyMaterializedFile(
                    relativePath: String(targetPath.dropFirst(rootPath.count)),
                    mediaType: "application/json",
                    data: Data(dictionaryContent.utf8)
                )
            } else {
                dictionary = nil
            }
        } else {
            dictionary = nil
        }
        let rollupFileCount = operation.artifacts.count { $0.kind == .rollup }
        return AppleLooseDailyRangeMaterialization(
            operation: operation,
            dataDictionary: dictionary,
            result: AppleLooseDailyRangeWriteResult(
                dailyFileCount: operation.artifacts.count - rollupFileCount,
                rollupFileCount: rollupFileCount,
                dataDictionaryFileCount: dictionary != nil ? 1 : 0
            ), dailyNotes: notes
        )
    }

    /// Freeze the same accepted entries used by local ZIP publication. Notes
    /// remain separate destination patches, never files inside the archive.
    private func healthDataRangeArchiveInputs(
        _ materialized: AppleLooseDailyRangeMaterialization,
        settingsSnapshot: ExportSettingsSnapshot, startDate: Date, endDate: Date,
        temporary: URL
    ) throws -> (relativePath: String, healthSubfolder: String, files: [RenderedHealthDataArchiveEntryFile]) {
        guard settingsSnapshot.archiveExportFiles,
              let context = settingsSnapshot.sleepCaptureContext,
              context.sleepDayAttribution == .morningEnds,
              materialized.operation.authority == .rust,
              materialized.operation.pin == settingsSnapshot.appleExportEnginePin,
              materialized.operation.pin.hasExplicitWakeDateContracts,
              let healthSubfolder = settingsSnapshot.healthSubfolder else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        try settingsSnapshot.validatedSleepCaptureContext().requireShippedProfile()
        let paths = materialized.operation.artifacts.map(\.artifact.relativePath)
            + (materialized.dataDictionary.map { [$0.relativePath] } ?? [])
            + materialized.providerSidecars.map(\.relativePath)
            + materialized.individualEntries.map(\.relativePath)
        try ExportPathPlanner.validatePortableArtifactPaths(paths)
        guard Set(paths).count == paths.count else { throw AppleExactDestinationError.unsafeRelativePath }
        let prefix = healthSubfolder.isEmpty ? "" : healthSubfolder + "/"
        guard paths.allSatisfy({ $0.hasPrefix(prefix) && $0.count > prefix.count }) else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        let archivePath = [healthSubfolder, Self.archiveFilename(startDate: startDate, endDate: endDate,
            timeZone: context.timeZone)].filter { !$0.isEmpty }.joined(separator: "/")
        try ExportPathPlanner.validatePortableArtifactPaths([archivePath] + materialized.dailyNotes.map(\.relativePath))
        var files: [RenderedHealthDataArchiveEntryFile] = []
        func append(path: String, artifact: ExportArtifactFile) throws {
            try artifact.validateIntegrity()
            files.append(.init(date: startDate, archivePath: String(path.dropFirst(prefix.count)),
                order: files.count, url: artifact.url, acceptedArtifact: artifact))
        }
        func append(path: String, mediaType: String, bytes: Data) throws {
            let artifact = try ExportArtifactIO.renderTemporary(in: temporary, prefix: "accepted", mediaType: mediaType) {
                try $0.write(bytes)
            }
            try append(path: path, artifact: artifact)
        }
        for planned in materialized.operation.artifacts {
            switch planned.artifact.content {
            case .inline(let data):
                try append(path: planned.artifact.relativePath, mediaType: planned.artifact.mediaType, bytes: data)
            case .file(let file): try append(path: planned.artifact.relativePath, artifact: file)
            }
        }
        if let dictionary = materialized.dataDictionary {
            try append(path: dictionary.relativePath, mediaType: dictionary.mediaType, bytes: dictionary.data)
        }
        for file in materialized.providerSidecars { try append(path: file.relativePath, artifact: file.artifact) }
        for file in materialized.individualEntries { try append(path: file.relativePath, artifact: file.artifact) }
        return (archivePath, healthSubfolder, files)
    }

    /// Build a temporary ZIP without opening or writing the selected vault.
    /// Durable receivers retain these exact bytes before their first commit.
    func materializeHealthDataRangeArchive(
        _ materialized: AppleLooseDailyRangeMaterialization,
        settingsSnapshot: ExportSettingsSnapshot, startDate: Date, endDate: Date
    ) async throws -> AppleLooseDailyArchiveMaterialization {
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("healthmd-wake-zip-\(UUID())")
        defer { try? FileManager.default.removeItem(at: temporary) }
        let inputs = try healthDataRangeArchiveInputs(materialized, settingsSnapshot: settingsSnapshot,
            startDate: startDate, endDate: endDate, temporary: temporary)
        guard !inputs.files.isEmpty else { throw AppleLooseDailyExportPlannerError.rustPlanningFailed }
        let archiveURL = temporary.appendingPathComponent("accepted.zip")
        let writer = try ZipArchiveWriter.begin(to: archiveURL, workingDirectoryURL: temporary)
        do {
            for file in inputs.files {
                try Task.checkCancellation()
                guard let artifact = file.acceptedArtifact else { throw CocoaError(.fileReadCorruptFile) }
                try await Self.performArchiveIO { try writer.append(path: file.archivePath, artifact: artifact) }
            }
            try Task.checkCancellation()
            try await Self.performArchiveIO { try writer.finish() }
            let attributes = try FileManager.default.attributesOfItem(atPath: archiveURL.path)
            guard let size = attributes[.size] as? NSNumber else { throw CocoaError(.fileReadCorruptFile) }
            let artifact = try ExportArtifactIO.renderTemporary(prefix: "healthmd-accepted-archive", mediaType: "application/zip") { sink in
                try ExportArtifactIO.forEachFileChunk(at: archiveURL, expectedByteCount: size.uint64Value) { try sink.write($0) }
            }
            return AppleLooseDailyArchiveMaterialization(relativePath: inputs.relativePath, artifact: artifact)
        } catch {
            try? await Self.performArchiveIO { writer.abandon() }
            throw error
        }
    }

    /// Package the already qualified daily/range/dictionary/provider files. No
    /// health values enter the historical archive renderer on this path.
    func commitHealthDataRangeArchive(
        _ materialized: AppleLooseDailyRangeMaterialization,
        destination: AppleLooseDailyRangeDestination,
        settingsSnapshot: ExportSettingsSnapshot,
        startDate: Date,
        endDate: Date
    ) async throws -> AppleLooseDailyArchiveWriteResult? {
        guard destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        guard bookmarkResolver.startAccessing(destination.rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(destination.rootURL) }
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("healthmd-wake-zip-\(UUID())")
        defer { try? FileManager.default.removeItem(at: temporary) }
        let inputs = try healthDataRangeArchiveInputs(materialized, settingsSnapshot: settingsSnapshot,
            startDate: startDate, endDate: endDate, temporary: temporary)
        try preflightExportArtifactPaths([inputs.relativePath] + materialized.dailyNotes.map(\.relativePath))
        try preflightDailyNotes(materialized.dailyNotes, operation: materialized.operation, destination: destination)
        // These flags only tell the packager that the supplied files already
        // contain every selected output, including summary-only and dictionary.
        let packaging = settingsSnapshot.makeAdvancedExportSettings()
        packaging.generateRangeSummary = false
        packaging.historicalCalendarRollupPeriods = []
        packaging.summaryOnlyExport = false
        packaging.includeDataDictionary = false
        guard let archive = try await exportArchive(fromRenderedFiles: inputs.files, settings: packaging,
            startDate: startDate, endDate: endDate, healthSubfolder: inputs.healthSubfolder,
            acceptedDestination: destination) else { return nil }
        let notes = try await commitDailyNotes(materialized.dailyNotes, destination: destination)
        return AppleLooseDailyArchiveWriteResult(fileURL: archive, notes: notes)
    }

    /// Prepare a scoped daily-note patch without reading or changing the user's
    /// destination. These transient formats never become additional output files.
    func prepareWakeDateDailyNote(_ healthData: HealthData, settingsSnapshot: ExportSettingsSnapshot,
        operationIdentity: AppleExportOperationIdentity? = nil) async throws
        -> DailyNoteInjector.PreparedContent {
        let captured = try settingsSnapshot.validatedSleepCaptureContext()
        let path = ExportPathPlanner.dailyNoteRelativePath(settings: settingsSnapshot.makeAdvancedExportSettings().dailyNoteInjection,
            date: healthData.date, timeZone: captured.timeZone)
        _ = try ExportPathPlanner.canonicalPortablePathKey(path)
        var rendering = settingsSnapshot.forDailyArtifactPreview()
        rendering.exportFormats = [.json, .markdown, .obsidianBases]
        rendering.includeMetadata = true
        rendering.groupByCategory = true
        rendering.formatCustomization.markdownTemplate.style = .standard
        rendering.archiveExportFiles = false
        rendering.summaryOnlyExport = false
        rendering.dailyNoteInjection.enabled = false
        rendering.dailyNoteInjection.dailyNotesOnly = false
        rendering.individualTracking.globalEnabled = false
        rendering.includeDataDictionary = false
        rendering.filenameFormat = "{date}"
        rendering.folderStructure = ""
        rendering.healthSubfolder = ""
        rendering.organizeFormatsIntoFolders = false
        rendering.formatCustomization.frontmatterConfig.keyStyle = .snakeCase
        rendering.formatCustomization.frontmatterConfig.customFields = [:]
        rendering.formatCustomization.frontmatterConfig.placeholderFields = []
        // Daily notes contain selected summaries and optional presentation
        // sections. They never acquire a hidden canonical source archive.
        rendering.detailPolicy = settingsSnapshot.dailyNoteInjection.injectMarkdownSections
            && settingsSnapshot.detailPolicy.includesSelectedTimeSeries ? .detailedTimeSeries : .summary
        for index in rendering.formatCustomization.frontmatterConfig.fields.indices {
            rendering.formatCustomization.frontmatterConfig.fields[index].isEnabled = true
        }
        guard let planned = try await materializeHealthDataRange([healthData], settingsSnapshot: rendering,
            operationSurface: .localVaultRangeWithoutSideEffects, operationIdentity: operationIdentity,
            includeDataDictionary: false) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        return try await DailyNoteInjector.prepareWakeDateContent(healthData: healthData, operation: planned.operation,
            settingsSnapshot: settingsSnapshot)
    }

    func materializeIndividualEntries(_ healthData: HealthData, settingsSnapshot: ExportSettingsSnapshot) throws
        -> (files: [AppleLooseDailyIndividualEntry], partialFailures: [ExportPartialFailure]) {
        let context = try settingsSnapshot.validatedSleepCaptureContext()
        guard context.sleepDayAttribution == .morningEnds,
              healthData.timeContext.sleepDayAttribution == .morningEnds,
              healthData.timeContext.calendarTimeZoneIdentifier == context.calendarTimeZoneIdentifier else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        let settings = settingsSnapshot.makeAdvancedExportSettings()
        guard settings.writesIndividualEntryFiles else { return ([], []) }
        let samples = individualExporter.extractIndividualSamples(from: healthData, settings: settings.individualTracking)
        let gaps = healthData.healthKitRecordArchive == nil ? [] : individualExporter.coverageGaps(
            emittedSamples: samples, from: healthData, settings: settings.individualTracking, metricSelection: settings.metricSelection)
        let failures = gaps.isEmpty ? [] : [coverageGapFailure(gaps: gaps, for: healthData)]
        let virtualRoot = URL(fileURLWithPath: "/__healthmd_individual_materialization__", isDirectory: true)
        let base = individualEntriesBaseFolderURL(vaultURL: virtualRoot, healthSubfolder: settingsSnapshot.healthSubfolder,
            date: healthData.date, settings: settings)
        let staging = FileManager.default.temporaryDirectory.appendingPathComponent("healthmd-individual-\(UUID())")
        var files: [AppleLooseDailyIndividualEntry] = []
        do {
            _ = try individualExporter.planIndividualEntries(samples: samples, to: base,
                settings: settings.individualTracking, formatSettings: settings.formatCustomization,
                calendarTimeZone: context.timeZone) { url, content, mediaType in
                let root = virtualRoot.standardizedFileURL.path + "/"
                let path = url.standardizedFileURL.path
                guard path.hasPrefix(root) else { throw AppleExactDestinationError.unsafeRelativePath }
                let relative = String(path.dropFirst(root.count))
                try ExportPathPlanner.validatePortableArtifactPaths([relative])
                let artifact = try ExportArtifactIO.renderTemporary(in: staging, prefix: "individual", mediaType: mediaType) {
                    try $0.write(Data(content.utf8))
                }
                files.append(.init(relativePath: relative, artifact: artifact))
            }
            try ExportPathPlanner.validatePortableArtifactPaths(files.map(\.relativePath))
            return (files, failures)
        } catch { try? FileManager.default.removeItem(at: staging); throw error }
    }

    /// Read a preview under the same captured root identity as the local writer.
    /// No directories or files are created; symlinks, rebounds and oversized notes reject.
    func readDailyNoteForPreview(relativePath: String, destination: AppleLooseDailyRangeDestination) throws -> String? {
        _ = try ExportPathPlanner.canonicalPortablePathKey(relativePath)
        guard destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        guard bookmarkResolver.startAccessing(destination.rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(destination.rootURL) }
        if fileSystem is SystemFileSystem {
            guard let binding = destination.binding else { throw AppleExactDestinationError.destinationUnavailable }
            guard let bytes = try SecureExactArtifactIO.read(rootURL: destination.rootURL, relativePath: relativePath,
                binding: binding, maximumByteCount: 8 * 1024 * 1024) else { return nil }
            guard let content = String(data: bytes, encoding: .utf8) else { throw CocoaError(.fileReadInapplicableStringEncoding) }
            return content
        }
        let target = ExportPathPlanner.appendingRelativePath(relativePath, to: destination.rootURL, isDirectory: false)
        guard fileSystem.fileExists(atPath: target.path) else { return nil }
        let content = try fileSystem.contentsOfFile(at: target)
        guard content.utf8.count <= 8 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
        return content
    }

    /// Freeze the final note bytes before publishing any companion artifact.
    /// A retained write can replay without a renderer or a fresh source capture.
    func prepareDurableDailyNote(_ note: DailyNoteInjector.PreparedContent,
        destination: AppleLooseDailyRangeDestination) throws -> DailyNoteInjector.DurableWrite {
        guard fileSystem is SystemFileSystem, let binding = destination.binding else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        guard destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        guard bookmarkResolver.startAccessing(destination.rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(destination.rootURL) }
        let existingData = try SecureExactArtifactIO.read(rootURL: destination.rootURL, relativePath: note.relativePath,
            binding: binding, maximumByteCount: 8 * 1024 * 1024)
        let existing = try existingData.map { bytes in
            guard let text = String(data: bytes, encoding: .utf8) else { throw CocoaError(.fileReadInapplicableStringEncoding) }
            return text
        }
        let content = existing == nil && !DailyNoteInjector.createsMissingNote(note) ? nil
            : try Data(DailyNoteInjector.mergePrepared(note, existing: existing ?? "").utf8)
        return DailyNoteInjector.DurableWrite(version: 1, ownerDate: note.ownerDate, relativePath: note.relativePath,
            identity: note.identity, pin: note.pin, destinationBinding: binding,
            beforeSHA256: existingData.map(NativeExportArtifact.sha256),
            contentSHA256: content.map(NativeExportArtifact.sha256), content: content)
    }

    enum DurableDailyNoteInspection { case ready, exact, skipped }

    func inspectDurableDailyNote(_ write: DailyNoteInjector.DurableWrite,
        pin: AppleExportEnginePin, identity: AppleExportOperationIdentity,
        injectionSettings: DailyNoteInjectionSnapshot, allowedOwnerDates: Set<String>,
        destination: AppleLooseDailyRangeDestination) throws -> DurableDailyNoteInspection {
        guard fileSystem is SystemFileSystem, let binding = destination.binding,
              destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        try DailyNoteInjector.validateDurableWrite(write, pin: pin, identity: identity,
            settings: injectionSettings, binding: binding, allowedOwnerDates: allowedOwnerDates)
        guard bookmarkResolver.startAccessing(destination.rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(destination.rootURL) }
        guard try productionDestinationBinding(for: destination.rootURL) == binding else { throw ExportError.destinationChanged }
        guard let data = write.content else { return .skipped }
        let current = try SecureExactArtifactIO.read(rootURL: destination.rootURL, relativePath: write.relativePath,
            binding: binding, maximumByteCount: 8 * 1024 * 1024)
        if current == data { return .exact }
        guard current.map(NativeExportArtifact.sha256) == write.beforeSHA256 else { throw ExportError.destinationChanged }
        return .ready
    }

    /// Commit only against the captured predecessor or verify an already-installed result.
    /// Personal edits after preparation or after an unacknowledged commit reject unchanged.
    func commitDurableDailyNote(_ write: DailyNoteInjector.DurableWrite,
        pin: AppleExportEnginePin, identity: AppleExportOperationIdentity,
        injectionSettings: DailyNoteInjectionSnapshot, allowedOwnerDates: Set<String>,
        destination: AppleLooseDailyRangeDestination
    ) throws -> DailyNoteInjector.InjectionResult {
        guard fileSystem is SystemFileSystem, let binding = destination.binding,
              destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        try DailyNoteInjector.validateDurableWrite(write, pin: pin, identity: identity,
            settings: injectionSettings, binding: binding, allowedOwnerDates: allowedOwnerDates)
        guard bookmarkResolver.startAccessing(destination.rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(destination.rootURL) }
        guard try productionDestinationBinding(for: destination.rootURL) == binding else { throw ExportError.destinationChanged }
        guard let data = write.content else { return .skipped(reason: "Daily note was missing when the operation was prepared") }
        let target = ExportPathPlanner.appendingRelativePath(write.relativePath, to: destination.rootURL, isDirectory: false)
        #if DEBUG
        let beforeHook = productionDestinationWillCommitForTesting
        let afterHook = productionDestinationDidValidateForTesting
        #else
        let beforeHook: (@Sendable () throws -> Void)? = nil
        let afterHook: (@Sendable () throws -> Void)? = nil
        #endif
        return try fileCoordinator.coordinateWriting(at: target, intent: .replace,
            cancellationCheck: { try Task.checkCancellation() }) { coordinated in
            let root = try SecureExactArtifactIO.coordinatedRootURL(for: coordinated,
                rootURL: destination.rootURL, relativePath: write.relativePath, binding: binding)
            let current = try SecureExactArtifactIO.read(rootURL: root, relativePath: write.relativePath,
                binding: binding, maximumByteCount: 8 * 1024 * 1024)
            if current == data { return .updated(path: write.relativePath) }
            let checkPredecessor: @Sendable () throws -> Void = {
                let bytes = try SecureExactArtifactIO.read(rootURL: root, relativePath: write.relativePath,
                    binding: binding, maximumByteCount: 8 * 1024 * 1024)
                guard bytes.map(NativeExportArtifact.sha256) == write.beforeSHA256 else { throw ExportError.destinationChanged }
            }
            try checkPredecessor()
            try SecureExactArtifactIO.overwrite(rootURL: root, relativePath: write.relativePath, data: data,
                binding: binding, beforeCommit: { try beforeHook?(); try checkPredecessor() },
                afterValidationBeforeRename: { try afterHook?(); try checkPredecessor() },
                cancellationCheck: { try Task.checkCancellation() })
            return .updated(path: write.relativePath)
        }
    }

    func freezeHealthDataRangeDestination() throws -> AppleLooseDailyRangeDestination {
        guard destinationState == .available, let rootURL = vaultURL else { throw unavailableExportError }
        guard bookmarkResolver.startAccessing(rootURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(rootURL) }
        return AppleLooseDailyRangeDestination(rootURL: rootURL, binding: try productionDestinationBinding(for: rootURL))
    }

    /// Plans a complete simple-summary range under one identity and commits only after every byte
    /// has been materialized. `nil` means the frozen operation is intentionally legacy.
    func exportHealthDataRange(
        _ healthData: [HealthData],
        settingsSnapshot: ExportSettingsSnapshot,
        operationSurface: AppleExportOperationSurface,
        dailyOutputOwnerDates: Set<String>? = nil,
        requestedRange: HealthRollupRangeRequest? = nil,
        operationIdentity: AppleExportOperationIdentity? = nil,
        writeDataDictionary shouldWriteDataDictionary: Bool = true
    ) async throws -> AppleLooseDailyRangeWriteResult? {
        guard !healthData.isEmpty else {
            return AppleLooseDailyRangeWriteResult(dailyFileCount: 0, rollupFileCount: 0)
        }
        let destination = try freezeHealthDataRangeDestination()
        guard let materialized = try await materializeHealthDataRange(
            healthData,
            settingsSnapshot: settingsSnapshot,
            operationSurface: operationSurface,
            dailyOutputOwnerDates: dailyOutputOwnerDates,
            requestedRange: requestedRange,
            operationIdentity: operationIdentity,
            includeDataDictionary: shouldWriteDataDictionary
        ) else { return nil }

        return try await commitHealthDataRangeMaterialization(materialized, destination: destination, writeMode: settingsSnapshot.writeMode)
    }

    /// Validate the complete retained plan again before the first destination effect.
    func commitHealthDataRangeMaterialization(
        _ materialized: AppleLooseDailyRangeMaterialization,
        destination: AppleLooseDailyRangeDestination,
        writeMode: WriteMode = .overwrite
    ) async throws -> AppleLooseDailyRangeWriteResult {
        guard destinationState == .available, let currentURL = vaultURL else { throw unavailableExportError }
        guard currentURL.standardizedFileURL == destination.rootURL.standardizedFileURL else {
            throw ExportError.destinationChanged
        }
        let vaultURL = destination.rootURL
        guard materialized.dailyNotes.allSatisfy({ $0.pin == materialized.operation.pin && $0.identity == materialized.operation.identity }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        for planned in materialized.operation.artifacts {
            switch planned.artifact.content {
            case .inline(let data):
                guard String(data: data, encoding: .utf8) != nil else {
                    throw CocoaError(.fileWriteInapplicableStringEncoding)
                }
            case .file(let file):
                try file.validateIntegrity()
            }
        }
        let allPaths = materialized.operation.artifacts.map(\.artifact.relativePath)
            + (materialized.dataDictionary.map { [$0.relativePath] } ?? [])
            + materialized.providerSidecars.map(\.relativePath)
            + materialized.individualEntries.map(\.relativePath)
            + materialized.dailyNotes.map(\.relativePath)
        guard Set(allPaths).count == allPaths.count else { throw AppleExactDestinationError.unsafeRelativePath }
        try preflightExportArtifactPaths(allPaths)
        let providerRequests = try materialized.providerSidecars.map { file in
            guard file.artifact.descriptor.mediaType == "application/json" else {
                throw CocoaError(.fileReadCorruptFile)
            }
            try file.artifact.validateIntegrity()
            let url = ExportPathPlanner.appendingRelativePath(file.relativePath, to: vaultURL, isDirectory: false)
            return AggregateFileWriteRequest(fileURL: url, filename: url.lastPathComponent,
                artifact: file.artifact, behavior: .overwrite)
        }
        let individualRequests = try materialized.individualEntries.map { file in
            guard ["text/markdown", "application/json"].contains(file.artifact.descriptor.mediaType) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            try file.artifact.validateIntegrity()
            let url = ExportPathPlanner.appendingRelativePath(file.relativePath, to: vaultURL, isDirectory: false)
            return AggregateFileWriteRequest(fileURL: url, filename: url.lastPathComponent,
                artifact: file.artifact, behavior: writeMode == .append ? .append : writeMode == .update ? .mergeMarkdown : .overwrite)
        }

        let dictionaryRequest = try materialized.dataDictionary.map { file in
            guard let content = String(data: file.data, encoding: .utf8) else {
                throw CocoaError(.fileWriteInapplicableStringEncoding)
            }
            let fileURL = ExportPathPlanner.appendingRelativePath(
                file.relativePath,
                to: vaultURL,
                isDirectory: false
            )
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: fileURL.lastPathComponent,
                newContent: content,
                behavior: .overwrite
            )
        }
        let aggregateRequests: [(AppleLooseDailyPlannedArtifact, AggregateFileWriteRequest)] =
            try materialized.operation.artifacts.map { planned in
                let fileURL = ExportPathPlanner.appendingRelativePath(
                    planned.artifact.relativePath,
                    to: vaultURL,
                    isDirectory: false
                )
                return (planned, try Self.plannedArtifactWriteRequest(planned.artifact, fileURL: fileURL, writeMode: writeMode, format: planned.format))
            }

        let destinationBinding = destination.binding
        let barrier = ExportCommitBarrier()
        try await barrier.transition(to: .materialized)
        guard bookmarkResolver.startAccessing(vaultURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(vaultURL) }
        guard self.vaultURL?.standardizedFileURL == vaultURL.standardizedFileURL,
              try productionDestinationBinding(for: vaultURL) == destinationBinding else {
            throw ExportError.destinationChanged
        }
        try preflightDailyNotes(materialized.dailyNotes, operation: materialized.operation, destination: destination)
        do {
            try await barrier.transition(to: .committing)
            if let dictionaryRequest, let dictionary = materialized.dataDictionary {
                _ = try await aggregateFileWriter.write(secureRequest(
                    dictionaryRequest,
                    rootURL: vaultURL,
                    relativePath: dictionary.relativePath,
                    binding: destinationBinding
                ))
            }
            var writtenFiles: [WrittenAggregateFile] = []
            for (planned, request) in aggregateRequests {
                let outcome = try await aggregateFileWriter.write(secureRequest(
                    request,
                    rootURL: vaultURL,
                    relativePath: planned.artifact.relativePath,
                    binding: destinationBinding
                ))
                writtenFiles.append(WrittenAggregateFile(
                    fileURL: outcome.fileURL,
                    filename: outcome.filename,
                    relativePath: planned.artifact.relativePath,
                    format: planned.format
                ))
            }
            for (file, request) in zip(materialized.providerSidecars, providerRequests) {
                _ = try await aggregateFileWriter.write(secureRequest(request,
                    rootURL: vaultURL, relativePath: file.relativePath, binding: destinationBinding))
            }
            for (file, request) in zip(materialized.individualEntries, individualRequests) {
                _ = try await aggregateFileWriter.write(secureRequest(request,
                    rootURL: vaultURL, relativePath: file.relativePath, binding: destinationBinding))
            }
            let noteResult = try await commitDailyNotes(materialized.dailyNotes, destination: destination)
            let updatedNoteDates = noteResult.dailyNoteUpdatedDates
            let skippedNoteDates = noteResult.dailyNoteSkippedDates
            try await barrier.transition(to: .completed)
            lastExportStatus = materialized.dailyNotes.isEmpty
                ? "Exported \(writtenFiles.count) files"
                : "Updated \(updatedNoteDates.count) daily notes"
            if let previewFile = preferredPresentationFile(in: writtenFiles) {
                recordExportPresentationTarget(
                    fileURL: previewFile.fileURL,
                    securityScopedRootURL: vaultURL
                )
            }
            else if let note = materialized.dailyNotes.first(where: { updatedNoteDates.contains($0.ownerDate) }) {
                recordExportPresentationTarget(fileURL: ExportPathPlanner.appendingRelativePath(note.relativePath,
                    to: vaultURL, isDirectory: false), securityScopedRootURL: vaultURL)
            }
            return AppleLooseDailyRangeWriteResult(dailyFileCount: materialized.result.dailyFileCount,
                rollupFileCount: materialized.result.rollupFileCount, dataDictionaryFileCount: materialized.result.dataDictionaryFileCount,
                providerSidecarFileCount: materialized.result.providerSidecarFileCount,
                individualEntryFileCount: materialized.result.individualEntryFileCount,
                dailyNoteUpdatedDates: updatedNoteDates, dailyNoteSkippedDates: skippedNoteDates)
        } catch {
            try? await barrier.transition(to: .failed)
            throw error
        }
    }

    /// Validate every note before any companion is published; re-read under coordination at commit.
    private func preflightDailyNotes(_ notes: [DailyNoteInjector.PreparedContent],
        operation: AppleLooseDailyPlannedOperation, destination: AppleLooseDailyRangeDestination) throws {
        try Task.checkCancellation()
        guard notes.allSatisfy({ $0.pin == operation.pin && $0.identity == operation.identity }) else {
            throw AppleLooseDailyExportPlannerError.rustPlanningFailed
        }
        for note in notes {
            let existing = try readDailyNoteForPreview(relativePath: note.relativePath, destination: destination)
            if existing == nil && !DailyNoteInjector.createsMissingNote(note) { continue }
            _ = try DailyNoteInjector.mergePrepared(note, existing: existing ?? "")
        }
    }

    private func commitDailyNotes(_ notes: [DailyNoteInjector.PreparedContent],
        destination: AppleLooseDailyRangeDestination) async throws -> AppleLooseDailyRangeWriteResult {
        var updated: [Date] = []
        var skipped: [Date] = []
        #if DEBUG
        let beforeCommit = productionDestinationWillCommitForTesting
        let afterValidation = productionDestinationDidValidateForTesting
        #else
        let beforeCommit: (@Sendable () throws -> Void)? = nil
        let afterValidation: (@Sendable () throws -> Void)? = nil
        #endif
        for note in notes {
            try Task.checkCancellation()
            guard destinationState == .available, vaultURL?.standardizedFileURL == destination.rootURL.standardizedFileURL else {
                throw ExportError.destinationChanged
            }
            func commitNote() throws -> DailyNoteInjector.InjectionResult {
                if fileSystem is SystemFileSystem {
                    let retained = try prepareDurableDailyNote(note, destination: destination)
                    return try commitDurableDailyNote(retained, pin: note.pin, identity: note.identity,
                        injectionSettings: DailyNoteInjector.capturedSettings(note),
                        allowedOwnerDates: [HealthKitDailyOwnershipMetadata.ownerDate(for: note.ownerDate,
                            calendarTimeZoneIdentifier: note.pin.calendarTimeZoneIdentifier)], destination: destination)
                }
                return DailyNoteInjector.injectPrepared(note, into: destination.rootURL, fileSystem: fileSystem,
                    fileCoordinator: fileCoordinator, destinationBinding: destination.binding,
                    beforeCommit: beforeCommit, afterValidationBeforeRename: afterValidation)
            }
            #if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON
            let outcome = try await DailyNoteInjector.compareSyntheticScopedWrite(commitNote)
            #else
            let outcome = try commitNote()
            #endif
            switch outcome {
            case .updated: updated.append(note.ownerDate)
            case .skipped: skipped.append(note.ownerDate)
            case .failed(let error): throw error
            }
        }
        return AppleLooseDailyRangeWriteResult(dailyFileCount: 0, rollupFileCount: 0,
            dailyNoteUpdatedDates: updated, dailyNoteSkippedDates: skipped)
    }

    /// Captures the exact selected-root identity used by durable connected finalization.
    func exactDestinationBinding() throws -> AppleVaultDestinationBinding {
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }
        return try Self.destinationBinding(for: vaultURL)
    }

    func inspectExactUTF8Artifact(
        relativePath: String,
        expectedData: Data,
        binding: AppleVaultDestinationBinding,
        writeMode: WriteMode = .overwrite
    ) async throws -> AppleExactDestinationState {
        guard let vaultURL else { throw AppleExactDestinationError.destinationUnavailable }
        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }
        let fileURL = try exactDestinationURL(
            relativePath: relativePath,
            binding: binding,
            vaultURL: vaultURL
        )
        do {
            return try await aggregateFileWriter.inspectExactArtifact(
                rootURL: vaultURL,
                relativePath: relativePath,
                expectedData: expectedData,
                binding: binding,
                fallbackFileURL: fileURL,
                behavior: writeMode == .append ? .append : writeMode == .update ? .mergeMarkdown : .overwrite
            )
        } catch let error as AppleExactDestinationError {
            throw error
        } catch {
            throw AppleExactDestinationError.destinationUnavailable
        }
    }

    func overwriteExactUTF8Artifact(relativePath: String, data: Data, binding: AppleVaultDestinationBinding, writeMode: WriteMode = .overwrite) async throws {
        try await overwriteExactArtifact(relativePath: relativePath, data: data, binding: binding, binary: false, writeMode: writeMode)
    }

    func overwriteExactBinaryArtifact(relativePath: String, data: Data, binding: AppleVaultDestinationBinding) async throws {
        try await overwriteExactArtifact(relativePath: relativePath, data: data, binding: binding, binary: true)
    }

    private func overwriteExactArtifact(relativePath: String, data: Data,
        binding: AppleVaultDestinationBinding, binary: Bool, writeMode: WriteMode = .overwrite) async throws {
        guard let vaultURL else { throw AppleExactDestinationError.destinationUnavailable }
        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw AppleExactDestinationError.destinationUnavailable
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }
        let fileURL = try exactDestinationURL(
            relativePath: relativePath,
            binding: binding,
            vaultURL: vaultURL
        )
        let request: AggregateFileWriteRequest
        if binary {
            let artifact = try ExportArtifactIO.renderTemporary(prefix: "healthmd-exact-binary", mediaType: "application/octet-stream") {
                try $0.write(data)
            }
            request = AggregateFileWriteRequest(fileURL: fileURL, filename: fileURL.lastPathComponent,
                artifact: artifact, behavior: .overwrite)
        } else {
            guard let content = String(data: data, encoding: .utf8) else { throw AppleExactDestinationError.invalidUTF8 }
            request = AggregateFileWriteRequest(fileURL: fileURL, filename: fileURL.lastPathComponent,
                newContent: content, behavior: writeMode == .append ? .append : writeMode == .update ? .mergeMarkdown : .overwrite)
        }
        #if DEBUG
        let beforeCommit = exactDestinationWillCommitForTesting
        #else
        let beforeCommit: (@Sendable () throws -> Void)? = nil
        #endif
        do {
            try await aggregateFileWriter.overwriteExactArtifact(
                rootURL: vaultURL,
                relativePath: relativePath,
                data: data,
                binding: binding,
                fallbackRequest: request,
                beforeCommit: beforeCommit
            )
        } catch let error as AppleExactDestinationError {
            throw error
        } catch {
            throw AppleExactDestinationError.destinationUnavailable
        }
    }

    private func exactDestinationURL(
        relativePath: String,
        binding: AppleVaultDestinationBinding,
        vaultURL: URL
    ) throws -> URL {
        guard try Self.destinationBinding(for: vaultURL) == binding else {
            throw AppleExactDestinationError.destinationRebound
        }
        let components = relativePath.split(separator: "/", omittingEmptySubsequences: false)
        guard !relativePath.isEmpty,
              !relativePath.hasPrefix("/"),
              !relativePath.contains("\\"),
              !relativePath.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              !components.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        let fileURL = ExportPathPlanner.appendingRelativePath(
            relativePath,
            to: vaultURL,
            isDirectory: false
        )
        let standardizedRoot = vaultURL.standardizedFileURL.path
        let standardizedCandidate = fileURL.standardizedFileURL.path
        let standardizedPrefix = standardizedRoot.hasSuffix("/")
            ? standardizedRoot
            : standardizedRoot + "/"
        let resolvedCandidate = binding.resolvedPath + "/" + relativePath
        let resolvedPrefix = binding.resolvedPath.hasSuffix("/")
            ? binding.resolvedPath
            : binding.resolvedPath + "/"
        guard standardizedCandidate.hasPrefix(standardizedPrefix),
              resolvedCandidate.hasPrefix(resolvedPrefix) else {
            throw AppleExactDestinationError.unsafeRelativePath
        }
        return fileURL
    }

    private static func destinationBinding(for url: URL) throws -> AppleVaultDestinationBinding {
        let standardizedURL = url.standardizedFileURL
        guard let resolvedPointer = Darwin.realpath(standardizedURL.path, nil) else {
            throw AppleExactDestinationError.destinationRebound
        }
        defer { Darwin.free(resolvedPointer) }
        let resolvedPath = String(cString: resolvedPointer)
        var linkMetadata = stat()
        var resolvedMetadata = stat()
        guard Darwin.lstat(standardizedURL.path, &linkMetadata) == 0,
              linkMetadata.st_mode & S_IFMT == S_IFDIR,
              Darwin.lstat(resolvedPath, &resolvedMetadata) == 0,
              resolvedMetadata.st_mode & S_IFMT == S_IFDIR,
              linkMetadata.st_dev == resolvedMetadata.st_dev,
              linkMetadata.st_ino == resolvedMetadata.st_ino else {
            throw AppleExactDestinationError.destinationRebound
        }
        return AppleVaultDestinationBinding(
            standardizedPath: standardizedURL.path,
            resolvedPath: resolvedPath,
            deviceID: UInt64(resolvedMetadata.st_dev),
            inode: UInt64(resolvedMetadata.st_ino)
        )
    }

    private func prepareHealthDataOutputDestination(
        date: Date,
        vaultURL: URL,
        healthSubfolder: String,
        settings: AdvancedExportSettings
    ) throws {
        try preflightExportDestinations(
            settings: settings,
            healthSubfolder: healthSubfolder,
            dates: [date],
            rollupDates: []
        )
    }

    private func completeHealthDataOutputWrite(
        _ healthData: HealthData,
        date: Date,
        vaultURL: URL,
        healthSubfolder: String,
        settings: AdvancedExportSettings,
        writtenFiles: [WrittenAggregateFile],
        dataDictionaryFileCount: Int = 0,
        leadingAction: String,
        destinationBinding: AppleVaultDestinationBinding?
    ) throws -> DailyExportWriteResult {
        var individualEntriesCount = 0
        var individualEntryCoverageGaps: [ExportPartialFailure] = []
        if settings.writesIndividualEntryFiles {
            let result = try exportIndividualEntries(
                from: healthData,
                to: individualEntriesBaseFolderURL(
                    vaultURL: vaultURL,
                    healthSubfolder: healthSubfolder,
                    date: date,
                    settings: settings
                ),
                settings: settings
            )
            individualEntriesCount = result.fileCount
            individualEntryCoverageGaps = result.coverageGapFailures
        }

        #if DEBUG
        let productionBeforeCommit = productionDestinationWillCommitForTesting
        let productionAfterValidation = productionDestinationDidValidateForTesting
        #else
        let productionBeforeCommit: (@Sendable () throws -> Void)? = nil
        let productionAfterValidation: (@Sendable () throws -> Void)? = nil
        #endif
        let dailyNoteResult: DailyNoteInjector.InjectionResult? = settings.dailyNoteInjection.enabled
            ? DailyNoteInjector.inject(
                healthData: healthData,
                into: vaultURL,
                settings: settings.dailyNoteInjection,
                customization: settings.formatCustomization,
                metricSelection: settings.metricSelection,
                calendarTimeZone: settings.exportTimeZoneOverride ?? .current,
                fileSystem: fileSystem,
                fileCoordinator: fileCoordinator,
                destinationBinding: destinationBinding,
                beforeCommit: productionBeforeCommit,
                afterValidationBeforeRename: productionAfterValidation
            )
            : nil

        if settings.dailyNotesOnlyModeEnabled {
            switch dailyNoteResult {
            case .updated(let path):
                lastExportStatus = "Updated daily note \(path)"
            case .failed(let error):
                lastExportStatus = "Daily note update failed: \(error.localizedDescription)"
            case .skipped(let reason):
                lastExportStatus = "Daily note skipped: \(reason)"
            case .none:
                lastExportStatus = "Daily note update was not performed"
            }
        } else {
            var statusMessage: String
            if writtenFiles.isEmpty && settings.archiveModeEnabled {
                statusMessage = "Prepared files for ZIP archive"
            } else {
                statusMessage = "\(leadingAction) \(statusPathSummary(for: writtenFiles))"
            }
            if individualEntriesCount > 0 {
                statusMessage += " + \(individualEntriesCount) individual entr\(individualEntriesCount == 1 ? "y" : "ies")"
            }
            switch dailyNoteResult {
            case .updated(let path):
                statusMessage += " · injected into \(path)"
            case .failed(let error):
                statusMessage += " · daily note injection failed: \(error.localizedDescription)"
            case .skipped(let reason) where reason.contains("not found"):
                statusMessage += " · daily note not found (skipped)"
            case .skipped, .none:
                break
            }
            lastExportStatus = statusMessage
        }

        if settings.dailyNotesOnlyModeEnabled {
            if case .updated = dailyNoteResult {
                recordExportPresentationTarget(
                    fileURL: ExportPathPlanner.dailyNoteURL(
                        vaultURL: vaultURL,
                        settings: settings.dailyNoteInjection,
                        date: date,
                        timeZone: settings.exportTimeZoneOverride ?? .current
                    ),
                    securityScopedRootURL: vaultURL
                )
            }
        } else if let previewFile = preferredPresentationFile(in: writtenFiles) {
            recordExportPresentationTarget(
                fileURL: previewFile.fileURL,
                securityScopedRootURL: vaultURL
            )
        }

        return DailyExportWriteResult(
            aggregateFileCount: writtenFiles.count,
            individualEntryFileCount: individualEntriesCount,
            dataDictionaryFileCount: dataDictionaryFileCount,
            individualEntryCoverageGaps: individualEntryCoverageGaps,
            dailyNoteResult: dailyNoteResult
        )
    }

    private func writeHealthDataOutputs(
        _ healthData: HealthData,
        date: Date,
        vaultURL: URL,
        healthSubfolder: String,
        settings: AdvancedExportSettings,
        shouldWriteDataDictionary: Bool,
        preparedExport: PreparedHealthDataExport
    ) throws -> DailyExportWriteResult {
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        #endif
        try prepareHealthDataOutputDestination(
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings
        )
        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        var dataDictionaryFileCount = 0
        if !settings.dailyNotesOnlyModeEnabled,
           !settings.archiveModeEnabled,
           shouldWriteDataDictionary,
           let dictionaryRequest = try makeDataDictionaryWriteRequest(
               vaultURL: vaultURL,
               healthSubfolder: healthSubfolder,
               settings: settings
           ) {
            _ = try aggregateFileWriter.writeSynchronously(secureRequest(
                dictionaryRequest,
                rootURL: vaultURL,
                relativePath: [healthSubfolder, HealthMdExportSchema.dataDictionaryFilename]
                    .filter { !$0.isEmpty }.joined(separator: "/"),
                binding: destinationBinding
            ))
            dataDictionaryFileCount = 1
        }

        var writtenFiles: [WrittenAggregateFile] = []
        var leadingAction = "Exported to"
        for (index, format) in looseExportFormats(in: settings).enumerated() {
            let targetFolderURL = ExportPathPlanner.aggregateFolderURL(
                vaultURL: vaultURL,
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: date,
                format: format
            )
            let relativePath = ExportPathPlanner.aggregateRelativePath(
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: date,
                format: format
            )
            let result = try writeOneFormat(
                preparedExport: preparedExport,
                date: date,
                format: format,
                targetFolderURL: targetFolderURL,
                settings: settings,
                rootURL: vaultURL,
                relativePath: relativePath,
                destinationBinding: destinationBinding
            )
            writtenFiles.append(WrittenAggregateFile(
                fileURL: result.fileURL,
                filename: result.filename,
                relativePath: relativePath,
                format: format
            ))
            if index == 0 { leadingAction = result.action }
        }

        let result = try completeHealthDataOutputWrite(
            healthData,
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings,
            writtenFiles: writtenFiles,
            dataDictionaryFileCount: dataDictionaryFileCount,
            leadingAction: leadingAction,
            destinationBinding: destinationBinding
        )
        #if DEBUG
        ExportPerformanceInstrumentation.completed(
            pipeline: "local-files",
            phase: "daily-write",
            timer: performanceTimer,
            itemCount: result.aggregateFileCount + result.individualEntryFileCount
        )
        #endif
        return result
    }

    private func writeHealthDataOutputsOffMain(
        _ healthData: HealthData,
        date: Date,
        vaultURL: URL,
        healthSubfolder: String,
        settings: AdvancedExportSettings,
        shouldWriteDataDictionary: Bool,
        preparedExport: PreparedHealthDataExport
    ) async throws -> DailyExportWriteResult {
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        #endif
        try prepareHealthDataOutputDestination(
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings
        )
        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        var dataDictionaryFileCount = 0
        if !settings.dailyNotesOnlyModeEnabled,
           !settings.archiveModeEnabled,
           shouldWriteDataDictionary,
           let dictionaryRequest = try makeDataDictionaryWriteRequest(
               vaultURL: vaultURL,
               healthSubfolder: healthSubfolder,
               settings: settings
           ) {
            _ = try await aggregateFileWriter.write(secureRequest(
                dictionaryRequest,
                rootURL: vaultURL,
                relativePath: [healthSubfolder, HealthMdExportSchema.dataDictionaryFilename]
                    .filter { !$0.isEmpty }.joined(separator: "/"),
                binding: destinationBinding
            ))
            dataDictionaryFileCount = 1
        }

        var writtenFiles: [WrittenAggregateFile] = []
        var leadingAction = "Exported to"
        for (index, format) in looseExportFormats(in: settings).enumerated() {
            let targetFolderURL = ExportPathPlanner.aggregateFolderURL(
                vaultURL: vaultURL,
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: date,
                format: format
            )
            let relativePath = ExportPathPlanner.aggregateRelativePath(
                healthSubfolder: healthSubfolder,
                settings: settings,
                date: date,
                format: format
            )
            let result = try await writeOneFormatOffMain(
                preparedExport: preparedExport,
                date: date,
                format: format,
                targetFolderURL: targetFolderURL,
                settings: settings,
                rootURL: vaultURL,
                relativePath: relativePath,
                destinationBinding: destinationBinding
            )
            writtenFiles.append(WrittenAggregateFile(
                fileURL: result.fileURL,
                filename: result.filename,
                relativePath: relativePath,
                format: format
            ))
            if index == 0 { leadingAction = result.action }
        }

        let result = try completeHealthDataOutputWrite(
            healthData,
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings,
            writtenFiles: writtenFiles,
            dataDictionaryFileCount: dataDictionaryFileCount,
            leadingAction: leadingAction,
            destinationBinding: destinationBinding
        )
        #if DEBUG
        ExportPerformanceInstrumentation.completed(
            pipeline: "local-files",
            phase: "daily-write",
            timer: performanceTimer,
            itemCount: result.aggregateFileCount + result.individualEntryFileCount
        )
        #endif
        return result
    }

    /// Commits one already-materialized authority plan. No renderer or authority resolver is
    /// reachable after the barrier enters `committing`.
    private func writePlannedLooseDailyOutputsOffMain(
        _ healthData: HealthData,
        date: Date,
        vaultURL: URL,
        healthSubfolder: String,
        settings: AdvancedExportSettings,
        shouldWriteDataDictionary: Bool,
        operation: AppleLooseDailyPlannedOperation
    ) async throws -> DailyExportWriteResult {
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        #endif
        try prepareHealthDataOutputDestination(
            date: date,
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings
        )
        let destinationBinding = try productionDestinationBinding(for: vaultURL)

        let dictionaryRequest: AggregateFileWriteRequest? = if shouldWriteDataDictionary {
            try makeDataDictionaryWriteRequest(
                vaultURL: vaultURL,
                healthSubfolder: healthSubfolder,
                settings: settings
            )
        } else {
            nil
        }
        let aggregateRequests: [(AppleLooseDailyPlannedArtifact, AggregateFileWriteRequest)] = try operation.artifacts.map { planned in
            let fileURL = ExportPathPlanner.appendingRelativePath(
                planned.artifact.relativePath,
                to: vaultURL,
                isDirectory: false
            )
            return (planned, try Self.plannedArtifactWriteRequest(planned.artifact, fileURL: fileURL, writeMode: settings.writeMode, format: planned.format))
        }

        let barrier = ExportCommitBarrier()
        try await barrier.transition(to: .materialized)
        do {
            // The authority and every output byte are locked before the first directory creation or
            // atomic write, including the native data dictionary sidecar.
            try await barrier.transition(to: .committing)
            var dataDictionaryFileCount = 0
            if let dictionaryRequest {
                _ = try await aggregateFileWriter.write(secureRequest(
                    dictionaryRequest,
                    rootURL: vaultURL,
                    relativePath: [healthSubfolder, HealthMdExportSchema.dataDictionaryFilename]
                        .filter { !$0.isEmpty }.joined(separator: "/"),
                    binding: destinationBinding
                ))
                dataDictionaryFileCount = 1
            }

            var writtenFiles: [WrittenAggregateFile] = []
            var leadingAction = "Exported to"
            for (index, pair) in aggregateRequests.enumerated() {
                let outcome = try await aggregateFileWriter.write(secureRequest(
                    pair.1,
                    rootURL: vaultURL,
                    relativePath: pair.0.artifact.relativePath,
                    binding: destinationBinding
                ))
                writtenFiles.append(WrittenAggregateFile(
                    fileURL: outcome.fileURL,
                    filename: outcome.filename,
                    relativePath: pair.0.artifact.relativePath,
                    format: pair.0.format
                ))
                if index == 0 { leadingAction = outcome.action }
            }

            let result = try completeHealthDataOutputWrite(
                healthData,
                date: date,
                vaultURL: vaultURL,
                healthSubfolder: healthSubfolder,
                settings: settings,
                writtenFiles: writtenFiles,
                dataDictionaryFileCount: dataDictionaryFileCount,
                leadingAction: leadingAction,
                destinationBinding: destinationBinding
            )
            try await barrier.transition(to: .completed)
            #if DEBUG
            ExportPerformanceInstrumentation.completed(
                pipeline: "local-files",
                phase: "daily-write",
                timer: performanceTimer,
                itemCount: result.aggregateFileCount
            )
            #endif
            return result
        } catch {
            try? await barrier.transition(to: .failed)
            throw error
        }
    }

    /// Encodes provider-native v1 sidecars without destination effects. They join
    /// the daily/range materialization's path and destination-binding preflight.
    func materializeExternalDailyRecords(_ records: [ExternalDailyRecord],
                                        healthSubfolder: String) throws -> [AppleLooseDailyProviderSidecar] {
        let exportable = records.filter(\.shouldExport)
        guard !exportable.isEmpty else { return [] }
        let root = providerSidecarStagingDirectory.appendingPathComponent(
            "healthmd-provider-sidecars-" + UUID().uuidString, isDirectory: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        do {
            return try exportable.map { record in
                try Task.checkCancellation()
                guard record.hasValidExportDate else { throw ExternalProviderExportError.invalidDate(record.date) }
                let path = [healthSubfolder, "integrations", record.provider.exportFolderName, "\(record.date).json"]
                    .filter { !$0.isEmpty }.joined(separator: "/")
                return try autoreleasepool {
                    // Encoding is per provider/day. Drain its Foundation buffers
                    // before retaining only this exact file's descriptor/lease.
                    let data = try encoder.encode(record)
                    let artifact = try ExportArtifactIO.renderTemporary(in: root, prefix: "provider-sidecar",
                        mediaType: "application/json") { try $0.write(data) }
                    return AppleLooseDailyProviderSidecar(relativePath: path, artifact: artifact)
                }
            }
        } catch {
            // A failed batch never transfers cleanup ownership to its caller.
            // Only this invocation's private UUID directory can be removed.
            try? FileManager.default.removeItem(at: root)
            throw error
        }
    }

    // MARK: - External Provider Sidecar Exports

    @discardableResult
    func exportExternalDailyRecords(
        _ records: [ExternalDailyRecord],
        healthSubfolder: String? = nil
    ) async throws -> Int {
        guard !records.isEmpty else { return 0 }
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }

        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw ExportError.accessDenied
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601

        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        let healthFolderURL = ExportPathPlanner.healthSubfolderURL(
            vaultURL: vaultURL,
            healthSubfolder: effectiveHealthSubfolder
        )
        let integrationsFolderURL = healthFolderURL.appendingPathComponent("integrations", isDirectory: true)
        let relativePaths = records.filter(\.shouldExport).map {
            [effectiveHealthSubfolder, "integrations", $0.provider.exportFolderName, "\($0.date).json"]
                .filter { !$0.isEmpty }
                .joined(separator: "/")
        }
        try validateExportArtifactPaths(relativePaths, vaultURL: vaultURL)

        var writtenCount = 0
        for record in records where record.shouldExport {
            guard record.hasValidExportDate else {
                throw ExternalProviderExportError.invalidDate(record.date)
            }
            let providerFolderURL = integrationsFolderURL.appendingPathComponent(
                record.provider.exportFolderName,
                isDirectory: true
            )
            let data = try encoder.encode(record)
            guard let json = String(data: data, encoding: .utf8) else { continue }
            let fileURL = providerFolderURL.appendingPathComponent("\(record.date).json")
            let relativePath = [
                effectiveHealthSubfolder,
                "integrations",
                record.provider.exportFolderName,
                "\(record.date).json"
            ].filter { !$0.isEmpty }.joined(separator: "/")
            _ = try await aggregateFileWriter.write(secureRequest(
                AggregateFileWriteRequest(
                    fileURL: fileURL,
                    filename: fileURL.lastPathComponent,
                    newContent: json,
                    behavior: .overwrite
                ),
                rootURL: vaultURL,
                relativePath: relativePath,
                binding: destinationBinding
            ))
            writtenCount += 1
        }

        return writtenCount
    }

    // MARK: - ZIP Archives

    @discardableResult
    func exportArchive(
        from healthData: [HealthData],
        rollupHealthData: [HealthData] = [],
        settings: AdvancedExportSettings,
        startDate: Date,
        endDate: Date,
        healthSubfolder: String? = nil,
        cancellationCheck: @escaping @Sendable () -> Bool = { false }
    ) async throws -> URL? {
        try await exportArchive(
            sources: healthData.map(HealthDataArchiveSource.inMemory),
            rollupHealthData: rollupHealthData,
            settings: settings,
            startDate: startDate,
            endDate: endDate,
            healthSubfolder: healthSubfolder,
            cancellationCheck: cancellationCheck
        )
    }

    @discardableResult
    func exportArchive(
        fromRenderedFiles files: [RenderedHealthDataArchiveEntryFile],
        rollupHealthData: [HealthData] = [],
        settings: AdvancedExportSettings,
        startDate: Date,
        endDate: Date,
        healthSubfolder: String? = nil,
        acceptedDestination: AppleLooseDailyRangeDestination? = nil,
        cancellationCheck: @escaping @Sendable () -> Bool = { false }
    ) async throws -> URL? {
        try await exportArchive(
            sources: files.map(HealthDataArchiveSource.file),
            rollupHealthData: rollupHealthData,
            settings: settings,
            startDate: startDate,
            endDate: endDate,
            healthSubfolder: healthSubfolder,
            acceptedDestination: acceptedDestination,
            cancellationCheck: cancellationCheck
        )
    }

    private func exportArchive(
        sources: [HealthDataArchiveSource],
        rollupHealthData: [HealthData],
        settings: AdvancedExportSettings,
        startDate: Date,
        endDate: Date,
        healthSubfolder: String?,
        acceptedDestination: AppleLooseDailyRangeDestination? = nil,
        cancellationCheck: @escaping @Sendable () -> Bool
    ) async throws -> URL? {
        func checkCancellation() throws {
            if Task.isCancelled || cancellationCheck() { throw CancellationError() }
        }
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        defer {
            ExportPerformanceInstrumentation.completed(
                pipeline: "local-files",
                phase: "zip-archive",
                timer: performanceTimer,
                itemCount: sources.count
            )
        }
        #endif
        guard settings.archiveModeEnabled else { return nil }
        try checkCancellation()
        let archivedFormats = settings.exportFormats
            .sorted(by: { $0.rawValue < $1.rawValue })
        guard !archivedFormats.isEmpty else { return nil }
        guard !sources.isEmpty || (settings.summaryOnlyModeEnabled && !rollupHealthData.isEmpty) else { return nil }
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw ExportError.accessDenied
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }

        try checkCancellation()
        let rollupEntries: [ZipArchiveWriter.Entry]
        if HealthRollupExporter.isEnabled(settings: settings) {
            guard let frozenTimeZone = settings.exportTimeZoneOverride else {
                throw ExportError.invalidExportPath(path: "missing calendar timezone")
            }
            do {
                let requestedRange = try HealthRollupRangeRequest(
                    startDate: startDate,
                    endDate: endDate,
                    calendarTimeZoneIdentifier: frozenTimeZone.identifier
                )
                rollupEntries = rollupArchiveEntries(
                    from: rollupHealthData,
                    requestedRange: requestedRange,
                    settings: settings
                )
            } catch HealthRollupRangeRequest.ValidationError.exceedsDayLimit {
                // Range v9 is independently bounded. Preserve the daily archive instead of
                // turning an unavailable supplemental summary into a total export failure.
                rollupEntries = []
            }
        } else {
            rollupEntries = []
        }
        try checkCancellation()
        if settings.summaryOnlyModeEnabled && rollupEntries.isEmpty { return nil }

        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let archiveName = Self.archiveFilename(
            startDate: startDate,
            endDate: endDate,
            timeZone: settings.exportTimeZoneOverride
        )
        let archiveEntryPaths = (settings.writesDataDictionary
            ? [HealthMdExportSchema.dataDictionaryFilename]
            : []) + sources.flatMap { source -> [String] in
                if settings.summaryOnlyModeEnabled { return [] }
                switch source {
                case .inMemory(let data):
                    return archivedFormats.map {
                        archiveEntryPath(for: data.date, format: $0, settings: settings)
                    }
                case .file(let file):
                    return [file.archivePath]
                }
            } + rollupEntries.map(\.path)
        do {
            try ExportPathPlanner.validatePortableArtifactPaths(archiveEntryPaths)
        } catch let error as ExportPathPlanner.PathValidationError {
            throw invalidExportPathError(error)
        }
        let archiveRelativePath = [effectiveHealthSubfolder, archiveName]
            .filter { !$0.isEmpty }
            .joined(separator: "/")
        try validateExportArtifactPaths([archiveRelativePath], vaultURL: vaultURL)

        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        if let acceptedDestination {
            guard vaultURL.standardizedFileURL == acceptedDestination.rootURL.standardizedFileURL,
                  destinationBinding == acceptedDestination.binding else { throw ExportError.destinationChanged }
        }
        let healthFolderURL = ExportPathPlanner.healthSubfolderURL(
            vaultURL: vaultURL,
            healthSubfolder: effectiveHealthSubfolder
        )
        if !(fileSystem is SystemFileSystem) {
            try ensureCoordinatedDirectoryExists(at: healthFolderURL)
        }
        let archiveURL = healthFolderURL.appendingPathComponent(
            archiveName,
            isDirectory: false
        )
        let archiveWorkDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(
            ".healthmd-archive-\(UUID().uuidString)",
            isDirectory: true
        )
        try FileManager.default.createDirectory(
            at: archiveWorkDirectory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        defer { try? FileManager.default.removeItem(at: archiveWorkDirectory) }
        let checkpointURL = archiveWorkDirectory.appendingPathComponent(
            "archive-checkpoint.json",
            isDirectory: false
        )
        #if DEBUG
        let archiveBeforeCommit = productionDestinationWillCommitForTesting
        let archiveAfterValidation = productionDestinationDidValidateForTesting
        #else
        let archiveBeforeCommit: (@Sendable () throws -> Void)? = nil
        let archiveAfterValidation: (@Sendable () throws -> Void)? = nil
        #endif
        let writer = try ZipArchiveWriter.begin(
            to: archiveURL,
            checkpointURL: checkpointURL,
            workingDirectoryURL: archiveWorkDirectory,
            fileCoordinator: fileCoordinator,
            securePublication: destinationBinding.map {
                ZipArchiveWriter.SecurePublication(
                    rootURL: vaultURL,
                    relativePath: archiveRelativePath,
                    binding: $0,
                    beforeCommit: archiveBeforeCommit,
                    afterValidationBeforeRename: archiveAfterValidation
                )
            }
        )
        do {
            if settings.writesDataDictionary {
                let dictionaryEntry = dataDictionaryArchiveEntry(settings: settings)
                #if DEBUG
                archiveEntryWillAppendForTesting?()
                #endif
                try await Self.performArchiveIO {
                    try writer.append(
                        dictionaryEntry,
                        cancellationCheck: { Task.isCancelled || cancellationCheck() }
                    )
                }
                try checkCancellation()
            }
            if !settings.summaryOnlyModeEnabled {
                let orderedSources = sources.sorted {
                    if $0.date != $1.date { return $0.date < $1.date }
                    return $0.order < $1.order
                }
                for source in orderedSources {
                    try checkCancellation()
                    switch source {
                    case .inMemory(let data):
                        let preparedExport = data.preparedExport(settings: settings)
                        for format in archivedFormats {
                            try checkCancellation()
                            let content = try preparedExport.content(format: format, settings: settings)
                            guard let bytes = content.data(using: .utf8) else {
                                throw CocoaError(.fileWriteInapplicableStringEncoding)
                            }
                            let entry = ZipArchiveWriter.Entry(
                                path: archiveEntryPath(
                                    for: data.date,
                                    format: format,
                                    settings: settings
                                ),
                                data: bytes
                            )
                            try await Self.performArchiveIO {
                                try writer.append(
                                    entry,
                                    cancellationCheck: { Task.isCancelled || cancellationCheck() }
                                )
                            }
                            try checkCancellation()
                            await Task.yield()
                            try checkCancellation()
                        }
                    case .file(let file):
                        try await Self.performArchiveIO {
                            if let artifact = file.acceptedArtifact {
                                try writer.append(path: file.archivePath, artifact: artifact,
                                    cancellationCheck: { Task.isCancelled || cancellationCheck() })
                            } else {
                                try writer.append(
                                    ZipArchiveWriter.FileEntry(
                                        path: file.archivePath,
                                        sourceURL: file.url
                                    ),
                                    cancellationCheck: { Task.isCancelled || cancellationCheck() }
                                )
                            }
                        }
                        try checkCancellation()
                        await Task.yield()
                        try checkCancellation()
                    }
                }
            }
            for entry in rollupEntries {
                try checkCancellation()
                try await Self.performArchiveIO {
                    try writer.append(
                        entry,
                        cancellationCheck: { Task.isCancelled || cancellationCheck() }
                    )
                }
                try checkCancellation()
                await Task.yield()
                try checkCancellation()
            }
            try checkCancellation()
            try await Self.performArchiveIO {
                try writer.finish(cancellationCheck: { Task.isCancelled || cancellationCheck() })
            }
            // `finish` atomically publishes the destination. Cancellation is a
            // pre-commit concern; once it returns, committed success owns the
            // result and presentation must not be suppressed.
            #if DEBUG
            archiveDidPublishForTesting?()
            #endif
        } catch {
            try? await Self.performArchiveIO { writer.abandon() }
            if error as? FileCoordinationError == .destinationChanged
                || error as? AppleExactDestinationError == .destinationRebound {
                throw ExportError.destinationChanged
            }
            throw error
        }
        recordExportPresentationTarget(
            fileURL: archiveURL,
            securityScopedRootURL: vaultURL
        )
        lastExportStatus = "Exported ZIP archive: \(archiveURL.lastPathComponent)"
        return archiveURL
    }

    private func archiveEntryPath(for date: Date, format: ExportFormat, settings: AdvancedExportSettings) -> String {
        var components: [String] = []
        if let folderPath = settings.formatFolderPath(for: date, format: format) {
            components.append(folderPath)
        }
        components.append(settings.filename(for: date, format: format))
        return components.joined(separator: "/")
    }

    private func rollupArchiveEntries(
        from healthData: [HealthData],
        requestedRange: HealthRollupRangeRequest,
        settings: AdvancedExportSettings
    ) -> [ZipArchiveWriter.Entry] {
        guard HealthRollupExporter.isEnabled(settings: settings), !healthData.isEmpty else { return [] }
        let summaries = HealthRollupExporter.makeSummaries(
            from: healthData,
            requestedRange: requestedRange,
            settings: settings
        )
        return HealthRollupExporter.outputTargets(
            for: summaries,
            healthSubfolder: "",
            settings: settings
        ).compactMap { target in
            guard let data = target.content.data(using: .utf8) else { return nil }
            return ZipArchiveWriter.Entry(path: target.relativePath, data: data)
        }
    }

    private func dataDictionaryArchiveEntry(settings: AdvancedExportSettings) -> ZipArchiveWriter.Entry {
        let entries = HealthMetricDataDictionary.entries(using: settings.formatCustomization)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = (try? encoder.encode(entries)) ?? Data("[]".utf8)
        let normalizedData: Data
        if var json = String(data: data, encoding: .utf8) {
            json += "\n"
            normalizedData = Data(json.utf8)
        } else {
            normalizedData = data
        }
        return ZipArchiveWriter.Entry(
            path: HealthMdExportSchema.dataDictionaryFilename,
            data: normalizedData
        )
    }

    nonisolated static func archiveFilename(
        startDate: Date,
        endDate: Date,
        timeZone: TimeZone? = nil
    ) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = timeZone ?? .current
        formatter.dateFormat = "yyyy-MM-dd"
        let start = formatter.string(from: startDate)
        let end = formatter.string(from: endDate)
        let range = start == end ? start : "\(start)_to_\(end)"
        return "Health.md Export \(range).zip"
    }

    // MARK: - Roll-up Summaries

    @discardableResult
    func exportRollupSummaries(
        from healthData: [HealthData],
        requestedRange: HealthRollupRangeRequest,
        settings: AdvancedExportSettings,
        generatedAt: Date = Date(),
        healthSubfolder: String? = nil,
        writeDataDictionary shouldWriteDataDictionary: Bool = true
    ) throws -> [HealthRollupWriteResult] {
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }

        guard HealthRollupExporter.isEnabled(settings: settings) else { return [] }

        guard bookmarkResolver.startAccessing(vaultURL) else {
            throw ExportError.accessDenied
        }
        defer { bookmarkResolver.stopAccessing(vaultURL) }

        try Task.checkCancellation()
        let summaries = HealthRollupExporter.makeSummaries(
            from: healthData,
            requestedRange: requestedRange,
            settings: settings,
            generatedAt: generatedAt
        )
        guard !summaries.isEmpty else { return [] }

        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        try preflightExportDestinations(
            settings: settings,
            healthSubfolder: effectiveHealthSubfolder,
            dates: [],
            rollupDates: healthData.map(\.date),
            authoritativeRollupRange: requestedRange
        )
        if shouldWriteDataDictionary {
            try Task.checkCancellation()
            try writeDataDictionary(
                vaultURL: vaultURL,
                healthSubfolder: effectiveHealthSubfolder,
                settings: settings
            )
        }

        var results: [HealthRollupWriteResult] = []
        var writtenFiles: [WrittenAggregateFile] = []
        for target in HealthRollupExporter.outputTargets(
            for: summaries,
            healthSubfolder: effectiveHealthSubfolder,
            settings: settings
        ) {
            try Task.checkCancellation()
            let folderURL = HealthRollupExporter.folderURL(
                vaultURL: vaultURL,
                healthSubfolder: effectiveHealthSubfolder,
                period: target.summary.period,
                format: target.format,
                settings: settings
            )
            let fileURL = ExportPathPlanner.fileURL(in: folderURL, filename: target.filename)
            try Task.checkCancellation()
            _ = try aggregateFileWriter.writeSynchronously(secureRequest(
                AggregateFileWriteRequest(
                    fileURL: fileURL,
                    filename: target.filename,
                    newContent: target.content,
                    behavior: .overwrite
                ),
                rootURL: vaultURL,
                relativePath: target.relativePath,
                binding: destinationBinding
            ))
            results.append(target)
            writtenFiles.append(WrittenAggregateFile(
                fileURL: fileURL,
                filename: target.filename,
                relativePath: target.relativePath,
                format: target.format
            ))
        }

        if lastExportPresentationTarget == nil,
           let previewFile = preferredPresentationFile(in: writtenFiles) {
            recordExportPresentationTarget(
                fileURL: previewFile.fileURL,
                securityScopedRootURL: vaultURL
            )
        }
        return results
    }

    nonisolated private static func performArchiveIO<T: Sendable>(
        _ operation: @escaping @Sendable () throws -> T
    ) async throws -> T {
        let worker = Task.detached(priority: .utility, operation: operation)
        return try await withTaskCancellationHandler {
            try await worker.value
        } onCancel: {
            worker.cancel()
        }
    }

    nonisolated private static func decodeConnectedHealthDayPayload(
        from sourceURL: URL
    ) throws -> ConnectedCorpusHealthDayPayload {
        do {
            try ConnectedCorpusApplicationItemCodec.validateHeader(
                at: sourceURL,
                expectedKind: .macHealthDay
            )
            return try ConnectedCorpusApplicationItemCodec.decode(
                ConnectedCorpusHealthDayPayload.self,
                from: sourceURL,
                expectedKind: .macHealthDay
            )
        } catch ConnectedCorpusApplicationItemCodec.CodecError.invalidHeader {
            // Resume compatibility can legitimately mix legacy JSON captures
            // with streamable application items in one durable job.
            return try JSONDecoder().decode(
                ConnectedCorpusHealthDayPayload.self,
                from: Data(contentsOf: sourceURL, options: [.mappedIfSafe])
            )
        }
    }

    nonisolated private static func writeCompactRollupProjection(
        sourceURL: URL,
        destinationURL: URL
    ) async throws -> Bool {
        try Task.checkCancellation()
        let payload = try decodeConnectedHealthDayPayload(from: sourceURL)
        guard let record = payload.record else { return false }
        let projection = ConnectedExportDetailPolicy.sanitized(
            record,
            detailPolicy: .summary
        )
        try JSONEncoder().encode(projection).write(to: destinationURL, options: .atomic)
        return true
    }

    nonisolated private static func decodeHealthData(from url: URL) async throws -> HealthData {
        try Task.checkCancellation()
        return try JSONDecoder().decode(
            HealthData.self,
            from: Data(contentsOf: url, options: [.mappedIfSafe])
        )
    }

    nonisolated private static func decodeConnectedHealthData(
        from url: URL
    ) async throws -> HealthData? {
        try Task.checkCancellation()
        return try decodeConnectedHealthDayPayload(from: url).record
    }

    /// Finalizes derived output for a partitioned connected export while
    /// retaining at most one roll-up window (or one archive day) in memory.
    /// Dense payloads are decoded once into compact disk-backed roll-up
    /// projections, while archive rendering still reads one source day at a time.
    func finalizeCorpusDerivedOutputs(
        recordPayloadFiles: [URL],
        recordSourceDates: [Date]? = nil,
        settings: AdvancedExportSettings,
        requestedDates: [Date],
        rollupRequestedDates: [Date]? = nil,
        rollupCalendarTimeZoneIdentifier: String? = nil,
        startDate: Date,
        endDate: Date,
        healthSubfolder: String? = nil,
        archiveWorkDirectoryURL: URL? = nil,
        unavailableRollupDates: Set<Date> = [],
        writeDataDictionary shouldWriteDataDictionary: Bool = true,
        corpusProtocolVersion: Int = ConnectedCorpusTransferCapabilities.rangePlanProtocolVersion,
        progress: ((_ processed: Int, _ total: Int, _ date: Date?) -> Void)? = nil,
        cancellationCheck: () -> Bool = { false }
    ) async throws -> MacCorpusDerivedOutputResult {
        func checkCancellation() throws {
            if Task.isCancelled || cancellationCheck() { throw CancellationError() }
        }
        try checkCancellation()
        guard settings.archiveModeEnabled || HealthRollupExporter.isEnabled(settings: settings) else {
            return MacCorpusDerivedOutputResult(rollupFileCount: 0, archiveFileCount: 0)
        }
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        defer {
            ExportPerformanceInstrumentation.completed(
                pipeline: "connected-mac",
                phase: "derived-finalization",
                timer: performanceTimer,
                itemCount: recordPayloadFiles.count
            )
        }
        #endif
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        let destinationBinding = try productionDestinationBinding(for: vaultURL)
        guard bookmarkResolver.startAccessing(vaultURL) else { throw ExportError.accessDenied }
        defer { bookmarkResolver.stopAccessing(vaultURL) }
        let immutableRollupDates = rollupRequestedDates ?? requestedDates
        var sourceCalendar = Calendar.current
        sourceCalendar.timeZone = rollupCalendarTimeZoneIdentifier
            .flatMap(TimeZone.init(identifier:))
            ?? settings.exportTimeZoneOverride
            ?? .current
        let immutableArchiveDates = settings.archiveModeEnabled
            ? immutableRollupDates
            : requestedDates
        try preflightExportDestinations(
            settings: settings,
            healthSubfolder: healthSubfolder,
            dates: requestedDates,
            rollupDates: immutableRollupDates,
            archiveDates: immutableArchiveDates
        )
        var datedFiles: [(date: Date, url: URL)] = []
        datedFiles.reserveCapacity(recordPayloadFiles.count)
        if let recordSourceDates,
           recordSourceDates.count == recordPayloadFiles.count {
            datedFiles = Array(zip(recordSourceDates, recordPayloadFiles)).map {
                (date: $0.0, url: $0.1)
            }
        } else {
            // Backward-compatible fallback for callers that predate journal
            // source-date metadata. Current connected sessions avoid decoding
            // each dense payload merely to rediscover its date.
            for url in recordPayloadFiles {
                try checkCancellation()
                let payload = try Self.decodeConnectedHealthDayPayload(from: url)
                if payload.record != nil { datedFiles.append((payload.sourceDate, url)) }
                await Task.yield()
            }
        }
        datedFiles.sort { $0.date < $1.date }

        var projectionDirectoryToCleanup: URL?
        defer {
            if let projectionDirectoryToCleanup {
                try? FileManager.default.removeItem(at: projectionDirectoryToCleanup)
            }
        }
        var rollupProjectionFiles: [(date: Date, url: URL)] = []
        if HealthRollupExporter.isEnabled(settings: settings) {
            let parent = archiveWorkDirectoryURL ?? FileManager.default.temporaryDirectory
            let projectionDirectory = parent.appendingPathComponent(
                ".healthmd-rollup-projections-\(UUID().uuidString)",
                isDirectory: true
            )
            try FileManager.default.createDirectory(
                at: projectionDirectory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            projectionDirectoryToCleanup = projectionDirectory
            for (index, item) in datedFiles.enumerated() {
                try checkCancellation()
                let projectionURL = projectionDirectory.appendingPathComponent(
                    "\(index).json",
                    isDirectory: false
                )
                if try await Self.writeCompactRollupProjection(
                    sourceURL: item.url,
                    destinationURL: projectionURL
                ) {
                    rollupProjectionFiles.append((item.date, projectionURL))
                }
                await Task.yield()
            }
        }

        var summaries: [HealthRollupSummary] = []
        var finalizedUnits = 0
        let estimatedUnits = max(datedFiles.count + immutableRollupDates.count, 1)
        if HealthRollupExporter.isEnabled(settings: settings) {
            try checkCancellation()
            let identifiers = Set(immutableRollupDates.map {
                HealthKitDailyOwnershipMetadata.ownerDate(
                    for: $0,
                    calendarTimeZoneIdentifier: sourceCalendar.timeZone.identifier
                )
            })
            do {
                let requestedRange = try HealthRollupRangeRequest(
                    ownerDateIdentifiers: identifiers,
                    calendarTimeZoneIdentifier: sourceCalendar.timeZone.identifier
                )
                var records: [HealthData] = []
                for item in rollupProjectionFiles
                    where item.date >= requestedRange.startDate && item.date <= requestedRange.endDate {
                    records.append(try await Self.decodeHealthData(from: item.url))
                }
                summaries = HealthRollupExporter.makeSummaries(
                    from: records,
                    requestedRange: requestedRange,
                    settings: settings
                )
                finalizedUnits += 1
                progress?(finalizedUnits, estimatedUnits, requestedRange.endDate)
                await Task.yield()
            } catch HealthRollupRangeRequest.ValidationError.exceedsDayLimit {
                // Daily files may already be committed by the legacy receiver. Treat the bounded
                // supplemental summary as unavailable without invalidating those daily outputs.
                summaries = []
            }
        }

        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        if settings.archiveModeEnabled {
            guard !datedFiles.isEmpty || (settings.summaryOnlyModeEnabled && !summaries.isEmpty) else {
                return MacCorpusDerivedOutputResult(rollupFileCount: 0, archiveFileCount: 0)
            }
            let immutableArchiveDays = Set(immutableArchiveDates.map {
                sourceCalendar.startOfDay(for: $0)
            })
            let availableArchiveDays = Set(datedFiles.map {
                sourceCalendar.startOfDay(for: $0.date)
            })
            guard settings.summaryOnlyModeEnabled
                    || immutableArchiveDays.isSubset(of: availableArchiveDays) else {
                throw ExportError.invalidExportPath(
                    path: "original archive source days are unavailable; existing ZIP preserved"
                )
            }
            let healthFolderURL = ExportPathPlanner.healthSubfolderURL(
                vaultURL: vaultURL,
                healthSubfolder: effectiveHealthSubfolder
            )
            if destinationBinding == nil {
                try ensureCoordinatedDirectoryExists(at: healthFolderURL)
            }
            let archiveName = Self.archiveFilename(
                startDate: immutableRollupDates.first ?? startDate,
                endDate: immutableRollupDates.last ?? endDate,
                timeZone: sourceCalendar.timeZone
            )
            let archiveURL = healthFolderURL.appendingPathComponent(
                archiveName,
                isDirectory: false
            )
            let archiveRelativePath = [effectiveHealthSubfolder, archiveName]
                .filter { !$0.isEmpty }.joined(separator: "/")
            #if DEBUG
            let archiveBeforeCommit = productionDestinationWillCommitForTesting
            let archiveAfterValidation = productionDestinationDidValidateForTesting
            #else
            let archiveBeforeCommit: (@Sendable () throws -> Void)? = nil
            let archiveAfterValidation: (@Sendable () throws -> Void)? = nil
            #endif
            let securePublication = destinationBinding.map {
                ZipArchiveWriter.SecurePublication(
                    rootURL: vaultURL,
                    relativePath: archiveRelativePath,
                    binding: $0,
                    beforeCommit: archiveBeforeCommit,
                    afterValidationBeforeRename: archiveAfterValidation
                )
            }
            let workDirectory = archiveWorkDirectoryURL
                ?? FileManager.default.temporaryDirectory.appendingPathComponent(
                    ".healthmd-corpus-archive-\(UUID().uuidString)",
                    isDirectory: true
                )
            try FileManager.default.createDirectory(
                at: workDirectory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let checkpointURL = workDirectory.appendingPathComponent(
                "archive-checkpoint.json",
                isDirectory: false
            )
            let fileManager = FileManager.default
            let writer: ZipArchiveWriter.Writer
            var committedArchivePaths: Set<String>
            if fileManager.fileExists(atPath: checkpointURL.path) {
                let checkpoint = try ZipArchiveWriter.loadCheckpoint(from: checkpointURL)
                guard checkpoint.destinationURL.standardizedFileURL == archiveURL.standardizedFileURL,
                      checkpoint.checkpointURL.standardizedFileURL == checkpointURL.standardizedFileURL else {
                    throw ZipArchiveWriter.ArchiveError.invalidCheckpoint
                }
                committedArchivePaths = Set(checkpoint.entryPaths)
                writer = try ZipArchiveWriter.recover(
                    from: checkpointURL,
                    fileCoordinator: fileCoordinator,
                    securePublication: securePublication
                )
            } else {
                committedArchivePaths = []
                writer = try ZipArchiveWriter.begin(
                    to: archiveURL,
                    checkpointURL: checkpointURL,
                    workingDirectoryURL: workDirectory,
                    fileCoordinator: fileCoordinator,
                    securePublication: securePublication
                )
            }
            do {
                if settings.writesDataDictionary {
                    let dictionaryEntry = dataDictionaryArchiveEntry(settings: settings)
                    if !committedArchivePaths.contains(dictionaryEntry.path) {
                        try checkCancellation()
                        try await Self.performArchiveIO {
                            try writer.append(dictionaryEntry, cancellationCheck: { Task.isCancelled })
                            _ = try writer.checkpoint()
                        }
                        committedArchivePaths.insert(dictionaryEntry.path)
                    }
                }

                if !settings.summaryOnlyModeEnabled {
                    let requestedDateSet = Set(immutableArchiveDates.map {
                        sourceCalendar.startOfDay(for: $0)
                    })
                    for item in datedFiles
                        where requestedDateSet.contains(sourceCalendar.startOfDay(for: item.date)) {
                        try checkCancellation()
                        progress?(finalizedUnits, estimatedUnits, item.date)
                        guard let record = try await Self.decodeConnectedHealthData(
                            from: item.url
                        ) else {
                            throw ExportError.invalidExportPath(
                                path: "original archive source days are unavailable; existing ZIP preserved"
                            )
                        }
                        let preparedExport = record.preparedExport(settings: settings)
                        for format in settings.exportFormats.sorted(by: { $0.rawValue < $1.rawValue }) {
                            let path = archiveEntryPath(
                                for: record.date,
                                format: format,
                                settings: settings
                            )
                            guard !committedArchivePaths.contains(path) else { continue }
                            try checkCancellation()
                            let artifact = try preparedExport.renderArtifact(
                                format: format,
                                in: archiveWorkDirectoryURL ?? FileManager.default.temporaryDirectory
                            )
                            let entry = ZipArchiveWriter.FileEntry(
                                path: path,
                                sourceURL: artifact.url
                            )
                            try await Self.performArchiveIO {
                                try writer.append(entry, cancellationCheck: { Task.isCancelled })
                                _ = try writer.checkpoint()
                            }
                            withExtendedLifetime(artifact) {}
                            committedArchivePaths.insert(entry.path)
                        }
                        finalizedUnits += 1
                        progress?(finalizedUnits, estimatedUnits, item.date)
                        await Task.yield()
                    }
                }
                for target in HealthRollupExporter.outputTargets(
                    for: summaries,
                    healthSubfolder: "",
                    settings: settings
                ) {
                    guard let data = target.content.data(using: .utf8) else { continue }
                    let entry = ZipArchiveWriter.Entry(path: target.relativePath, data: data)
                    if !committedArchivePaths.contains(entry.path) {
                        try checkCancellation()
                        try await Self.performArchiveIO {
                            try writer.append(entry, cancellationCheck: { Task.isCancelled })
                            _ = try writer.checkpoint()
                        }
                        committedArchivePaths.insert(entry.path)
                    }
                }
                try checkCancellation()
                try await Self.performArchiveIO {
                    try writer.finish(cancellationCheck: { Task.isCancelled })
                }
                recordExportPresentationTarget(
                    fileURL: archiveURL,
                    securityScopedRootURL: vaultURL
                )
                lastExportStatus = "Exported ZIP archive: \(archiveURL.lastPathComponent)"
                if archiveWorkDirectoryURL == nil {
                    try? FileManager.default.removeItem(at: workDirectory)
                }
                return MacCorpusDerivedOutputResult(rollupFileCount: 0, archiveFileCount: 1)
            } catch {
                try? await Self.performArchiveIO { writer.abandon() }
                if archiveWorkDirectoryURL == nil {
                    try? FileManager.default.removeItem(at: workDirectory)
                }
                if error as? FileCoordinationError == .destinationChanged
                    || error as? AppleExactDestinationError == .destinationRebound {
                    throw ExportError.destinationChanged
                }
                throw error
            }
        }

        guard !summaries.isEmpty else {
            return MacCorpusDerivedOutputResult(rollupFileCount: 0, archiveFileCount: 0)
        }
        if shouldWriteDataDictionary {
            try writeDataDictionary(
                vaultURL: vaultURL,
                healthSubfolder: effectiveHealthSubfolder,
                settings: settings
            )
        }
        let targets = HealthRollupExporter.outputTargets(
            for: summaries,
            healthSubfolder: effectiveHealthSubfolder,
            settings: settings
        )
        for target in targets {
            try checkCancellation()
            let folderURL = HealthRollupExporter.folderURL(
                vaultURL: vaultURL,
                healthSubfolder: effectiveHealthSubfolder,
                period: target.summary.period,
                format: target.format,
                settings: settings
            )
            let fileURL = ExportPathPlanner.fileURL(in: folderURL, filename: target.filename)
            _ = try await aggregateFileWriter.write(secureRequest(
                AggregateFileWriteRequest(
                    fileURL: fileURL,
                    filename: target.filename,
                    newContent: target.content,
                    behavior: .overwrite
                ),
                rootURL: vaultURL,
                relativePath: target.relativePath,
                binding: destinationBinding
            ))
            progress?(finalizedUnits, estimatedUnits, target.summary.window.endDate)
            await Task.yield()
        }
        try checkCancellation()
        return MacCorpusDerivedOutputResult(rollupFileCount: targets.count, archiveFileCount: 0)
    }

    // MARK: - Format Routing

    private func looseExportFormats(in settings: AdvancedExportSettings) -> [ExportFormat] {
        settings.exportFormats
            .filter { _ in settings.writesDailyAggregateFiles }
            .sorted(by: { $0.rawValue < $1.rawValue })
    }

    // MARK: - Data Dictionary

    private func makeDataDictionaryWriteRequest(
        vaultURL: URL,
        healthSubfolder: String? = nil,
        settings: AdvancedExportSettings
    ) throws -> AggregateFileWriteRequest? {
        guard settings.writesDataDictionary else { return nil }
        let folderURL = ExportPathPlanner.healthSubfolderURL(
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder ?? self.healthSubfolder
        )
        let entries = HealthMetricDataDictionary.entries(using: settings.formatCustomization)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(entries)
        guard let json = String(data: data, encoding: .utf8) else { return nil }
        return AggregateFileWriteRequest(
            fileURL: folderURL.appendingPathComponent(HealthMdExportSchema.dataDictionaryFilename),
            filename: HealthMdExportSchema.dataDictionaryFilename,
            newContent: json + "\n",
            behavior: .overwrite
        )
    }

    private func writeDataDictionary(
        vaultURL: URL,
        healthSubfolder: String? = nil,
        settings: AdvancedExportSettings
    ) throws {
        guard let request = try makeDataDictionaryWriteRequest(
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder,
            settings: settings
        ) else { return }
        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let binding = try productionDestinationBinding(for: vaultURL)
        _ = try aggregateFileWriter.writeSynchronously(secureRequest(
            request,
            rootURL: vaultURL,
            relativePath: [effectiveHealthSubfolder, HealthMdExportSchema.dataDictionaryFilename]
                .filter { !$0.isEmpty }.joined(separator: "/"),
            binding: binding
        ))
    }

    // MARK: - Collision Safety

    /// Freezes every predictable destination for a range and rejects unsafe or aliased paths
    /// before the first operation write. Archive entry names are validated separately from the
    /// destination ZIP path because entries are portable names, not selected-root destinations.
    func preflightExportDestinations(
        settings: AdvancedExportSettings,
        healthSubfolder: String? = nil,
        dates: [Date],
        rollupDates: [Date]? = nil,
        archiveDates: [Date]? = nil,
        authoritativeRollupRange: HealthRollupRangeRequest? = nil
    ) throws {
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        let requiresSecurityScope = fileSystem is SystemFileSystem
        if requiresSecurityScope, !bookmarkResolver.startAccessing(vaultURL) {
            throw ExportError.accessDenied
        }
        defer {
            if requiresSecurityScope { bookmarkResolver.stopAccessing(vaultURL) }
        }
        let effectiveHealthSubfolder = healthSubfolder ?? self.healthSubfolder
        let requestedRollupDates = rollupDates ?? dates
        let rollupPaths: [String]
        if HealthRollupExporter.isEnabled(settings: settings),
           authoritativeRollupRange != nil || !requestedRollupDates.isEmpty {
            do {
                let request: HealthRollupRangeRequest
                if let authoritativeRollupRange {
                    request = authoritativeRollupRange
                } else {
                    guard let frozenTimeZone = settings.exportTimeZoneOverride else {
                        throw ExportError.invalidExportPath(path: "missing calendar timezone")
                    }
                    let identifiers = Set(requestedRollupDates.map {
                        HealthKitDailyOwnershipMetadata.ownerDate(
                            for: $0,
                            calendarTimeZoneIdentifier: frozenTimeZone.identifier
                        )
                    })
                    request = try HealthRollupRangeRequest(
                        ownerDateIdentifiers: identifiers,
                        calendarTimeZoneIdentifier: frozenTimeZone.identifier
                    )
                }
                rollupPaths = HealthRollupExporter.outputRelativePaths(
                    for: request,
                    healthSubfolder: settings.archiveModeEnabled ? "" : effectiveHealthSubfolder,
                    settings: settings
                )
            } catch HealthRollupRangeRequest.ValidationError.exceedsDayLimit {
                // The supplemental range artifact is unavailable, but daily destination
                // collision checks must still run so the daily export can proceed safely.
                rollupPaths = []
            }
        } else {
            rollupPaths = []
        }

        if !settings.archiveModeEnabled,
           settings.dailyNoteInjection.enabled,
           settings.writesDailyAggregateFiles {
            do {
                for date in dates {
                    let dailyNotePath = ExportPathPlanner.dailyNoteRelativePath(
                        settings: settings.dailyNoteInjection,
                        date: date,
                        timeZone: settings.exportTimeZoneOverride ?? .current
                    )
                    let dailyNoteKey = try ExportPathPlanner.canonicalPortablePathKey(
                        dailyNotePath
                    )
                    let collides = settings.exportFormats.contains { format in
                        let aggregatePath = ExportPathPlanner.aggregateRelativePath(
                            healthSubfolder: effectiveHealthSubfolder,
                            settings: settings,
                            date: date,
                            format: format
                        )
                        guard let aggregateKey = try? ExportPathPlanner.canonicalPortablePathKey(
                            aggregatePath
                        ) else { return false }
                        return aggregateKey == dailyNoteKey
                    }
                    if collides {
                        throw ExportError.dailyNotePathConflict(path: dailyNotePath)
                    }
                }
            } catch let error as ExportPathPlanner.PathValidationError {
                throw invalidExportPathError(error)
            }
        }

        if settings.archiveModeEnabled {
            let requestedArchiveDates = archiveDates ?? dates
            var entryPaths = settings.summaryOnlyModeEnabled ? [] : requestedArchiveDates.flatMap { date in
                settings.exportFormats.sorted(by: { $0.rawValue < $1.rawValue }).map {
                    archiveEntryPath(for: date, format: $0, settings: settings)
                }
            }
            entryPaths.append(contentsOf: rollupPaths)
            if settings.writesDataDictionary {
                entryPaths.append(HealthMdExportSchema.dataDictionaryFilename)
            }
            do {
                try ExportPathPlanner.validatePortableArtifactPaths(entryPaths)
            } catch let error as ExportPathPlanner.PathValidationError {
                throw invalidExportPathError(error)
            }

            let startDate = authoritativeRollupRange?.startDate
                ?? requestedArchiveDates.min()
                ?? Date()
            let endDate = authoritativeRollupRange?.endDate
                ?? requestedArchiveDates.max()
                ?? startDate
            let archivePath = [
                effectiveHealthSubfolder,
                Self.archiveFilename(
                    startDate: startDate,
                    endDate: endDate,
                    timeZone: settings.exportTimeZoneOverride
                )
            ].filter { !$0.isEmpty }.joined(separator: "/")
            var destinationPaths = [archivePath]
            if settings.dailyNoteInjection.enabled {
                destinationPaths.append(contentsOf: dates.map {
                    ExportPathPlanner.dailyNoteRelativePath(
                        settings: settings.dailyNoteInjection,
                        date: $0,
                        timeZone: settings.exportTimeZoneOverride ?? .current
                    )
                })
            }
            try validateExportArtifactPaths(destinationPaths, vaultURL: vaultURL)
            return
        }

        var artifactPaths: [String] = []
        if settings.writesDailyAggregateFiles {
            artifactPaths.append(contentsOf: dates.flatMap { date in
                settings.exportFormats.sorted(by: { $0.rawValue < $1.rawValue }).map {
                    ExportPathPlanner.aggregateRelativePath(
                        healthSubfolder: effectiveHealthSubfolder,
                        settings: settings,
                        date: date,
                        format: $0
                    )
                }
            })
        }
        if settings.dailyNoteInjection.enabled {
            artifactPaths.append(contentsOf: dates.map {
                ExportPathPlanner.dailyNoteRelativePath(
                    settings: settings.dailyNoteInjection,
                    date: $0,
                    timeZone: settings.exportTimeZoneOverride ?? .current
                )
            })
        }
        artifactPaths.append(contentsOf: rollupPaths)
        if settings.writesDataDictionary && !settings.dailyNotesOnlyModeEnabled {
            artifactPaths.append(
                ExportPathPlanner.dataDictionaryRelativePath(
                    healthSubfolder: effectiveHealthSubfolder
                )
            )
        }
        try validateExportArtifactPaths(artifactPaths, vaultURL: vaultURL)
    }

    func preflightExportArtifactPaths(_ relativePaths: [String]) throws {
        guard destinationState == .available, let vaultURL else {
            throw unavailableExportError
        }
        let requiresSecurityScope = fileSystem is SystemFileSystem
        if requiresSecurityScope, !bookmarkResolver.startAccessing(vaultURL) {
            throw ExportError.accessDenied
        }
        defer {
            if requiresSecurityScope { bookmarkResolver.stopAccessing(vaultURL) }
        }
        try validateExportArtifactPaths(relativePaths, vaultURL: vaultURL)
    }

    private func validateExportArtifactPaths(
        _ relativePaths: [String],
        vaultURL: URL
    ) throws {
        guard !relativePaths.isEmpty else { return }
        do {
            if fileSystem is SystemFileSystem {
                try ExportPathPlanner.validateUniqueDestinationArtifactPaths(
                    vaultURL: vaultURL,
                    artifactRelativePaths: relativePaths
                )
            } else {
                try ExportPathPlanner.validatePortableArtifactPaths(relativePaths)
            }
        } catch let error as ExportPathPlanner.PathValidationError {
            throw invalidExportPathError(error)
        }
    }

    private func invalidExportPathError(
        _ error: ExportPathPlanner.PathValidationError
    ) -> ExportError {
        switch error {
        case .invalidRelativePath(let path),
             .destinationUnavailable(let path),
             .destinationOutsideVault(let path):
            return .invalidExportPath(path: path)
        }
    }

    private func ensureNoDailyNoteExportCollision(
        vaultURL: URL,
        healthSubfolder: String? = nil,
        date: Date,
        settings: AdvancedExportSettings
    ) throws {
        if let collision = ExportPathPlanner.dailyNoteExportCollision(
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder ?? self.healthSubfolder,
            settings: settings,
            date: date
        ) {
            throw ExportError.dailyNotePathConflict(path: collision.dailyNoteRelativePath)
        }
    }

    // MARK: - Per-Format Writer

    /// Freezes mutable render settings into an immutable write request on MainActor.
    /// The serialized filesystem transaction can then run safely on its utility queue.
    private static func plannedArtifactWriteRequest(
        _ artifact: NativeExportArtifact, fileURL: URL,
        writeMode: WriteMode, format: ExportFormat
    ) throws -> AggregateFileWriteRequest {
        let behavior: AggregateFileWriteBehavior = switch writeMode {
        case .append: .append
        case .update where format == .markdown: .mergeMarkdown
        case .update, .overwrite: .overwrite
        }
        switch artifact.content {
        case .file(let file):
            return AggregateFileWriteRequest(fileURL: fileURL, filename: fileURL.lastPathComponent,
                artifact: file, behavior: behavior)
        case .inline(let data):
            guard let content = String(data: data, encoding: .utf8) else {
                throw CocoaError(.fileWriteInapplicableStringEncoding)
            }
            return AggregateFileWriteRequest(fileURL: fileURL, filename: fileURL.lastPathComponent,
                newContent: content, behavior: behavior)
        }
    }

    private func makeAggregateFileWriteRequest(
        preparedExport: PreparedHealthDataExport,
        date: Date,
        format: ExportFormat,
        targetFolderURL: URL,
        settings: AdvancedExportSettings
    ) throws -> AggregateFileWriteRequest {
        let filename = settings.filename(for: date, format: format)
        let fileURL = ExportPathPlanner.fileURL(in: targetFolderURL, filename: filename)
        let behavior: AggregateFileWriteBehavior
        switch settings.writeMode {
        case .append:
            behavior = .append
        case .update where format == .markdown:
            behavior = .mergeMarkdown
        case .update, .overwrite:
            behavior = .overwrite
        }
        if format == .json || format == .csv {
            let artifactDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(
                "healthmd-export-artifacts-\(ProcessInfo.processInfo.processIdentifier)",
                isDirectory: true
            )
            return AggregateFileWriteRequest(
                fileURL: fileURL,
                filename: filename,
                artifact: try preparedExport.renderArtifact(
                    format: format,
                    in: artifactDirectory
                ),
                behavior: behavior
            )
        }
        return AggregateFileWriteRequest(
            fileURL: fileURL,
            filename: filename,
            newContent: try preparedExport.content(format: format, settings: settings),
            behavior: behavior
        )
    }

    private func writeOneFormat(
        preparedExport: PreparedHealthDataExport,
        date: Date,
        format: ExportFormat,
        targetFolderURL: URL,
        settings: AdvancedExportSettings,
        rootURL: URL,
        relativePath: String,
        destinationBinding: AppleVaultDestinationBinding?
    ) throws -> AggregateFileWriteOutcome {
        let request = try makeAggregateFileWriteRequest(
            preparedExport: preparedExport,
            date: date,
            format: format,
            targetFolderURL: targetFolderURL,
            settings: settings
        )
        return try aggregateFileWriter.writeSynchronously(secureRequest(
            request,
            rootURL: rootURL,
            relativePath: relativePath,
            binding: destinationBinding
        ))
    }

    private func writeOneFormatOffMain(
        preparedExport: PreparedHealthDataExport,
        date: Date,
        format: ExportFormat,
        targetFolderURL: URL,
        settings: AdvancedExportSettings,
        rootURL: URL,
        relativePath: String,
        destinationBinding: AppleVaultDestinationBinding?
    ) async throws -> AggregateFileWriteOutcome {
        let request = try makeAggregateFileWriteRequest(
            preparedExport: preparedExport,
            date: date,
            format: format,
            targetFolderURL: targetFolderURL,
            settings: settings
        )
        return try await aggregateFileWriter.write(secureRequest(
            request,
            rootURL: rootURL,
            relativePath: relativePath,
            binding: destinationBinding
        ))
    }

    private func individualEntriesBaseFolderURL(
        vaultURL: URL,
        healthSubfolder: String? = nil,
        date: Date,
        settings: AdvancedExportSettings
    ) -> URL {
        ExportPathPlanner.aggregateFolderURL(
            vaultURL: vaultURL,
            healthSubfolder: healthSubfolder ?? self.healthSubfolder,
            settings: settings,
            date: date,
            format: settings.organizeFormatsIntoFolders ? .markdown : nil
        )
    }

    private func preferredPresentationFile(
        in writtenFiles: [WrittenAggregateFile]
    ) -> WrittenAggregateFile? {
        let preferredFormats: [ExportFormat] = [.markdown, .obsidianBases, .json, .csv]
        for format in preferredFormats {
            if let file = writtenFiles.first(where: { $0.format == format }) {
                return file
            }
        }
        return writtenFiles.first
    }

    private func statusPathSummary(for writtenFiles: [WrittenAggregateFile]) -> String {
        guard !writtenFiles.isEmpty else { return "" }

        let folderToFilenames = Dictionary(grouping: writtenFiles) { file in
            Self.parentPath(for: file.relativePath)
        }.mapValues { files in
            files.map { $0.filename }
        }

        if folderToFilenames.count == 1,
           let folder = folderToFilenames.keys.first,
           let filenames = folderToFilenames[folder] {
            let prefix = folder.isEmpty ? "" : folder + "/"
            return prefix + filenames.joined(separator: ", ")
        }

        return writtenFiles.map { $0.relativePath }.joined(separator: ", ")
    }

    private static func parentPath(for relativePath: String) -> String {
        let components = relativePath.split(separator: "/").map(String.init)
        guard components.count > 1 else { return "" }
        return components.dropLast().joined(separator: "/")
    }

    // MARK: - Individual Entry Export

    private struct IndividualEntryExportOutcome {
        let fileCount: Int
        let coverageGapFailures: [ExportPartialFailure]
    }

    /// Export individual timestamped entries for configured metrics
    private func exportIndividualEntries(
        from healthData: HealthData,
        to baseURL: URL,
        settings: AdvancedExportSettings
    ) throws -> IndividualEntryExportOutcome {
        let trackingSettings = settings.individualTracking

        // Extract samples that should be tracked individually
        let samples = individualExporter.extractIndividualSamples(
            from: healthData,
            settings: trackingSettings
        )

        // While the canonical archive is authoritative, a tracked metric with
        // no source records is silently empty by design. Surface the structural
        // causes as one aggregated warning instead of dropping them quietly.
        var coverageGapFailures: [ExportPartialFailure] = []
        if healthData.healthKitRecordArchive != nil {
            let gaps = individualExporter.coverageGaps(
                emittedSamples: samples,
                from: healthData,
                settings: trackingSettings,
                metricSelection: settings.metricSelection
            )
            if !gaps.isEmpty {
                coverageGapFailures = [coverageGapFailure(gaps: gaps, for: healthData)]
            }
        }

        guard !samples.isEmpty else { return IndividualEntryExportOutcome(
            fileCount: 0,
            coverageGapFailures: coverageGapFailures
        ) }

        // Export the samples
        let fileCount = try individualExporter.exportIndividualEntries(
            samples: samples,
            to: baseURL,
            settings: trackingSettings,
            formatSettings: settings.formatCustomization
        )
        return IndividualEntryExportOutcome(
            fileCount: fileCount,
            coverageGapFailures: coverageGapFailures
        )
    }

    /// Formats one day's coverage gaps as a single deterministic warning.
    private func coverageGapFailure(
        gaps: [IndividualEntryExporter.IndividualEntryCoverageGap],
        for healthData: HealthData
    ) -> ExportPartialFailure {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.timeZone = healthData.timeContext.calendarTimeZone
        let entries = gaps
            .map { "\($0.metricID) \($0.localizedDescription)" }
            .joined(separator: "; ")
        return ExportPartialFailure(
            date: healthData.date,
            dataType: "Individual entries",
            dateRangeDescription: formatter.string(from: healthData.date),
            errorDescription: "Lossless records produced no individual entries for tracked metrics: \(entries)."
        )
    }
}

// MARK: - Errors

enum ExportError: LocalizedError, Equatable {
    case noVaultSelected
    case noHealthData
    case accessDenied
    case destinationChanged
    case markdownMergeRejected
    case frontmatterKeyConflict
    case noFormatsSelected
    case dailyNotePathConflict(path: String)
    case invalidExportPath(path: String)

    var errorDescription: String? {
        switch self {
        case .noVaultSelected:
            return String(localized: "Please select an Obsidian vault folder first")
        case .noHealthData:
            return String(localized: "No health data available for the selected date")
        case .accessDenied:
            return String(localized: "Cannot access the vault folder. Reconnect it in Files or re-select it.")
        case .destinationChanged:
            return String(localized: "The saved export folder now resolves to a different location. Health.md stopped before writing any files. Review the location in Files, then re-select the intended folder.")
        case .frontmatterKeyConflict:
            return FrontmatterConfiguration.keyConflictMessage
        case .markdownMergeRejected:
            return String(localized: "Health.md could not safely identify complete YAML properties in the existing Markdown file, so it left the file unchanged.")
        case .noFormatsSelected:
            return String(localized: "At least one export format must be selected")
        case .dailyNotePathConflict(let path):
            return String(localized: "Daily Note Injection target conflicts with export output: \(path). Change Output folder/filename or Daily Note Injection folder/filename.")
        case .invalidExportPath(let path):
            return String(localized: "Export path is unsafe or conflicts with another output: \(path). Change the output folder or filename before exporting.")
        }
    }
}
