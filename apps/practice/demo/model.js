// The sales demo's made-up clinic. Pure state, no DOM, no network, no storage. What someone did can be written down as a
// list of steps and played back, which is how a refreshed page picks up where it was.
// It covers every type Health.md can export (owner decision, 2026-12-27), which goes beyond the blood pressure pilot in
// docs/product/practice/v1-pilot-protocol.md. The rest of that protocol still holds: every entry is kept, there are no
// thresholds or alerts, and opened / acknowledged / reviewed stay separate facts. How a request and the patient's
// choice work follows the clinic pages: the patient can turn any type off, and the clinic sees which.
import { TYPES, inOrder, typeOf, typesIn } from "./catalog.js";

export const CLINIC = "Example Family Practice";
export const YOU = "Casey Example";

export const REASONS = {
  pre_visit: "before their next visit",
  medication_follow_up: "after a medication change",
  recurring_collection: "as part of regular check-ins",
};
/** Someone new to the clinic, for showing how a patient joins. */
export const NEWCOMER = { id: "riley", name: "Riley Demo", born: "April 3, 1971", ref: "EX-10470", phone: "iPhone" };
const ARM = "Sit quietly for a few minutes first, and use the same arm each time.";
/** The note a request starts with. Only blood pressure has one. */
export const noteFor = types => (types.includes("blood_pressure") ? ARM : "");
export const LENGTHS = [3, 7, 14, 30];
export const TIMES = {
  morning_evening: { label: "every morning and evening", slots: ["Morning", "Evening"] },
  morning: { label: "every morning", slots: ["Morning"] },
  evening: { label: "every evening", slots: ["Evening"] },
  all_readings: { label: "whenever they measure", slots: [] },
};

const pad = value => String(value).padStart(2, "0");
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

const hash = text => [...text].reduce((value, letter) => Math.imul(value ^ letter.charCodeAt(0), 16777619) >>> 0, 2166136261);
const round = (value, decimals) => Number(value.toFixed(decimals));

/** One row per blood pressure reading. `missing` lists "day:slot" pairs with no reading. */
export function makeReadings({ start, days, times, seed, systolic = 128, diastolic = 79, pulse = 68, drift = 0, missing = [], manual = [], extra = [] }) {
  const next = random(seed);
  const spread = size => Math.round((next() + next() - 1) * size);
  const slots = TIMES[times].slots.length ? TIMES[times].slots : ["Morning", "Evening"];
  const readings = [];
  for (let day = 0; day < days; day += 1) {
    for (const slot of slots) {
      const morning = slot === "Morning";
      const reading = (offset = 0) => ({
        at: new Date(at(addDays(start, day), morning ? 7 : 19, 10 + Math.floor(next() * 45)).getTime() + offset * MINUTE), timed: true,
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

/** One night, so its parts add up: deep + REM + core = asleep, and asleep + awake = in bed. */
function night(seed, day) {
  const next = random(seed * 977 + day); const near = (base, spread) => Math.max(0.1, base + (next() + next() - 1) * spread);
  const deep = round(near(1, 0.4), 2); const rem = round(near(1.5, 0.5), 2); const core = round(near(4.1, 0.9), 2); const awake = round(near(0.45, 0.3), 2); const bedtime = near(22.6, 0.8);
  const total = round(deep + rem + core, 2); const inBed = round(total + awake, 2);
  return { sleep_total: total, sleep_deep: deep, sleep_rem: rem, sleep_core: core, sleep_light: core, sleep_awake: awake, sleep_in_bed: inBed, sleep_bedtime: bedtime, sleep_wake: bedtime + inBed - 24 };
}
const clockText = hour => { const minutes = Math.round((((hour % 24) + 24) % 24) * 60) % 1440; const of12 = Math.floor(minutes / 60) % 12 || 12; return `${of12}:${pad(minutes % 60)} ${minutes < 720 ? "AM" : "PM"}`; };

/** Made-up entries for one type. `levels` moves a type's usual value for one patient. */
export function makeEntries(type, { start, days, times, seed, pressure = {}, levels = {} }) {
  if (type.form === "pressure") return makeReadings({ start, days, times, seed, ...pressure });
  if (type.form === "fact") return type.base === null ? [] : [{ at: startOfDay(start), timed: false, text: type.base }];
  const next = random(seed ^ hash(type.id)); const base = levels[type.id] ?? type.base;
  const entries = [];
  const value = amount => round(type.id === "average_valence" ? amount : Math.max(0, amount), type.group === "sleep" ? 2 : type.decimals);
  for (let day = 0; day < days; day += 1) {
    const date = addDays(startOfDay(start), day);
    // Everything on one day leans the same way, so an active day has more steps and more energy.
    const lean = random(seed * 31 + day)() * 2 - 1; const own = next() * 2 - 1;
    // Types recorded together, like a ride's distance and speed, are there on the same days.
    const has = (type.form === "event" ? next() : random(seed * 71 + day * 13 + (hash(type.group + type.chance) % 100_000))()) < type.chance; const minute = Math.floor(next() * 50);
    if (type.group === "sleep") { const value = night(seed, day)[type.id]; entries.push({ at: date, timed: false, ...(type.form === "clock" ? { text: clockText(value) } : { value }) }); continue; }
    if (type.form === "take") {
      for (const slot of TIMES[times].slots.length ? TIMES[times].slots : ["Morning", "Evening"]) {
        const shift = next() * 2 - 1; const found = next() > 0.08;
        if (found) entries.push({ at: at(date, slot === "Morning" ? 7 : 19, Math.floor(next() * 50)), timed: true, slot: TIMES[times].slots.length ? slot : null, value: value(base + (slot === "Evening" ? 0.6 : 0) * type.spread + shift * type.spread) });
      }
      continue;
    }
    if (!has) continue;
    if (type.form === "event") { if (type.base.length) entries.push({ at: at(date, 9 + Math.floor(next() * 9), minute), timed: true, text: type.base[Math.floor(next() * type.base.length)] }); continue; }
    const amount = value(base + type.spread * (0.7 * lean + 0.4 * own));
    entries.push(type.form === "now" ? { at: at(date, 7, minute), timed: true, value: amount } : { at: date, timed: false, value: amount });
  }
  return entries;
}
const collect = (request, values) => Object.fromEntries(request.types.filter(id => !request.declined.includes(id) && !request.unavailable.includes(id)).map(id => [id, makeEntries(typeOf(id), { start: request.start, days: request.days, times: request.times, ...values })]));

/** Types this patient's phone doesn't have at all. */
export const isOn = (phone, id) => typeOf(id).phones.includes(phone === "iPhone" ? "i" : "a");
export const unavailableOn = (phone, ids) => ids.filter(id => !isOn(phone, id));
/** Types the patient measures themselves, so asking for times of day makes sense. */
export const measured = ids => ids.filter(id => ["take", "pressure"].includes(typeOf(id).form));
export const typesWithData = data => inOrder(Object.keys(data).filter(id => data[id].length > 0));
export const countEntries = data => Object.values(data).reduce((sum, entries) => sum + entries.length, 0);
export const daysWithData = entries => new Set(entries.map(entry => startOfDay(entry.at).getTime())).size;

/**
 * The plain numbers at the top of a report: average, lowest and highest. Null for types that aren't numbers.
 * Types that already are one level a day get no average: the protocol rules out averaging daily averages.
 */
export function summarize(type, entries) {
  const keys = type.form === "pressure" ? ["systolic", "diastolic"] : ["value"];
  if (!entries.length || entries.some(entry => entry[keys[0]] === undefined)) return null;
  const each = pick => Object.fromEntries(keys.map(key => [key, pick(entries.map(entry => entry[key]))]));
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    average: type.form === "avg" ? null : each(values => round(mean(values), type.form === "pressure" ? 0 : type.group === "sleep" ? 2 : type.decimals)),
    low: each(values => Math.min(...values)), high: each(values => Math.max(...values)),
  };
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
  const state = { now: new Date(now), patients: [], requests: [], reports: [], activity: [], sequence: 0, started: new Date(now), steps: [] };
  const patient = (id, name, born, ref, phone) => state.patients.push({ id, name, born, ref, phone });
  patient("avery", "Avery Testa", "March 14, 1961", "EX-10412", "iPhone");
  patient("morgan", "Morgan Sample", "September 2, 1974", "EX-10388", "Android");
  patient("jules", "Jules Example", "June 27, 1958", "EX-10273", "iPhone");
  patient("rowan", "Rowan Mockley", "January 9, 1969", "EX-10240", "iPhone");
  patient("sasha", "Sasha Fictus", "November 30, 1982", "EX-10455", "Android");
  patient("noor", "Noor Placeholder", "May 18, 1966", "EX-10461", "iPhone");

  const past = ({ patientId, types, declined = [], endedDaysAgo, days, times, reason, note = "", values, received, opened, acknowledged, reviewed }) => {
    const start = addDays(today, -endedDaysAgo - days + 1);
    const request = { id: nextId(state, patientId), patientId, types: inOrder(types), declined, unavailable: unavailableOn(person(state, patientId).phone, types), start, days, times, reason, note, status: "sent", sentAt: at(addDays(start, -1), 10, 20) };
    const moment = pair => (pair ? at(addDays(today, -pair[0]), pair[1], pair[2]) : null);
    state.sequence += 1; const report = { id: request.id, requestId: request.id, patientId, receivedAt: moment(received), openedAt: moment(opened), acknowledgedAt: moment(acknowledged), reviewedAt: moment(reviewed), data: collect(request, values) };
    state.requests.push(request); state.reports.push(report);
    record(state, request.sentAt, YOU, "asked for health data", patientId);
    record(state, report.receivedAt, person(state, patientId).name, "sent a report", patientId);
    if (report.openedAt) record(state, report.openedAt, YOU, "opened the report", patientId);
    if (report.acknowledgedAt) record(state, report.acknowledgedAt, YOU, "acknowledged the report", patientId);
    if (report.reviewedAt) record(state, report.reviewedAt, YOU, "marked the report as reviewed", patientId);
  };
  const sleep = typesIn("sleep").map(type => type.id).filter(id => isOn("iPhone", id));
  past({ patientId: "avery", types: ["blood_pressure", "resting_heart_rate", "steps"], endedDaysAgo: 1, days: 7, times: "morning_evening", reason: "pre_visit", note: ARM,
    values: { seed: 11, pressure: { systolic: 138, diastolic: 85, pulse: 71, drift: -6, missing: ["3:Evening"], manual: ["5:Morning"], extra: ["1:Morning"] }, levels: { resting_heart_rate: 66, steps: 5200 } }, received: [1, 20, 14] });
  past({ patientId: "morgan", types: ["blood_pressure", "blood_glucose", "sleep_total", "resting_heart_rate", "steps", "weight"], endedDaysAgo: 2, days: 14, times: "morning_evening", reason: "medication_follow_up", note: ARM,
    values: { seed: 23, pressure: { systolic: 149, diastolic: 93, pulse: 78, drift: -17, missing: ["2:Morning", "9:Evening"], extra: ["0:Evening", "7:Morning"] }, levels: { weight: 195.3, blood_glucose: 128, resting_heart_rate: 71 } }, received: [2, 21, 2] });
  past({ patientId: "jules", types: [...sleep, "mindful_minutes"], declined: ["mindful_minutes"], endedDaysAgo: 4, days: 7, times: "morning", reason: "recurring_collection",
    values: { seed: 37 }, received: [3, 8, 31], opened: [3, 9, 12] });
  past({ patientId: "rowan", types: ["blood_glucose", "weight", "dietary_energy", "dietary_carbs", "insulin_delivery"], endedDaysAgo: 8, days: 7, times: "morning_evening", reason: "medication_follow_up",
    values: { seed: 41, levels: { blood_glucose: 141, weight: 163.6 } }, received: [8, 20, 40], opened: [7, 9, 5], acknowledged: [7, 9, 6], reviewed: [7, 9, 18] });
  past({ patientId: "rowan", types: ["blood_pressure", "resting_heart_rate", "weight"], endedDaysAgo: 43, days: 7, times: "morning_evening", reason: "pre_visit",
    values: { seed: 43, pressure: { systolic: 146, diastolic: 90, pulse: 74, missing: ["6:Evening"] }, levels: { weight: 166.2 } }, received: [43, 20, 11], opened: [42, 11, 30], acknowledged: [42, 11, 31], reviewed: [42, 11, 44] });

  const open = (patientId, types, startedDaysAgo, days, times, reason, status) => {
    const start = addDays(today, -startedDaysAgo);
    const request = { id: nextId(state, patientId), patientId, types: inOrder(types), declined: [], unavailable: unavailableOn(person(state, patientId).phone, types), start, days, times, reason, note: "", status, sentAt: at(addDays(today, -startedDaysAgo - (status === "invited" ? 0 : 1)), 8, 5) };
    if (request.sentAt > now) request.sentAt = new Date(now);
    state.requests.push(request);
    record(state, request.sentAt, YOU, "asked for health data", patientId);
    if (status === "collecting") record(state, at(start, 6, 50), person(state, patientId).name, "agreed to the request", patientId);
  };
  open("sasha", ["steps", "active_energy", "weight", "sleep_total"], 3, 7, "morning_evening", "pre_visit", "collecting");
  open("noor", ["workouts", "heart_rate_avg", "blood_pressure"], 0, 7, "evening", "pre_visit", "invited");
  return state;
}

/** "morgan-1": the patient and which of their requests it is, so an address reads well and stays the same. A report goes by its request's id. */
function nextId(state, patientId) { state.sequence += 1; return `${patientId}-${state.requests.filter(item => item.patientId === patientId).length + 1}`; }

export const person = (state, id) => state.patients.find(item => item.id === id);
export const requestOf = (state, id) => state.requests.find(item => item.id === id);
export const reportOf = (state, id) => state.reports.find(item => item.id === id);
export const reportsNewestFirst = state => [...state.reports].sort((a, b) => b.receivedAt - a.receivedAt);
export const latestRequest = (state, patientId) => state.requests.filter(item => item.patientId === patientId).sort((a, b) => b.sentAt - a.sentAt)[0];
/** What comes next for a patient. Rank puts the clinic's own next steps first; it says nothing about anyone's health. */
export function nextStep(state, patientId) {
  const request = latestRequest(state, patientId);
  if (!request) return { rank: 1, text: "Nothing asked yet" };
  if (request.status === "sent") {
    const report = state.reports.find(item => item.requestId === request.id);
    return report.openedAt ? { rank: 5, text: `Report ${reportStatus(report).toLowerCase()}`, report } : { rank: 0, text: "New report", report };
  }
  return { rank: request.status === "declined" ? 2 : request.status === "invited" ? 3 : 4, text: requestStatus(state, request) };
}
export const patientsByNextStep = state => state.patients.map(who => ({ who, next: nextStep(state, who.id) })).sort((a, b) => a.next.rank - b.next.rank);
export const lastDay = request => addDays(request.start, request.days - 1);

function record(state, when, who, what, patientId) { state.activity.push({ at: when, who, what, patientId }); }

export function reportStatus(report) {
  return report.reviewedAt ? "Reviewed" : report.acknowledgedAt ? "Acknowledged" : report.openedAt ? "Opened" : "New";
}
const dayOf = (state, request) => Math.floor((startOfDay(state.now) - startOfDay(request.start)) / 86_400_000 + 0.5) + 1;
export const daysAreOver = (state, request) => dayOf(state, request) > request.days;
export function requestStatus(state, request) {
  if (request.status === "invited") return "Waiting for a yes";
  if (request.status === "declined") return "Said no";
  if (request.status === "sent") return "Report received";
  const day = dayOf(state, request);
  return day > request.days ? "Ready for the patient to send" : `Day ${day} of ${request.days}`;
}

/** Opening records only "opened". Acknowledging and reviewing are always a person's own choice, and can be taken back. The activity list keeps both. */
export function openReport(state, id) {
  const report = reportOf(state, id);
  if (!report.openedAt) { report.openedAt = new Date(state.now); record(state, report.openedAt, YOU, "opened the report", report.patientId); }
  return report;
}
export function acknowledgeReport(state, id) {
  const report = openReport(state, id);
  if (!report.acknowledgedAt) { report.acknowledgedAt = new Date(state.now); record(state, report.acknowledgedAt, YOU, "acknowledged the report", report.patientId); }
}
export function undoAcknowledge(state, id) {
  const report = reportOf(state, id);
  if (report.acknowledgedAt) { report.acknowledgedAt = null; record(state, new Date(state.now), YOU, "took back the acknowledgment", report.patientId); }
}
export function undoReview(state, id) {
  const report = reportOf(state, id);
  if (report.reviewedAt) { report.reviewedAt = null; record(state, new Date(state.now), YOU, "took back the review", report.patientId); }
}
export function reviewReport(state, id) {
  const report = openReport(state, id);
  if (!report.reviewedAt) { report.reviewedAt = new Date(state.now); record(state, report.reviewedAt, YOU, "marked the report as reviewed", report.patientId); }
}

/** The new patient opens the clinic's one-time link and connects. */
export function connectNewcomer(state) {
  if (person(state, NEWCOMER.id)) return;
  state.patients.push({ ...NEWCOMER });
  record(state, new Date(state.now), NEWCOMER.name, "connected to the clinic", NEWCOMER.id);
}
export function sendRequest(state, { patientId, types, days, times, reason, note }) {
  const request = { id: nextId(state, patientId), patientId, types: inOrder(types), declined: [], unavailable: unavailableOn(person(state, patientId).phone, types), start: startOfDay(state.now), days, times, reason, note: note.trim(), status: "invited", sentAt: new Date(state.now) };
  state.requests.push(request);
  record(state, request.sentAt, YOU, "asked for health data", patientId);
  return request;
}
/** Before agreeing, the patient can turn any type off, and on again. */
export function chooseType(state, id, typeId, on) {
  const request = requestOf(state, id);
  if (request.status !== "invited") return;
  request.declined = on ? request.declined.filter(item => item !== typeId) : inOrder([...request.declined, typeId]);
}
export const chosenTypes = request => request.types.filter(id => !request.declined.includes(id) && !request.unavailable.includes(id));
export function answerRequest(state, id, yes) {
  const request = requestOf(state, id);
  if (request.status !== "invited" || (yes && chosenTypes(request).length === 0)) return;
  request.status = yes ? "collecting" : "declined";
  if (yes) request.start = startOfDay(state.now);
  record(state, new Date(state.now), person(state, request.patientId).name, yes ? "agreed to the request" : "said no to the request", request.patientId);
}
/** Moves the demo's clock to the morning after the last requested day and fills in made-up data. */
export function skipToEnd(state, id) {
  const request = requestOf(state, id);
  if (request.status !== "collecting") return;
  const end = at(addDays(request.start, request.days), 8, 30);
  if (end > state.now) state.now = end;
  request.data ??= collect(request, { seed: 101 + state.sequence, pressure: { systolic: 133, diastolic: 82, pulse: 70, drift: -4, missing: request.days > 3 ? [`2:${TIMES[request.times].slots.at(-1) ?? "Evening"}`] : [] } });
}
export function sendReport(state, id) {
  const request = requestOf(state, id);
  if (request.status !== "collecting" || !request.data) return null;
  request.status = "sent";
  state.sequence += 1; const report = { id, requestId: id, patientId: request.patientId, receivedAt: new Date(state.now), openedAt: null, acknowledgedAt: null, reviewedAt: null, data: request.data };
  state.reports.push(report);
  record(state, report.receivedAt, person(state, request.patientId).name, "sent a report", request.patientId);
  return report;
}

const STEPS = { openReport, acknowledgeReport, undoAcknowledge, reviewReport, undoReview, connectNewcomer, sendRequest, chooseType, answerRequest, skipToEnd, sendReport };
/** Does one thing and remembers it, for `written` below. */
export function take(state, name, ...details) { state.steps.push([name, ...details]); return STEPS[name](state, ...details); }
/** What it takes to get back here: when the demo began and each step since. A note someone typed is left out on purpose. */
export const written = state => ({
  started: state.started.toISOString(),
  steps: state.steps.map(([name, ...details]) => (name === "sendRequest" ? [name, { ...details[0], note: noteFor(details[0].types), ownNote: undefined }] : [name, ...details])),
});
/** The demo as it was, or a new one when there's nothing to go back to or it no longer fits. */
export function playBack(saved) {
  if (!saved?.started || !Array.isArray(saved.steps)) return createDemo();
  try { const state = createDemo(new Date(saved.started)); for (const [name, ...details] of saved.steps) take(state, name, ...details); return state; } catch { return createDemo(); }
}

/** A week of made-up entries for every type on either phone, for the example spreadsheet. A rare type gets one entry, and one without made-up values says "Example entry". */
export function everyType(now = new Date()) {
  const days = 7; const start = addDays(startOfDay(now), -days);
  return { data: Object.fromEntries(TYPES.map(type => { const week = { start, days, times: "morning_evening", seed: 53 }; let entries = makeEntries(type, week); if (!entries.length) entries = makeEntries({ ...type, chance: 1 }, week).slice(0, 1); return [type.id, entries.length ? entries : [{ at: addDays(start, days - 1), timed: false, text: "Example entry" }]]; })) };
}

/** The columns one type takes. Blood pressure has three, because each reading is two numbers and sometimes a pulse. */
const columnsOf = type => (type.form === "pressure"
  ? [["systolic", "Blood pressure, systolic", "mmHg"], ["diastolic", "Blood pressure, diastolic", "mmHg"], ["pulse", "Pulse", "bpm"]].map(([field, name, unit]) => ({ key: `${type.id}.${field}`, type, name, unit, read: entry => entry[field] }))
  : [{ key: type.id, type, name: type.name, unit: type.unit, read: entry => entry.text ?? entry.value }]);
/**
 * A report as a table: a column for every type and a row for every moment, the same on screen and in the spreadsheet.
 * Values for a whole day share that day's first row. Two values of one type at the same moment get a row each.
 */
export function toTable(report, ids = typesWithData(report.data)) {
  const types = inOrder(ids).filter(id => report.data[id]?.length).map(typeOf);
  const columns = types.flatMap(columnsOf); const moments = new Map();
  for (const type of types) {
    const [first, ...others] = columns.filter(column => column.type === type);
    for (const entry of report.data[type.id]) {
      const when = entry.timed ? Math.floor(entry.at / MINUTE) * MINUTE : startOfDay(entry.at).getTime(); const key = `${when}:${entry.timed}`;
      if (!moments.has(key)) moments.set(key, []);
      const rows = moments.get(key); let row = rows.find(item => !(first.key in item.values));
      if (!row) rows.push(row = { at: new Date(when), timed: entry.timed, values: {}, notes: [] });
      for (const column of [first, ...others]) row.values[column.key] = column.read(entry) ?? null;
      if (entry.manual) row.notes.push(`${type.name} typed in by hand`);
    }
  }
  const rows = [...moments.values()].flat().sort((a, b) => startOfDay(a.at) - startOfDay(b.at) || a.timed - b.timed || a.at - b.at);
  return { columns, rows };
}
/** The same rows by another column. Rows without a value there always come last, and equal ones stay in order of time. */
export function sortRows(rows, key, down = false) {
  const turn = down ? -1 : 1;
  if (key === "when") return down ? [...rows].reverse() : rows;
  const none = row => row.values[key] === undefined || row.values[key] === null;
  return [...rows].sort((a, b) => none(a) - none(b) || (none(a) ? 0 : turn * (typeof a.values[key] === "number" ? a.values[key] - b.values[key] : String(a.values[key]).localeCompare(String(b.values[key])))));
}

const columnTitle = column => (column.unit ? `${column.name} (${column.unit})` : column.name);
const cell = value => (/[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value));
export function toCsv({ columns, rows }) {
  const lines = rows.map(({ at: when, timed, values, notes }) => [`${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`, timed ? `${pad(when.getHours())}:${pad(when.getMinutes())}` : "", ...columns.map(column => values[column.key] ?? ""), notes.join("; ")]);
  return [["Date", "Time", ...columns.map(columnTitle), "Note"], ...lines].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
