import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The demo is plain browser JavaScript without type declarations.
import { acknowledgeReport, answerRequest, coverage, createDemo, openReport, reportOf, reportsNewestFirst, reportStatus, requestOf, requestStatus, reviewReport, sendReport, sendRequest, skipToEnd, toCsv } from "../demo/model.js";

const now = new Date(2031, 2, 5, 14, 30);

describe("sales demo", () => {
  it("shows the same readings every time, none in the future", () => {
    expect(createDemo(now)).toEqual(createDemo(now));
    const early = new Date(2031, 2, 5, 0, 10);
    const demo = createDemo(early);
    for (const report of demo.reports) for (const reading of report.readings) expect(reading.at.getTime()).toBeLessThan(report.receivedAt.getTime());
    for (const item of demo.activity) expect(item.at.getTime()).toBeLessThanOrEqual(early.getTime());
  });

  it("goes from a request to a report, and only after the patient agrees and sends", () => {
    const demo = createDemo(now);
    const request = sendRequest(demo, { patientId: "jules", days: 7, times: "morning_evening", reason: "pre_visit", note: "" });
    skipToEnd(demo, request.id);
    expect(sendReport(demo, request.id)).toBeNull();
    answerRequest(demo, request.id, true);
    expect(requestStatus(demo, request)).toBe("Day 1 of 7");
    expect(sendReport(demo, request.id)).toBeNull();
    skipToEnd(demo, request.id);
    const report = sendReport(demo, request.id)!;
    expect(sendReport(demo, request.id)).toBeNull();
    expect(reportsNewestFirst(demo)[0]).toBe(report);
    expect(coverage(request, report.readings)).toMatchObject({ asked: 14, withReading: 13 });
  });

  it("shares nothing when the patient says no", () => {
    const demo = createDemo(now); const before = demo.reports.length;
    const request = sendRequest(demo, { patientId: "noor", days: 3, times: "evening", reason: "pre_visit", note: "" });
    answerRequest(demo, request.id, false); skipToEnd(demo, request.id);
    expect(sendReport(demo, request.id)).toBeNull();
    expect(demo.reports).toHaveLength(before);
    expect(requestOf(demo, request.id).status).toBe("declined");
  });

  it("keeps opened, acknowledged and reviewed apart", () => {
    const demo = createDemo(now); const { id } = reportsNewestFirst(demo)[0]!;
    openReport(demo, id); expect(reportStatus(reportOf(demo, id))).toBe("Opened");
    reviewReport(demo, id); expect(reportOf(demo, id).acknowledgedAt).toBeNull();
    acknowledgeReport(demo, id); expect(reportStatus(reportOf(demo, id))).toBe("Reviewed");
  });

  it("exports every reading", () => {
    const report = createDemo(now).reports[0]!;
    expect(toCsv(report).trim().split("\r\n")).toHaveLength(report.readings.length + 1);
  });

  it("makes no network call and never judges a reading", async () => {
    const source = (await Promise.all(["index.html", "app.js", "model.js", "chart.js"].map(file => readFile(resolve(import.meta.dirname, "../demo", file), "utf8")))).join("\n");
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/);
    expect(source).toContain("connect-src 'none'");
    expect(source).not.toMatch(/hypertens|abnormal|too high|too low|complian|adheren|at risk/i);
  });
});
