import SwiftUI

@main
struct HealthMdWatchApp: App {
    init() {
        WatchSyncConnectivity.shared.activate()
    }

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                WatchDashboardView()
            }
        }
    }
}
