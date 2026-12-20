#if os(iOS)
import XCTest
@testable import HealthMd

@MainActor
final class IPhoneStaleExportStateTests: XCTestCase {
    func testStaleActiveRequestIsClearedOnConnect() {
        let handler = IPhoneExportRequestHandler()
        let now = Date()
        handler.beginActiveRequestForTesting(
            UUID(),
            startedAt: now.addingTimeInterval(-IPhoneExportRequestHandler.staleActiveRequestLifetime - 1)
        )
        XCTAssertTrue(handler.clearStaleActiveRequest(now: now))
        XCTAssertFalse(handler.hasActiveRequest)
    }

    func testFreshActiveRequestIsKept() {
        let handler = IPhoneExportRequestHandler()
        let now = Date()
        handler.beginActiveRequestForTesting(UUID(), startedAt: now.addingTimeInterval(-60))
        XCTAssertFalse(handler.clearStaleActiveRequest(now: now))
        XCTAssertTrue(handler.hasActiveRequest)
    }

    func testResetLingeringStateClearsActiveRequest() {
        let handler = IPhoneExportRequestHandler()
        handler.beginActiveRequestForTesting(UUID(), startedAt: Date())
        handler.resetLingeringState()
        XCTAssertFalse(handler.hasActiveRequest)
    }
}
#endif
