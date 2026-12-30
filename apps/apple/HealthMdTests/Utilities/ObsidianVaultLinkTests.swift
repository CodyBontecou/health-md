#if os(iOS)
import XCTest
@testable import HealthMd

final class ObsidianVaultLinkTests: XCTestCase {
    private func folder(_ path: String) -> URL {
        URL(fileURLWithPath: path, isDirectory: true)
    }

    private func entry(
        target: ExportTargetSelection? = .localIPhoneFolder,
        label: String? = nil,
        successCount: Int = 1,
        fileCount: Int? = 1,
        dailyNoteUpdateCount: Int = 0
    ) -> ExportHistoryEntry {
        ExportHistoryEntry(
            source: .manual, success: true, dateRangeStart: Date(), dateRangeEnd: Date(),
            successCount: successCount, totalCount: 2, targetLabel: label, exportTarget: target,
            fileCount: fileCount, dailyNoteUpdateCount: dailyNoteUpdateCount
        )
    }

    // MARK: URL

    /// The same links Android builds with Uri.encode.
    func testURLPercentEncodesTheFolderName() {
        let expected = [
            "Vault": "obsidian://open?vault=Vault",
            "My Health Vault": "obsidian://open?vault=My%20Health%20Vault",
            "健康": "obsidian://open?vault=%E5%81%A5%E5%BA%B7",
            "Здоровье": "obsidian://open?vault=%D0%97%D0%B4%D0%BE%D1%80%D0%BE%D0%B2%D1%8C%D0%B5",
            "A&B=C+D #1": "obsidian://open?vault=A%26B%3DC%2BD%20%231",
            "50%": "obsidian://open?vault=50%25"
        ]
        for (name, link) in expected {
            XCTAssertEqual(ObsidianVaultLink.url(folder: folder("/tmp").appendingPathComponent(name)).absoluteString, link)
        }
    }

    func testURLWithoutAFolderNameOpensObsidian() {
        XCTAssertEqual(ObsidianVaultLink.url(folder: nil).absoluteString, "obsidian://open")
        XCTAssertEqual(ObsidianVaultLink.url(folder: folder("/")).absoluteString, "obsidian://open")
    }

    func testFolderInsideAnObsidianVaultUsesTheVaultName() {
        let iCloud = "/private/var/mobile/Library/Mobile Documents/iCloud~md~obsidian/Documents"
        let onDevice = "/private/var/mobile/Containers/Data/Application/0F1E2D3C-0000-4000-8000-000000000000/Documents"
        for documents in [iCloud, onDevice] {
            XCTAssertEqual(ObsidianVaultLink.vaultName(for: folder("\(documents)/My Vault")), "My Vault")
            XCTAssertEqual(ObsidianVaultLink.vaultName(for: folder("\(documents)/My Vault/Journal/Health")), "My Vault")
            // Obsidian's own Documents folder holds vaults but isn't one.
            XCTAssertNil(ObsidianVaultLink.vaultName(for: folder(documents)))
        }
    }

    func testFolderElsewhereUsesItsOwnName() {
        XCTAssertEqual(
            ObsidianVaultLink.vaultName(for: folder("/private/var/mobile/Library/Mobile Documents/com~apple~CloudDocs/Notes/Health")),
            "Health"
        )
        XCTAssertEqual(
            ObsidianVaultLink.vaultName(for: folder("/private/var/mobile/Containers/Shared/AppGroup/ID/File Provider Storage/Notes")),
            "Notes"
        )
    }

    // MARK: Visibility

    func testOfferedOnlyForExportsToAFolderOnThisDevice() {
        for target in ExportTargetSelection.allCases {
            XCTAssertEqual(
                ObsidianVaultLink.isOffered(for: entry(target: target), folder: folder("/tmp/Vault"), obsidianInstalled: true),
                target == .localIPhoneFolder,
                target.rawValue
            )
        }
    }

    func testRunsRecordedWithoutATargetAreFolderRunsUnlessLabeled() {
        let vault = folder("/tmp/Vault")
        XCTAssertTrue(ObsidianVaultLink.isOffered(for: entry(target: nil), folder: vault, obsidianInstalled: true))
        // How an iPhone-to-Mac export is recorded.
        XCTAssertFalse(ObsidianVaultLink.isOffered(for: entry(target: nil, label: "Studio Mac"), folder: vault, obsidianInstalled: true))
    }

    func testHiddenWithoutObsidianOrAFolder() {
        XCTAssertFalse(ObsidianVaultLink.isOffered(for: entry(), folder: folder("/tmp/Vault"), obsidianInstalled: false))
        XCTAssertFalse(ObsidianVaultLink.isOffered(for: entry(), folder: nil, obsidianInstalled: true))
    }

    func testHiddenWhenTheRunWroteNothing() {
        let vault = folder("/tmp/Vault")
        XCTAssertFalse(ObsidianVaultLink.isOffered(for: entry(fileCount: 0), folder: vault, obsidianInstalled: true))
        XCTAssertFalse(ObsidianVaultLink.isOffered(for: entry(successCount: 0, fileCount: nil), folder: vault, obsidianInstalled: true))
        XCTAssertTrue(ObsidianVaultLink.isOffered(for: entry(fileCount: nil), folder: vault, obsidianInstalled: true))
        XCTAssertTrue(ObsidianVaultLink.isOffered(for: entry(fileCount: 0, dailyNoteUpdateCount: 1), folder: vault, obsidianInstalled: true))
    }

    /// canOpenURL is always false for a scheme the app doesn't declare. The host is the app.
    func testAppDeclaresTheObsidianScheme() {
        let schemes = Bundle.main.object(forInfoDictionaryKey: "LSApplicationQueriesSchemes") as? [String]
        XCTAssertEqual(schemes, ["obsidian"])
    }
}
#endif
