// The sales demo's made-up clinic. Pure state, no DOM, no network, no storage: a refresh starts over.
// Rules come from docs/product/practice/v1-pilot-protocol.md: blood pressure only, every reading kept,
// no averages, no thresholds, no alerts, and opened / acknowledged / reviewed stay separate facts.

export const CLINIC = "Example Family Practice";
export const YOU = "Casey Example";

export const REASONS = {
  pre_visit: "before their next visit",
  medication_follow_up: "after a medication change",
  recurring_collection: "as part of regular check-ins",
};
export const LENGTHS = [3, 7, 14];
export const TIMES = {
  morning_evening: { label: "every morning and evening", slots: ["Morning", "Evening"] },
  morning: { label: "every morning", slots: ["Morning"] },
  evening: { label: "every evening", slots: ["Evening"] },
  all_readings: { label: "whenever they measure", slots: [] },
};

const MINUTE = 60_000;
export const addDays = (date, days) => { const next = new Date(date); next.setDate(next.getDate() + days); return next; };
export const startOfDay = date => { const next = new Date(date); next.setHours(0, 0, 0, 0); return next; };
const at = (day, hours, minutes) => { const next = new Date(day); next.setHours(hours, minutes, 0, 0); return next; };

/** Small seeded generator, so every run of the demo shows the same readings. */
function random(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One row per source reading. `missing` lists "day:slot" pairs with no reading. */
export function makeReadings({ start, days, times, seed, systolic, diastolic, pulse, drift = 0, missing = [], manual = [], extra = [] }) {
  const next = random(seed);
  const spread = size => Math.round((next() + next() - 1) * size);
  const slots = TIMES[times].slots.length ? TIMES[times].slots : ["Morning", "Evening"];
  const readings = [];
  for (let day = 0; day < days; day += 1) {
    for (const slot of slots) {
      const morning = slot === "Morning";
      const reading = (offset = 0) => ({
        at: new Date(at(addDays(start, day), morning ? 7 : 19, 10 + Math.floor(next() * 45)).getTime() + offset * MINUTE),
        slot: TIMES[times].slots.length ? slot : null,
        systolic: systolic + Math.round((drift * day) / Math.max(1, days - 1)) + (morning ? 3 : -2) + spread(7),
        diastolic: diastolic + Math.round((drift * day) / Math.max(1, days - 1) / 2) + (morning ? 2 : -1) + spread(5),
        pulse: next() < 0.12 ? null : pulse + spread(7),
        manual: manual.includes(`${day}:${slot}`),
      });
      const first = reading();
      if (missing.includes(`${day}:${slot}`)) continue;
      readings.push(first);
      if (extra.includes(`${day}:${slot}`)) readings.push(reading(6));
    }
  }
  return readings.sort((a, b) => a.at - b.at);
}

/** Every requested day and time with how many readings it has. Empty when any time was fine. */
export function coverage(request, readings) {
  const slots = TIMES[request.times].slots;
  const days = Array.from({ length: request.days }, (_, index) => addDays(request.start, index));
  const rows = slots.map(slot => ({
    slot,
    days: days.map(day => ({ day, count: readings.filter(item => item.slot === slot && startOfDay(item.at).getTime() === startOfDay(day).getTime()).length })),
  }));
  const all = rows.flatMap(row => row.days);
  return { rows, asked: all.length, withReading: all.filter(item => item.count > 0).length };
}

export function createDemo(now = new Date()) {
  const today = startOfDay(now);
  const state = { now: new Date(now), patients: [], requests: [], reports: [], activity: [], sequence: 0 };
  const patient = (id, name, born, ref, phone) => state.patients.push({ id, name, born, ref, phone });
  patient("avery", "Avery Testa", "March 14, 1961", "EX-10412", "iPhone");
  patient("morgan", "Morgan Sample", "September 2, 1974", "EX-10388", "Android");
  patient("jules", "Jules Example", "June 27, 1958", "EX-10273", "iPhone");
  patient("rowan", "Rowan Mockley", "January 9, 1969", "EX-10240", "iPhone");
  patient("sasha", "Sasha Fictus", "November 30, 1982", "EX-10455", "Android");
  patient("noor", "Noor Placeholder", "May 18, 1966", "EX-10461", "iPhone");

  const past = ({ patientId, endedDaysAgo, days, times, reason, note = "", values, received, opened, acknowledged, reviewed }) => {
    const start = addDays(today, -endedDaysAgo - days + 1);
    const request = { id: `r${state.sequence += 1}`, patientId, start, days, times, reason, note, status: "sent", sentAt: at(addDays(start, -1), 10, 20) };
    const moment = pair => (pair ? at(addDays(today, -pair[0]), pair[1], pair[2]) : null);
    const report = { id: `p${state.sequence += 1}`, requestId: request.id, patientId, receivedAt: moment(received), openedAt: moment(opened), acknowledgedAt: moment(acknowledged), reviewedAt: moment(reviewed), readings: makeReadings({ start, days, times, ...values }) };
    state.requests.push(request); state.reports.push(report);
    record(state, request.sentAt, YOU, "asked for readings", patientId);
    record(state, report.receivedAt, person(state, patientId).name, "sent a report", patientId);
    if (report.openedAt) record(state, report.openedAt, YOU, "opened the report", patientId);
    if (report.acknowledgedAt) record(state, report.acknowledgedAt, YOU, "acknowledged the report", patientId);
    if (report.reviewedAt) record(state, report.reviewedAt, YOU, "marked the report as reviewed", patientId);
  };
  past({ patientId: "avery", endedDaysAgo: 1, days: 7, times: "morning_evening", reason: "pre_visit", note: "Sit quietly for a few minutes first, and use the same arm each time.",
    values: { seed: 11, systolic: 138, diastolic: 85, pulse: 71, drift: -6, missing: ["3:Evening"], manual: ["5:Morning"], extra: ["1:Morning"] }, received: [1, 20, 14] });
  past({ patientId: "morgan", endedDaysAgo: 2, days: 14, times: "morning_evening", reason: "medication_follow_up",
    values: { seed: 23, systolic: 149, diastolic: 93, pulse: 78, drift: -17, missing: ["2:Morning", "9:Evening"], extra: ["0:Evening", "7:Morning"] }, received: [2, 21, 2] });
  past({ patientId: "jules", endedDaysAgo: 4, days: 7, times: "morning", reason: "recurring_collection",
    values: { seed: 37, systolic: 127, diastolic: 77, pulse: 64, missing: ["4:Morning"] }, received: [3, 8, 31], opened: [3, 9, 12] });
  past({ patientId: "rowan", endedDaysAgo: 8, days: 7, times: "morning_evening", reason: "medication_follow_up",
    values: { seed: 41, systolic: 131, diastolic: 81, pulse: 69, drift: -3 }, received: [8, 20, 40], opened: [7, 9, 5], acknowledged: [7, 9, 6], reviewed: [7, 9, 18] });
  past({ patientId: "rowan", endedDaysAgo: 43, days: 7, times: "morning_evening", reason: "pre_visit",
    values: { seed: 43, systolic: 146, diastolic: 90, pulse: 74, missing: ["6:Evening"] }, received: [43, 20, 11], opened: [42, 11, 30], acknowledged: [42, 11, 31], reviewed: [42, 11, 44] });

  const open = (patientId, startedDaysAgo, days, times, reason, status) => {
    const start = addDays(today, -startedDaysAgo);
    const request = { id: `r${state.sequence += 1}`, patientId, start, days, times, reason, note: "", status, sentAt: at(addDays(today, -startedDaysAgo - (status === "invited" ? 0 : 1)), 8, 5) };
    if (request.sentAt > now) request.sentAt = new Date(now);
    state.requests.push(request);
    record(state, request.sentAt, YOU, "asked for readings", patientId);
    if (status === "collecting") record(state, at(start, 6, 50), person(state, patientId).name, "agreed to the request", patientId);
  };
  open("sasha", 3, 7, "morning_evening", "pre_visit", "collecting");
  open("noor", 0, 7, "evening", "pre_visit", "invited");
  return state;
}

export const person = (state, id) => state.patients.find(item => item.id === id);
export const requestOf = (state, id) => state.requests.find(item => item.id === id);
export const reportOf = (state, id) => state.reports.find(item => item.id === id);
export const reportsNewestFirst = state => [...state.reports].sort((a, b) => b.receivedAt - a.receivedAt);
export const latestRequest = (state, patientId) => state.requests.filter(item => item.patientId === patientId).sort((a, b) => b.sentAt - a.sentAt)[0];
export const lastDay = request => addDays(request.start, request.days - 1);

function record(state, when, who, what, patientId) { state.activity.push({ at: when, who, what, patientId }); }

export function reportStatus(report) {
  return report.reviewedAt ? "Reviewed" : report.acknowledgedAt ? "Acknowledged" : report.openedAt ? "Opened" : "New";
}
export function requestStatus(state, request) {
  if (request.status === "invited") return "Waiting for a yes";
  if (request.status === "declined") return "Said no";
  if (request.status === "sent") return "Report received";
  const day = Math.floor((startOfDay(state.now) - startOfDay(request.start)) / 86_400_000 + 0.5) + 1;
  return day > request.days ? "Ready for the patient to send" : `Day ${day} of ${request.days}`;
}

/** Opening records only "opened". Acknowledging and reviewing are always a person's own choice. */
export function openReport(state, id) {
  const report = reportOf(state, id);
  if (!report.openedAt) { report.openedAt = new Date(state.now); record(state, report.openedAt, YOU, "opened the report", report.patientId); }
  return report;
}
export function acknowledgeReport(state, id) {
  const report = openReport(state, id);
  if (!report.acknowledgedAt) { report.acknowledgedAt = new Date(state.now); record(state, report.acknowledgedAt, YOU, "acknowledged the report", report.patientId); }
}
export function reviewReport(state, id) {
  const report = openReport(state, id);
  if (!report.reviewedAt) { report.reviewedAt = new Date(state.now); record(state, report.reviewedAt, YOU, "marked the report as reviewed", report.patientId); }
}

export function sendRequest(state, { patientId, days, times, reason, note }) {
  const request = { id: `r${state.sequence += 1}`, patientId, start: startOfDay(state.now), days, times, reason, note: note.trim(), status: "invited", sentAt: new Date(state.now) };
  state.requests.push(request);
  record(state, request.sentAt, YOU, "asked for readings", patientId);
  return request;
}
export function answerRequest(state, id, yes) {
  const request = requestOf(state, id);
  if (request.status !== "invited") return;
  request.status = yes ? "collecting" : "declined";
  if (yes) request.start = startOfDay(state.now);
  record(state, new Date(state.now), person(state, request.patientId).name, yes ? "agreed to the request" : "said no to the request", request.patientId);
}
/** Moves the demo's clock to the morning after the last requested day and fills in made-up readings. */
export function skipToEnd(state, id) {
  const request = requestOf(state, id);
  if (request.status !== "collecting") return;
  const end = at(addDays(request.start, request.days), 8, 30);
  if (end > state.now) state.now = end;
  request.readings ??= makeReadings({ start: request.start, days: request.days, times: request.times, seed: 101 + state.sequence, systolic: 133, diastolic: 82, pulse: 70, drift: -4,
    missing: request.days > 3 ? [`2:${TIMES[request.times].slots.at(-1) ?? "Evening"}`] : [] });
}
export function sendReport(state, id) {
  const request = requestOf(state, id);
  if (request.status !== "collecting" || !request.readings) return null;
  request.status = "sent";
  const report = { id: `p${state.sequence += 1}`, requestId: id, patientId: request.patientId, receivedAt: new Date(state.now), openedAt: null, acknowledgedAt: null, reviewedAt: null, readings: request.readings };
  state.reports.push(report);
  record(state, report.receivedAt, person(state, request.patientId).name, "sent a report", request.patientId);
  return report;
}

const pad = value => String(value).padStart(2, "0");
export function toCsv(report) {
  const rows = report.readings.map(item => [`${item.at.getFullYear()}-${pad(item.at.getMonth() + 1)}-${pad(item.at.getDate())}`, `${pad(item.at.getHours())}:${pad(item.at.getMinutes())}`, item.systolic, item.diastolic, item.pulse ?? "", item.manual ? "typed in by hand" : "not marked as typed in"]);
  return [["date", "time", "systolic_mmHg", "diastolic_mmHg", "pulse_per_minute", "entry"], ...rows].map(row => row.join(",")).join("\r\n") + "\r\n";
}
