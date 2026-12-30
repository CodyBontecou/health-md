#if os(iOS)
import Foundation

/// The hand-off from a finished folder export to the Obsidian app, as on Android.
enum ObsidianVaultLink {
    /// Opens Obsidian on its last vault. `canOpenURL` probes it too, so its scheme is listed
    /// under `LSApplicationQueriesSchemes` in Info.plist.
    static let appURL = URL(string: "obsidian://open")!

    /// Offered only when the run wrote something to a folder on this device; Drive, API,
    /// gateway and Mac exports leave nothing here for Obsidian to open.
    static func isOffered(
        for entry: ExportHistoryEntry,
        folder: URL?,
        obsidianInstalled: @autoclosure () -> Bool
    ) -> Bool {
        // A manual folder run is recorded without a target or label. A Mac run has no target
        // either, but is labeled with the Mac's name.
        let wroteHere = entry.exportTarget == .localIPhoneFolder
            || (entry.exportTarget == nil && entry.targetLabel == nil)
        guard folder != nil, wroteHere else { return false }
        // Older or partial records can lack an exact file total.
        let wroteFiles = entry.fileCount.map { $0 > 0 } ?? (entry.successCount > 0)
        return (wroteFiles || entry.dailyNoteUpdateCount > 0) && obsidianInstalled()
    }

    static func url(folder: URL?) -> URL {
        guard let vault = folder.flatMap(vaultName(for:)),
              var components = URLComponents(url: appURL, resolvingAgainstBaseURL: false) else { return appURL }
        components.queryItems = [URLQueryItem(name: "vault", value: vault)]
        // URLComponents leaves "+" alone, which a query parser may read as a space.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.url ?? appURL
    }

    /// The vault a chosen folder belongs to. Obsidian keeps its vaults directly inside its
    /// Documents folder, in iCloud Drive or on the device, so a folder deeper in there resolves
    /// to the vault above it. Anywhere else the folder itself is taken as the vault. Nil when
    /// the path names no vault, such as Obsidian's own Documents folder.
    static func vaultName(for folder: URL) -> String? {
        let path = folder.standardizedFileURL.pathComponents
        if let documents = obsidianDocumentsIndex(in: path) {
            return path.indices.contains(documents + 1) ? path[documents + 1] : nil
        }
        return path.last.flatMap { $0 == "/" ? nil : $0 }
    }

    private static func obsidianDocumentsIndex(in path: [String]) -> Int? {
        let documents: Int
        if let container = path.firstIndex(of: "iCloud~md~obsidian") {
            documents = container + 1
        } else if let containers = path.firstIndex(of: "Containers"),
                  path.dropFirst(containers).starts(with: ["Containers", "Data", "Application"]) {
            // .../Containers/Data/Application/<app id>/Documents ("On My iPhone")
            documents = containers + 4
        } else {
            return nil
        }
        return path.indices.contains(documents) && path[documents] == "Documents" ? documents : nil
    }
}
#endif
