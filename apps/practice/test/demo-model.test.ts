import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The demo is plain browser JavaScript without type declarations.
import { GROUPS, TOPICS, TYPES, typeOf, typesText, valueText } from "../demo/catalog.js";
// @ts-expect-error The demo is plain browser JavaScript without type declarations.
import { acknowledgeReport, answerRequest, chooseType, connectNewcomer, countEntries, coverage, createDemo, daysAreOver, everyType, noteFor, openReport, patientsByNextStep, reportOf, reportsNewestFirst, reportStatus, requestOf, requestStatus, reviewReport, sendReport, sendRequest, skipToEnd, sortRows, summarize, toCsv, playBack, take, toTable, undoAcknowledge, undoReview, written } from "../demo/model.js";
// @ts-expect-error The demo is plain browser JavaScript without type declarations.
import { fromOldHash, pageAt, pathOf, query } from "../demo/routes.js";

const now = new Date(2031, 2, 5, 14, 30);

describe("sales demo", () => {
  it("shows the same readings every time, none in the future", () => {
    expect(createDemo(now)).toEqual(createDemo(now));
    const early = new Date(2031, 2, 5, 0, 10);
    const demo = createDemo(early);
    for (const report of demo.reports) for (const entry of Object.values(report.data).flat() as { at: Date }[]) expect(entry.at.getTime()).toBeLessThan(report.receivedAt.getTime());
    for (const item of demo.activity) expect(item.at.getTime()).toBeLessThanOrEqual(early.getTime());
  });

  it("goes from a request to a report, and only after the patient agrees and sends", () => {
    const demo = createDemo(now);
    const request = sendRequest(demo, { patientId: "jules", types: ["blood_pressure", "steps"], days: 7, times: "morning_evening", reason: "pre_visit", note: "" });
    skipToEnd(demo, request.id);
    expect(sendReport(demo, request.id)).toBeNull();
    answerRequest(demo, request.id, true);
    expect(requestStatus(demo, request)).toBe("Day 1 of 7");
    expect(sendReport(demo, request.id)).toBeNull();
    skipToEnd(demo, request.id);
    const report = sendReport(demo, request.id)!;
    expect(sendReport(demo, request.id)).toBeNull();
    expect(reportsNewestFirst(demo)[0]).toBe(report);
    expect(coverage(request, report.data.blood_pressure)).toMatchObject({ asked: 14, withReading: 13 });
  });

  it("shares nothing when the patient says no", () => {
    const demo = createDemo(now); const before = demo.reports.length;
    const request = sendRequest(demo, { patientId: "noor", types: ["blood_pressure"], days: 3, times: "evening", reason: "pre_visit", note: "" });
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

  it("can take back a review or an acknowledgment, one without the other, and logs it", () => {
    const demo = createDemo(now); const { id } = reportsNewestFirst(demo)[0]!;
    acknowledgeReport(demo, id); reviewReport(demo, id); undoReview(demo, id);
    expect(reportStatus(reportOf(demo, id))).toBe("Acknowledged");
    undoAcknowledge(demo, id); undoAcknowledge(demo, id); expect(reportStatus(reportOf(demo, id))).toBe("Opened");
    expect(demo.activity.slice(-2).map((item: { what: string }) => item.what)).toEqual(["took back the review", "took back the acknowledgment"]);
  });

  it("puts every entry of every report in its table, with a column for each type", () => {
    for (const report of createDemo(now).reports as { data: Record<string, { pulse?: number | null }[]> }[]) {
      const { columns, rows } = toTable(report); const filled = (key: string) => rows.filter((row: { values: Record<string, unknown> }) => (row.values[key] ?? null) !== null).length;
      for (const [id, entries] of Object.entries(report.data)) {
        if (id !== "blood_pressure") { expect(filled(id), id).toBe(entries.length); continue; }
        expect(filled("blood_pressure.systolic")).toBe(entries.length); expect(filled("blood_pressure.diastolic")).toBe(entries.length);
        expect(filled("blood_pressure.pulse")).toBe(entries.filter(entry => entry.pulse !== null).length);
      }
      expect(new Set(columns.map((column: { type: { id: string } }) => column.type.id)).size).toBeGreaterThan(1);
      const lines = toCsv({ columns, rows }).trim().split("\r\n"); expect(lines).toHaveLength(rows.length + 1);
      const days = lines.slice(1).map((line: string) => line.slice(0, 10)); expect(days).toEqual([...days].sort());
    }
  });

  it("names every type in the spreadsheet's first line, and keeps two values at one moment", () => {
    const report = reportsNewestFirst(createDemo(now))[0]!; const csv = toCsv(toTable(report));
    expect(csv.split("\r\n")[0]).toBe('Date,Time,"Blood pressure, systolic (mmHg)","Blood pressure, diastolic (mmHg)",Pulse (bpm),Steps,Resting heart rate (bpm),Note');
    expect(csv).toContain("Blood pressure typed in by hand");
    const twice = { data: { steps: [{ at: now, timed: true, value: 1 }, { at: now, timed: true, value: 2 }], weight: [{ at: now, timed: true, value: 3 }] } };
    expect(toTable(twice).rows.map((row: { values: object }) => row.values)).toEqual([{ steps: 1, weight: 3 }, { steps: 2 }]);
  });

  it("sorts the table by any column, with blanks last both ways", () => {
    const { rows } = toTable(reportsNewestFirst(createDemo(now))[0]!, ["blood_pressure", "steps"]);
    for (const down of [false, true]) {
      const steps = sortRows(rows, "steps", down).map((row: { values: { steps?: number } }) => row.values.steps); const known = steps.filter((value: unknown) => value !== undefined) as number[];
      expect(steps.slice(0, known.length)).toEqual(known); expect(known).toEqual([...known].sort((a, b) => (down ? b - a : a - b))); expect(steps).toHaveLength(rows.length);
    }
    expect(sortRows(rows, "when", true)).toEqual([...rows].reverse());
  });

  it("has every type, with a value, in the example spreadsheet", () => {
    const { columns, rows } = toTable(everyType(now)); expect(columns).toHaveLength(TYPES.length + 2);
    for (const { key } of columns) expect(rows.some((row: { values: Record<string, unknown> }) => (row.values[key] ?? null) !== null), key).toBe(true);
    expect(toCsv({ columns, rows })).not.toMatch(/NaN|undefined|null/);
  });

  it("can ask for every type, and shows a value for whatever comes back", () => {
    expect(TYPES).toHaveLength(237); expect(new Set(TYPES.map((type: { id: string }) => type.id)).size).toBe(237);
    for (const type of TYPES) expect(GROUPS.some((group: { id: string }) => group.id === type.group)).toBe(true);
    for (const topic of TOPICS) for (const id of topic.types) expect(typeOf(id)).toBeDefined();
    for (const patientId of ["jules", "sasha"]) {
      const demo = createDemo(now); const request = sendRequest(demo, { patientId, types: TYPES.map((type: { id: string }) => type.id), days: 30, times: "all_readings", reason: "pre_visit", note: "" });
      answerRequest(demo, request.id, true); skipToEnd(demo, request.id); const report = sendReport(demo, request.id)!;
      for (const [id, entries] of Object.entries(report.data) as [string, object[]][]) for (const entry of entries) expect(valueText(typeOf(id), entry)).toMatch(/^(?!.*(NaN|undefined|null)).+$/);
      for (const id of request.unavailable) expect(report.data[id]).toBeUndefined();
      expect(request.unavailable.length).toBeGreaterThan(0);
    }
  });

  it("sends only what the patient left on", () => {
    const demo = createDemo(now); const types = ["steps", "weight", "symptom_headache"];
    const request = sendRequest(demo, { patientId: "jules", types, days: 7, times: "morning", reason: "pre_visit", note: "" });
    for (const id of types) chooseType(demo, request.id, id, false);
    answerRequest(demo, request.id, true); expect(request.status).toBe("invited");
    chooseType(demo, request.id, "steps", true); answerRequest(demo, request.id, true); chooseType(demo, request.id, "weight", true);
    skipToEnd(demo, request.id);
    expect(Object.keys(sendReport(demo, request.id)!.data)).toEqual(["steps"]);
    expect(request.declined).toEqual(["weight", "symptom_headache"]);
  });

  it("keeps a night's parts adding up", () => {
    const { data } = createDemo(now).reports.find((item: { patientId: string }) => item.patientId === "jules")!;
    data.sleep_total.forEach((entry: { value: number }, index: number) => expect(data.sleep_deep[index].value + data.sleep_rem[index].value + data.sleep_core[index].value).toBeCloseTo(entry.value, 5));
  });

  it("sums up numbers plainly, and never averages daily levels", () => {
    const pressure = [{ systolic: 120, diastolic: 80 }, { systolic: 131, diastolic: 90 }, { systolic: 140, diastolic: 70 }];
    expect(summarize(typeOf("blood_pressure"), pressure)).toEqual({ average: { systolic: 130, diastolic: 80 }, low: { systolic: 120, diastolic: 70 }, high: { systolic: 140, diastolic: 90 } });
    expect(summarize(typeOf("steps"), [{ value: 1000 }, { value: 2001 }])).toMatchObject({ average: { value: 1501 }, low: { value: 1000 } });
    expect(summarize(typeOf("resting_heart_rate"), [{ value: 60 }, { value: 70 }])).toEqual({ average: null, low: { value: 60 }, high: { value: 70 } });
    expect(summarize(typeOf("sleep_bedtime"), [{ text: "10:41 PM" }])).toBeNull();
  });

  it("puts the clinic's own next steps first, and lets a new patient join once", () => {
    const demo = createDemo(now);
    expect(patientsByNextStep(demo).slice(0, 2).map(({ next }: { next: { text: string } }) => next.text)).toEqual(["New report", "New report"]);
    connectNewcomer(demo); connectNewcomer(demo);
    expect(demo.patients).toHaveLength(7);
    expect(patientsByNextStep(demo)[2]).toMatchObject({ who: { id: "riley" }, next: { text: "Nothing asked yet" } });
  });

  it("knows when another patient's days ran out", () => {
    const demo = createDemo(now); const sasha = demo.requests.find((item: { patientId: string }) => item.patientId === "sasha")!;
    expect(daysAreOver(demo, sasha)).toBe(false);
    const request = sendRequest(demo, { patientId: "jules", types: ["steps"], days: 7, times: "morning", reason: "pre_visit", note: "" });
    answerRequest(demo, request.id, true); skipToEnd(demo, request.id);
    expect(daysAreOver(demo, sasha)).toBe(true);
  });

  it("suits a clinic in the United States, and only suggests the arm note for blood pressure", () => {
    expect(TYPES.filter((type: { unit: string }) => ["kg", "km", "cm", "km/h", "°C"].includes(type.unit))).toEqual([]);
    expect(typeOf("body_temperature").base).toBeCloseTo(98.06, 2); expect(typeOf("weight")).toMatchObject({ unit: "lb" });
    expect(noteFor(["sleep_total"])).toBe(""); expect(noteFor(["steps", "blood_pressure"])).toContain("same arm");
    const glucose = createDemo(now).reports[1]!.data.blood_glucose as { at: Date }[];
    expect(new Set(glucose.map(entry => entry.at.getMinutes())).size).toBeGreaterThan(glucose.length / 2);
  });

  it("names a choice in plain words", () => {
    expect(typesText(["steps", "weight"])).toBe("steps and weight");
    expect(typesText(TOPICS.find((topic: { name: string }) => topic.name === "Sleep").types)).toBe("sleep");
    expect(typesText(TYPES.map((type: { id: string }) => type.id))).toBe("everything Health.md reads");
  });

  it("gives every page an address that leads back to it", () => {
    for (const [page, id] of [["", null], ["contact", null], ["reports", null], ["report", "rowan-2"], ["table", "rowan-2"], ["patients", null], ["invite", null], ["patient", "avery"], ["phone", "noor-1"], ["ask", null], ["activity", null]]) expect(pageAt(pathOf(page, id))).toEqual({ page, id });
    expect(pageAt("/reports/")).toEqual({ page: "reports", id: null });
    for (const path of ["/nowhere", "/reports/a/b", "/reports/%E0%A4%A"]) expect(pageAt(path)).toBeNull();
    expect(query({ show: "all-sleep", day: null, types: "steps,weight" })).toBe("?show=all-sleep&types=steps,weight"); expect(query({ open: null })).toBe("");
    expect(["#/reports", "#/report", "#/phone", "#/privacy", "#top", ""].map(fromOldHash)).toEqual(["/reports", "/reports", "/patients", "/privacy", null, null]);
  });

  it("gives reports the same ids on any day, so a shared link keeps working", () => {
    const ids = (day: Date) => createDemo(day).reports.map((item: { id: string }) => item.id);
    expect(ids(now)).toEqual(["avery-1", "morgan-1", "jules-1", "rowan-1", "rowan-2"]); expect(ids(new Date(2031, 5, 1))).toEqual(ids(now));
  });

  it("plays back what someone did, without the note they typed", () => {
    const demo = createDemo(now); take(demo, "openReport", "avery-1"); take(demo, "acknowledgeReport", "avery-1"); take(demo, "connectNewcomer");
    const request = take(demo, "sendRequest", { patientId: "riley", types: ["blood_pressure", "steps", "weight"], days: 3, times: "evening", reason: "pre_visit", note: "SECRET words", ownNote: true });
    take(demo, "chooseType", request.id, "weight", false); take(demo, "answerRequest", request.id, true); take(demo, "skipToEnd", request.id); take(demo, "sendReport", request.id);
    const saved = JSON.parse(JSON.stringify(written(demo))); expect(JSON.stringify(saved)).not.toContain("SECRET");
    const again = playBack(saved); expect(again.reports).toEqual(demo.reports); expect(again.activity).toEqual(demo.activity); expect(again.now).toEqual(demo.now);
    expect(requestOf(again, "riley-1").note).toBe(noteFor(["blood_pressure"])); expect(written(again)).toEqual(written(playBack(saved)));
    for (const broken of [null, {}, { started: "x", steps: [["nope"]] }, { started: now.toISOString(), steps: [["openReport", "nobody"]] }]) expect(playBack(broken).reports).toHaveLength(5);
  });

  it("makes no network call and never judges a reading", async () => {
    const source = (await Promise.all(["index.html", "app.js", "model.js", "chart.js", "report.js", "explore.js", "picker.js", "routes.js", "welcome.js"].map(file => readFile(resolve(import.meta.dirname, "../demo", file), "utf8")))).join("\n");
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/);
    expect(source).toContain("connect-src 'none'");
    expect(source).not.toMatch(/hypertens|abnormal|too high|too low|complian|adheren|at risk/i);
  });
});
