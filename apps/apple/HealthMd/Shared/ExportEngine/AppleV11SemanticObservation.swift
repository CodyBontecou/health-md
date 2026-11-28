#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
import CryptoKit
import Foundation
import HealthMdJavaScriptHost

nonisolated protocol AppleV11SemanticBatchObserver: Sendable {
    func accept(_ batch: Data) throws -> Data
    func close()
}

nonisolated struct AppleV11SemanticObservationCancellation: Sendable {
    fileprivate let hostToken = HealthMdAppleV11SleepRangeCancellation()

    func cancel() { hostToken.cancel() }
}

/// Private opt-in diagnostics consist solely of bounded batch counts. The planner
/// always returns the incumbent Rust bytes and uses the same export pin.
nonisolated struct AppleV11SemanticObservation: Sendable {
    enum Outcome: Equatable, Sendable {
        case declinedScope
        case matched(batches: Int)
        case mismatch(batch: Int)
        case unavailable(batch: Int?)
        case cancelled
        case incumbentFailed
    }

    typealias Factory = @Sendable (Data, AppleV11SemanticObservationCancellation) throws -> any AppleV11SemanticBatchObserver
    typealias Record = @Sendable (Outcome) -> Void

    let make: Factory
    let record: Record

    init(
        make: @escaping Factory = { configuration, cancellation in
            try AppleV11JavaScriptSemanticObserver(configuration: configuration, cancellation: cancellation)
        },
        record: @escaping Record
    ) {
        self.make = make
        self.record = record
    }

    func start(
        configuration: Data, batches: [Data], cancellation: AppleV11SemanticObservationCancellation
    ) -> AppleV11SemanticComparison? {
        guard !Task.isCancelled else {
            record(.cancelled)
            return nil
        }
        guard Self.admits(configuration: configuration, batches: batches) else {
            record(.declinedScope)
            return nil
        }
        do {
            let observer = try make(configuration, cancellation)
            return AppleV11SemanticComparison(observer: observer, record: record, batchCount: batches.count)
        } catch {
            record(Task.isCancelled ? .cancelled : .unavailable(batch: nil))
            return nil
        }
    }

    /// Admit only the retained synthetic F capture and 31-day UTC transcript.
    private static func admits(configuration: Data, batches: [Data]) -> Bool {
        if configuration.count == 553, batches.count == 2, batches[0].count == 767, batches[1].count == 195 {
            return digest(configuration) == "e1487fbb64116acf3eb6614a828e36589b021e557e2b7c5eff3bbe6529b9dcfb"
                && digest(batches[0]) == "cc01e3ce9c646ebf944d8a324751f920754cbea0e6d70eb0ed81f604fd9654f4"
                && digest(batches[1]) == "9048d77d4e04a81564b78a3bb4fc0dfacddbe9507201d24084fc5bfd3d6ff017"
        }

        guard configuration.count == 628 else { return false }
        // Check the ordered frame boundaries before hashing the stream.
        let frameSizes = Array(repeating: 851, count: 9) + [852] + Array(repeating: 853, count: 20) + [852]
        guard batches.count == frameSizes.count,
              zip(batches, frameSizes).allSatisfy({ batch, size in batch.count == size }),
              digest(configuration) == "d07cf217e48d67d5277bc72299030afe6c72bd55b4cd00fe5b9a3b0710fec66e" else { return false }
        let stream = batches.reduce(into: SHA256()) { $0.update(data: $1) }
        return hexDigest(stream.finalize()) == "a9d8fd0bb71f6b281f8163b875782e5445155a7332e031c09c6010c5350f5ad9"
    }

    private static func digest(_ bytes: Data) -> String {
        hexDigest(SHA256.hash(data: bytes))
    }

    private static func hexDigest(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }
}

/// Local to the existing detached incumbent worker. No raw bytes outlive a call.
nonisolated final class AppleV11SemanticComparison {
    private var observer: (any AppleV11SemanticBatchObserver)?
    private let record: AppleV11SemanticObservation.Record
    private let batchCount: Int
    private var matches = 0

    init(observer: any AppleV11SemanticBatchObserver, record: @escaping AppleV11SemanticObservation.Record, batchCount: Int) {
        self.observer = observer
        self.record = record
        self.batchCount = batchCount
    }

    func accept(_ batch: Data, incumbent: Data) {
        guard let observer else { return }
        guard !Task.isCancelled else {
            stop(.cancelled)
            return
        }
        do {
            let actual = try observer.accept(batch)
            if Task.isCancelled {
                stop(.cancelled)
            } else if actual == incumbent {
                matches += 1
            } else {
                stop(.mismatch(batch: matches))
            }
        } catch {
            stop(Task.isCancelled ? .cancelled : .unavailable(batch: matches))
        }
    }

    func finish() {
        if Task.isCancelled {
            stop(.cancelled)
        } else if matches == batchCount {
            stop(.matched(batches: matches))
        } else {
            stop(.unavailable(batch: matches))
        }
    }

    func abandon(cancelled: Bool) {
        stop(cancelled ? .cancelled : .incumbentFailed)
    }

    private func stop(_ outcome: AppleV11SemanticObservation.Outcome) {
        guard let observer else { return }
        self.observer = nil
        observer.close()
        record(outcome)
    }
}

private nonisolated struct AppleV11JavaScriptSemanticObserver: AppleV11SemanticBatchObserver {
    let host: HealthMdAppleV11SleepRangeSessionHost
    let cancellation: AppleV11SemanticObservationCancellation

    init(configuration: Data, cancellation: AppleV11SemanticObservationCancellation) throws {
        host = try HealthMdAppleV11SleepRangeSessionHost(configuration: configuration)
        self.cancellation = cancellation
    }

    func accept(_ batch: Data) throws -> Data {
        try host.accept(batch, cancellation: cancellation.hostToken)
    }

    func close() { host.close() }
}
#endif
