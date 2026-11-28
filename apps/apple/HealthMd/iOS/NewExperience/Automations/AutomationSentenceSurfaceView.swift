#if os(iOS)
import SwiftUI

extension AutomationSentence.Token {
    var editorTitle: String {
        switch self {
        case .when: String(localized: "When")
        case .range: String(localized: "Dates")
        case .metrics: String(localized: "Metrics")
        case .where: String(localized: "Where")
        case .formats: String(localized: "Formats")
        case .note: String(localized: "Daily note")
        }
    }
}

struct AutomationSentenceSurfaceView: View {
    let sentence: AutomationSentence
    var style: GlassTextStyle = .sentence
    var onToken: ((AutomationSentence.Token) -> Void)?

    #if DEBUG && targetEnvironment(simulator)
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.layoutDirection) private var layoutDirection
    @State private var accepted = false
    #endif

    var body: some View {
        #if DEBUG && targetEnvironment(simulator)
        if !dynamicTypeSize.isAccessibilitySize, HMDAutomationSentenceSurface.available(),
           let frame = AutomationSentenceSurfaceFrame.encode(
               sentence, direction: layoutDirection == .rightToLeft ? "rtl" : "ltr", editable: onToken != nil
           ) {
            VStack(alignment: .leading, spacing: 0) {
                if !accepted { native }
                MountedAutomationSurface(frame: frame, accepted: $accepted) { rawToken in
                    guard let token = AutomationSentence.Token(rawValue: rawToken), sentence.values[token] != nil else { return }
                    onToken?(token)
                }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .frame(height: accepted ? nil : 0)
                    .clipped()
                    .accessibilityHidden(!accepted)
            }
        } else {
            native
        }
        #else
        native
        #endif
    }

    private var native: some View {
        AutomationSentenceView(sentence: sentence, style: style, onToken: onToken)
    }
}

#if DEBUG && targetEnvironment(simulator)
enum AutomationSentenceSurfaceFrame {
    static func encode(_ sentence: AutomationSentence, direction: String, editable: Bool = true) -> String? {
        var expected: [[String]] = []
        for segment in sentence.segments {
            switch segment {
            case .text(let text):
                if expected.last?.first == "text" {
                    expected[expected.count - 1][1] += text
                } else if !text.isEmpty {
                    expected.append(["text", text])
                }
            case .token(let token, let value):
                expected.append(["choice", token.rawValue, value])
            }
        }
        var data: [String: Any] = [
            "template": sentence.template,
            "values": Dictionary(uniqueKeysWithValues: sentence.values.map { ($0.key.rawValue, $0.value) }),
            "emphasis": Dictionary(uniqueKeysWithValues: sentence.emphasis.map { ($0.key.rawValue, $0.value) }),
            "actions": editable ? Dictionary(uniqueKeysWithValues: sentence.values.keys.map { ($0.rawValue, $0.editorTitle) }) : [:],
            "expected": expected,
            "direction": direction,
        ]
        #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER
        func decode(_ text: String) -> [Any]? {
            try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any]
        }
        let style = editable ? "composer" : "summary"
        let output = sentence.outputComparison.flatMap { decode($0.request) }
        if let output, output.first as? String == (editable ? "output" : "summary-output") {
            data["\(style)Output"] = output
        }
        if sentence.rangeComparison != nil || sentence.timingComparison != nil || (editable && sentence.outputComparison != nil) {
            if editable, data["composerOutput"] == nil { return nil }
            guard let range = sentence.rangeComparison, let timing = sentence.timingComparison,
                  let rangeRequest = decode(range.request), rangeRequest.first as? String == (editable ? "range" : "summary-range"),
                  let timingRequest = decode(timing.request), timingRequest.first as? String == "timing",
                  timingRequest.count == 4, timingRequest[1] as? String == style,
                  let rangeExpected = decode(range.expected), let timingExpected = decode(timing.expected) else { return nil }
            data["\(style)Schedule"] = [rangeRequest, rangeExpected, timingRequest, timingExpected]
        }
        #endif
        guard let bytes = try? JSONSerialization.data(withJSONObject: data, options: [.sortedKeys]),
              bytes.count <= 16_384 else { return nil }
        return String(decoding: bytes, as: UTF8.self)
    }
}

struct MountedAutomationSurface: UIViewRepresentable {
    let frame: String
    @Binding var accepted: Bool
    let onChoice: (String) -> Void

    final class Coordinator {
        var handle: ((String) -> Void)?
        var accepted: Binding<Bool>?

        func update(_ value: Bool) {
            // updateUIView can invalidate an accepted revision during a SwiftUI update.
            DispatchQueue.main.async { [weak self] in self?.accepted?.wrappedValue = value }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let coordinator = context.coordinator
        coordinator.accepted = $accepted
        return HMDAutomationSentenceSurface(frameJSON: frame, rendered: { [weak coordinator] value in
            coordinator?.update(value)
        }, choice: { [weak coordinator] token in
            coordinator?.handle?(token)
        }) ?? UIView()
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.accepted = $accepted
        context.coordinator.handle = onChoice
        (view as? HMDAutomationSentenceSurface)?.update(frameJSON: frame)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        return uiView.sizeThatFits(CGSize(width: width, height: 10_000))
    }

    static func dismantleUIView(_ view: UIView, coordinator: Coordinator) {
        coordinator.handle = nil
        coordinator.update(false)
        (view as? HMDAutomationSentenceSurface)?.close()
    }
}
#endif
#endif
