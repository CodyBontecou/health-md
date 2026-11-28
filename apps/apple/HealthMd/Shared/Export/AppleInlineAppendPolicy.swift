import Foundation

nonisolated enum AppleInlineAppendPolicy {
    enum Action: String {
        case create
        case keep
        case append

        var nativeDescription: String {
            switch self {
            case .create: "Exported to"
            case .keep: "Already present in"
            case .append: "Appended to"
            }
        }
    }

    static func plan(existing: String?, incoming: String) -> (action: Action, content: String) {
        guard let existing else { return (.create, incoming) }
        let block = "\n\n" + incoming
        if existing == incoming || existing.hasSuffix(block) {
            return (.keep, existing)
        }
        return (.append, existing + block)
    }
}
