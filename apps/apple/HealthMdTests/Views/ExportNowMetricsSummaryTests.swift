#if os(iOS)
import XCTest
@testable import HealthMd

/// ExportNowG's metrics row (#588): the count and categories of the active profile's selection.
@MainActor
final class ExportNowMetricsSummaryTests: XCTestCase {
    private func selection(_ ids: Set<String>) -> MetricSelectionSnapshot {
        MetricSelectionSnapshot(enabledMetricIDs: ids, enabledCategoryIDs: [])
    }

    func testNoMetricsSaysSoClearly() {
        XCTAssertEqual(ExportNowMetricsSummary.text(selection([])), "No metrics selected")
        XCTAssertEqual(ExportNowMetricsSummary.enabledCount(selection([])), 0)
    }

    func testOneMetricIsSingular() {
        XCTAssertEqual(ExportNowMetricsSummary.text(selection(["steps"])), "1 metric: Activity")
    }

    func testCategoriesFollowMetricsPageOrder() {
        let text = ExportNowMetricsSummary.text(selection(["heart_rate_avg", "steps", "sleep_total"]))
        XCTAssertEqual(text, "3 metrics: Sleep, Activity, Heart")
    }

    func testLongCategoryListIsCutOff() {
        let ids: Set<String> = ["sleep_total", "steps", "heart_rate_avg", "respiratory_rate", "weight"]
        let text = ExportNowMetricsSummary.text(selection(ids))
        XCTAssertTrue(text.hasPrefix("5 metrics: "), text)
        XCTAssertTrue(text.hasSuffix(", …"), text)
        XCTAssertEqual(ExportNowMetricsSummary.categories(selection(ids)).count, 5)
    }

    /// Stale or unknown IDs aren't exported, so they aren't counted.
    func testUnknownMetricsAreNotCounted() {
        XCTAssertEqual(ExportNowMetricsSummary.text(selection(["not_a_metric"])), "No metrics selected")
        XCTAssertEqual(ExportNowMetricsSummary.enabledCount(selection(["steps", "not_a_metric"])), 1)
    }

    /// A new profile's default selection names its count and is cut off.
    func testDefaultSelectionMatchesMetricsPageCount() {
        let state = MetricSelectionState()
        let snapshot = MetricSelectionSnapshot.from(state)
        XCTAssertEqual(ExportNowMetricsSummary.enabledCount(snapshot), state.totalEnabledCount)
        XCTAssertTrue(ExportNowMetricsSummary.text(snapshot).hasPrefix("\(state.totalEnabledCount) metrics: "))
    }
}
#endif
