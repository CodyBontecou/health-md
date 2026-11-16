#if os(macOS)
import HealthMdJavaScriptHost

/// Explicit read-only migration preview; production registry/export authority stays pinned.
enum HealthMdTypeScriptRegistryPreview {
    nonisolated static func appleSnapshotBytes() throws -> String {
        let host = try HealthMdJavaScriptHost()
        defer { host.dispose() }
        let request = #"{"profile_id":"apple_health_data_v8","registry_version":1,"registry_sha256":"\#(HealthMetrics.registrySHA256)"}"#
        return try host.evaluateRegistryRequest(request)
    }
}
#endif
