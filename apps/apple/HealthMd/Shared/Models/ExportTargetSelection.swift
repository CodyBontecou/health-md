import Foundation

/// User-selected destination for manual exports initiated from iOS.
enum ExportTargetSelection: String, CaseIterable, Codable, Equatable, Identifiable {
    case localIPhoneFolder
    case connectedMac
    case apiEndpoint
    case googleDrive
    case agentDataGateway
    /// The person's own myself.md account, signed in per automation.
    case myselfMd

    static let storageKey = "exportTargetSelection"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .localIPhoneFolder:
            return "Local iPhone Folder"
        case .connectedMac:
            return "Connected Mac"
        case .apiEndpoint:
            return "API Endpoint"
        case .googleDrive:
            return "Google Drive"
        case .agentDataGateway:
            // Terminology is identical on Android; do not relabel.
            return "Agent Data gateway"
        case .myselfMd:
            // Product name; never translated or capitalized.
            return "Health.md Cloud"
        }
    }

    var requiresNetworkForScheduledExport: Bool {
        switch self {
        case .localIPhoneFolder:
            return false
        case .connectedMac, .apiEndpoint, .googleDrive, .agentDataGateway, .myselfMd:
            return true
        }
    }
}

/// Pure export gating helper so UI and tests share the same target-specific rules.
struct ExportTargetReadiness {
    static func canExport(
        isHealthKitAuthorized: Bool,
        hasSelectedFormat: Bool,
        dailyNotesOnlyModeEnabled: Bool = false,
        target: ExportTargetSelection,
        hasLocalFolder: Bool,
        canExportToConnectedMac: Bool,
        apiEndpointConfigured: Bool = false,
        googleDriveReady: Bool = false,
        agentDataGatewayConfigured: Bool = false,
        myselfMdConnected: Bool = false
    ) -> Bool {
        guard isHealthKitAuthorized else { return false }

        switch target {
        case .localIPhoneFolder:
            return (hasSelectedFormat || dailyNotesOnlyModeEnabled) && hasLocalFolder
        case .connectedMac:
            return (hasSelectedFormat || dailyNotesOnlyModeEnabled) && canExportToConnectedMac
        case .apiEndpoint:
            // API destinations cannot resolve or mutate a filesystem daily note.
            return hasSelectedFormat && !dailyNotesOnlyModeEnabled && apiEndpointConfigured
        case .googleDrive:
            return (hasSelectedFormat || dailyNotesOnlyModeEnabled) && googleDriveReady
        case .agentDataGateway:
            // The gateway uploads the export's JSON artifacts; it cannot
            // resolve or mutate a filesystem daily note.
            return hasSelectedFormat && !dailyNotesOnlyModeEnabled && agentDataGatewayConfigured
        case .myselfMd:
            // The format is fixed to records for myself.md, so no format check.
            return myselfMdConnected
        }
    }
}
