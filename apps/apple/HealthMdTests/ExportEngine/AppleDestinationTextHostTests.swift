#if DEBUG && os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT && !HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND
import Foundation
import XCTest
@testable import HealthMd

@MainActor
final class AppleDestinationTextHostTests: XCTestCase {
    func testSyntheticAppleDestinationTextHermesRoundTrips() async throws {
        typealias Host = AppleSyntheticDestinationTextHost
        let decomposed = "cafe\u{0301}"
        let canonical = "café"
        let crossed = "prior\r\n\n" + decomposed
        let text = "synthetic\r\n\u{0000}tail"
        let current = "---\r\nmanaged: old\r\nkeep: café\r\n---\r\n# Earlier\r\n## Notes\r\nuser\r\n"
        let generated = "---\nmanaged: cafe\u{0301}\n---\n# Current\n## Sleep\nsynthetic\u{0000}"
        let frontmatter = "---\r\nmanaged: cafe\u{0301}\r\nkeep: café\r\n---\r\n"
        let sections = "## Notes\r\nuser\r\n## Sleep\nsynthetic\u{0000}"
        let anchored = "---\r\nmanaged: &part old\r\nkeep: *part\r\n---\r\n## Notes\r\nuser"
        let cases: [(Host.Mode, String?, String, String, String?)] = [
            (.inlineAppend, nil, text, "create", text),
            (.inlineAppend, decomposed, canonical, "keep", decomposed),
            (.inlineAppend, crossed, canonical, "append", crossed + "\n\n" + canonical),
            (.inlineAppend, "", "", "keep", ""),
            (.markdownUpdate(preservePreamble: false), current, generated, "merged", frontmatter + "# Current\n" + sections),
            (.markdownUpdate(preservePreamble: true), current, generated, "merged", frontmatter + "# Earlier\r\n" + sections),
            (.markdownUpdate(preservePreamble: true), anchored, generated, "rejected", nil),
            (.markdownUpdate(preservePreamble: false), nil, text, "merged", text),
        ]
        for (mode, existing, incoming, action, expected) in cases {
            let decision = try await Host.plan(mode: mode, existing: existing, incoming: incoming)
            let result: (String, String?) = switch decision {
            case .create(let bytes): ("create", bytes)
            case .keep(let bytes): ("keep", bytes)
            case .append(let bytes): ("append", bytes)
            case .merged(let bytes): ("merged", bytes)
            case .rejected: ("rejected", nil)
            }
            XCTAssertEqual(result.0, action)
            XCTAssertEqual(result.1.map { Data($0.utf8) }, expected.map { Data($0.utf8) })
        }
    }

    func testSyntheticAppleDestinationTextHermesComparesNativeWriters() async throws {
        let decomposed = "cafe\u{0301}"
        let canonical = "café"
        let crossed = "prior\r\n\n" + decomposed
        let valid = "---\r\nmanaged: old\r\nkeep: café\r\n---\r\n# Earlier\r\n## Notes\r\nuser\r\n"
        let generated = "---\nmanaged: cafe\u{0301}\n---\n# Current\n## Sleep\nsynthetic\u{0000}"
        let merged = "---\r\nmanaged: cafe\u{0301}\r\nkeep: café\r\n---\r\n# Current\n## Notes\r\nuser\r\n## Sleep\nsynthetic\u{0000}"
        let anchored = "---\r\nmanaged: &part old\r\nkeep: *part\r\n---\r\n## Notes\r\nuser"
        let invalid = "---\n? [a, b]\n: old\n---\n"
        for secure in [false, true] {
            let refutedAction: String? = secure ? "Updated" : nil
            typealias WriteCase = (String?, VaultManager.SyntheticWriteSource, String?, String)
            let cases: [WriteCase] = [
                (nil, .inline(generated), "Exported to", generated),
                ("", .inline(generated), "Appended to", "\n\n" + generated),
                (decomposed, .inline(canonical), "Already present in", decomposed),
                (crossed, .inline(canonical), "Appended to", crossed + "\n\n" + canonical),
                (nil, .markdownUpdate(generated, asArtifact: false), "Exported to", generated),
                (valid, .markdownUpdate(generated, asArtifact: true), "Updated", merged),
                (anchored, .markdownUpdate(generated, asArtifact: false), refutedAction, anchored),
                (invalid, .markdownUpdate(generated, asArtifact: true), refutedAction, invalid),
            ]
            for (existing, incoming, action, bytes) in cases {
                let result = try await VaultManager.compareSyntheticDestinationText(
                    existing: existing.map { Data($0.utf8) }, incoming: incoming, secure: secure
                )
                XCTAssertEqual(result.comparison, .matched)
                XCTAssertEqual(result.action, action)
                XCTAssertEqual(result.output, Data(bytes.utf8))
            }
            let different = try await VaultManager.compareSyntheticDestinationText(
                existing: Data(decomposed.utf8), incoming: .inline(canonical), secure: secure
            ) { _, _, _ in .keep(canonical) }
            XCTAssertEqual(different.comparison, .different)
            XCTAssertEqual(different.action, "Already present in")
            XCTAssertEqual(different.output, Data(decomposed.utf8))
            let unavailable = try await VaultManager.compareSyntheticDestinationText(
                existing: Data(valid.utf8), incoming: .markdownUpdate(generated, asArtifact: true), secure: secure
            ) { _, _, _ in throw AppleSyntheticDestinationTextHost.Failure.unavailable }
            XCTAssertEqual(unavailable.comparison, .unavailable)
            XCTAssertEqual(unavailable.action, "Updated")
            XCTAssertEqual(unavailable.output, Data(merged.utf8))
        }
    }
}
#endif
