import Foundation

/// Duplicate detection for the byte-oriented Append writer.
nonisolated enum AppleFileBackedAppendPolicy {
    static let separator = Data([0x0a, 0x0a])

    enum Probe: Equatable {
        case wholeFile
        case appendedBlock(offset: UInt64)
        case none
    }

    static func duplicateProbe(destinationBytes: UInt64, sourceBytes: UInt64) -> Probe {
        if destinationBytes == sourceBytes { return .wholeFile }
        let block = sourceBytes.addingReportingOverflow(UInt64(separator.count))
        guard !block.overflow, destinationBytes >= block.partialValue else { return .none }
        return .appendedBlock(offset: destinationBytes - block.partialValue)
    }

    static func alreadyContains(existing: Data, incoming: Data) -> Bool {
        switch duplicateProbe(destinationBytes: UInt64(existing.count), sourceBytes: UInt64(incoming.count)) {
        case .wholeFile:
            return existing == incoming
        case .appendedBlock(let offset):
            let suffix = existing.dropFirst(Int(offset))
            return suffix.starts(with: separator) && suffix.dropFirst(separator.count) == incoming
        case .none:
            return false
        }
    }
}
