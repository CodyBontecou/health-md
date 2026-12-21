#if os(iOS)
import StoreKit
import SwiftUI

/// Asks StoreKit for a rating at a calm foreground moment, with no custom pre-prompt.
///
/// `pending` is raised only by a visible full success: a manual export, or the user
/// dismissing a scheduled-export result. The request waits until `canPresent` (no
/// export, paywall, alert, partial notice or sheet, onboarding done) has held for a
/// short delay with the scene active, then asks only if `ReviewManager` says the
/// usage threshold and cooldown allow it. Anything that interrupts the delay
/// cancels it; leaving the foreground drops the pending moment.
///
/// A second, return-visit moment is armed while the scene is active until this
/// process has evaluated it once: someone whose latest full success was on an
/// earlier day (free tier included) may be asked at the first calm moment of the
/// launch (`ReviewManager.isEligibleForReturnVisitReview`). If the app leaves the
/// foreground before that moment, it is armed again on the next activation.
private struct ReviewPromptModifier: ViewModifier {
    @Binding var pending: Bool
    let canPresent: Bool

    @State private var returnVisitPending = false

    @Environment(\.requestReview) private var requestReview
    @Environment(\.scenePhase) private var scenePhase

    static let settleDelay: Duration = .milliseconds(1200)

    private var isPresentationAllowed: Bool {
        #if DEBUG
        if MarketingCapture.isActive { return false }
        if TestMode.isUITesting {
            return ["eligible", "returnVisit"].contains(TestMode.reviewPromptScenario ?? "")
        }
        #else
        if TestMode.isUITesting { return false }
        #endif
        return true
    }

    private var isReady: Bool {
        (pending || returnVisitPending) && canPresent && scenePhase == .active && isPresentationAllowed
    }

    private func armReturnVisitIfNeeded() {
        guard scenePhase == .active, !ReviewManager.shared.hasEvaluatedReturnVisit else { return }
        returnVisitPending = true
    }

    func body(content: Content) -> some View {
        content
            .task(id: isReady) {
                guard isReady else { return }
                do {
                    try await Task.sleep(for: Self.settleDelay)
                } catch {
                    return
                }
                let manager = ReviewManager.shared
                let afterSuccess = pending && manager.isEligibleForReviewRequest
                let returnVisit = returnVisitPending && manager.isEligibleForReturnVisitReview
                if returnVisitPending { manager.markReturnVisitEvaluated() }
                pending = false
                returnVisitPending = false
                guard afterSuccess || returnVisit else { return }
                manager.didRequestReview()
                requestReview()
            }
            .onAppear { armReturnVisitIfNeeded() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background {
                    pending = false
                    returnVisitPending = false
                }
                if phase == .active { armReturnVisitIfNeeded() }
            }
            #if DEBUG
            .onAppear {
                if TestMode.isUITesting, TestMode.reviewPromptScenario == "eligible" {
                    ReviewManager.shared.seedEligibleForTesting()
                }
                if TestMode.isUITesting, TestMode.reviewPromptScenario == "returnVisit" {
                    ReviewManager.shared.seedReturnVisitForTesting()
                }
            }
            #endif
    }
}

extension View {
    /// Requests an App Store rating after a visible full success when nothing else
    /// is on screen. See `ReviewPromptModifier`.
    func reviewPrompt(pending: Binding<Bool>, canPresent: Bool) -> some View {
        modifier(ReviewPromptModifier(pending: pending, canPresent: canPresent))
    }
}
#endif
