import {
  CLINIC, LENGTHS, REASONS, TIMES, YOU, acknowledgeReport, answerRequest, coverage, createDemo, lastDay, latestRequest, openReport, person,
  reportOf, reportStatus, reportsNewestFirst, requestOf, requestStatus, reviewReport, sendReport, sendRequest, skipToEnd, startOfDay, toCsv,
} from "./model.js";
import { pressureChart } from "./chart.js";

let demo = createDemo();
let draft = blankDraft();
const root = document.querySelector("#app");
const announce = text => { document.querySelector("#announce").textContent = text; };

function blankDraft() { return { patientId: "jules", days: 7, times: "morning_evening", reason: "pre_visit", note: "Sit quietly for a few minutes first, and use the same arm each time." }; }

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "value") node.value = value;
    else node.setAttribute(name, value === true ? "" : String(value));
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

const format = options => { const formatter = new Intl.DateTimeFormat("en-US", options); return date => formatter.format(date); };
const longDay = format({ weekday: "long", month: "long", day: "numeric" });
const shortDay = format({ month: "short", day: "numeric" });
const dayName = format({ weekday: "short" });
const weekday = date => `${dayName(date)} ${date.getDate()}`;
const tableDay = format({ weekday: "short", month: "short", day: "numeric" });
const sentence = text => text[0].toUpperCase() + text.slice(1);
const clock = format({ hour: "numeric", minute: "2-digit" });
const moment = date => `${shortDay(date)}, ${clock(date)}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const period = request => `${shortDay(request.start)} to ${shortDay(lastDay(request))}`;
function ago(date) {
  const days = Math.round((startOfDay(demo.now) - startOfDay(date)) / 86_400_000);
  return days === 0 ? `Today, ${clock(date)}` : days === 1 ? `Yesterday, ${clock(date)}` : moment(date);
}

// Page names only in the address. Which patient is open lives in the history entry, never in the link.
const pages = new Map(Object.entries({ "": welcome, reports, report, patients, patient, ask, phone, activity }));
const titles = { "": "Welcome", reports: "Reports", report: "Report", patients: "Patients", patient: "Patient", ask: "Ask for readings", phone: "The patient's phone", activity: "Activity" };
const here = () => location.hash.replace(/^#\/?/, "");
function go(page, id = null) { history.pushState({ id }, "", `#/${page}`); show(); }
function show({ focus = true } = {}) {
  const page = pages.has(here()) ? here() : "";
  const draw = pages.get(page);
  const content = typeof draw === "function" ? draw(history.state?.id ?? null) : null;
  if (!content) { history.replaceState(null, "", "#/reports"); show(); return; }
  root.replaceChildren(page === "" ? content : shell(page, content));
  document.title = `${titles[page]} · Health.md Practice demo`;
  if (focus) { scrollTo(0, 0); root.querySelector("h1")?.focus({ preventScroll: true }); }
}
const link = (text, page, id = null, attributes = {}) => h("a", { href: `#/${page}`, ...attributes, onclick: event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); go(page, id); } }, text);
const button = (text, onclick, attributes = {}) => h("button", { type: "button", class: "btn", ...attributes, onclick }, text);
const heading = text => h("h1", { tabindex: -1 }, h("span", { class: "hash", "aria-hidden": "true" }, "#"), h("span", {}, text));
const subheading = text => h("h2", {}, h("span", { class: "hash", "aria-hidden": "true" }, "##"), h("span", {}, text));
const table = (label, headers, rows, className = "") => h("div", { class: "tablewrap", tabindex: 0, role: "region", "aria-label": label }, h("table", { class: className }, h("thead", {}, h("tr", {}, headers.map(text => h("th", { scope: "col" }, text)))), h("tbody", {}, rows)));

function startOver() { demo = createDemo(); draft = blankDraft(); go("reports"); announce("The demo started over."); }

function shell(page, content) {
  const section = { report: "reports", patient: "patients", ask: "ask", phone: "patients" }[page] ?? page;
  const fresh = demo.reports.filter(item => !item.openedAt).length;
  const item = (name, text, count = 0) => link(count ? [h("span", {}, text), " ", h("span", { class: "count" }, `${count} new`)] : text, name, null, { "aria-current": section === name ? "page" : null });
  return h("div", { class: "page" }, h("div", { class: "shell" },
    h("aside", { class: "side", "aria-label": "Clinic" },
      h("div", { class: "brand" }, h("b", {}, "health.md"), h("span", {}, "Practice")),
      h("nav", { "aria-label": "Practice" }, item("reports", "Reports", fresh), item("patients", "Patients"), item("ask", "Ask for readings"), item("activity", "Activity")),
      h("div", { class: "who" }, h("span", {}, CLINIC), h("span", {}, YOU), h("span", { id: "demo-date" }, longDay(demo.now)), h("button", { type: "button", class: "linkbtn", id: "start-over", onclick: startOver }, "Start the demo over"))),
    h("main", {}, content)),
    h("footer", { class: "demo-note" }, h("b", {}, "Demo."), " Every patient and reading here is made up. Nothing is saved or sent."));
}

function welcome() {
  return h("div", { class: "welcome" },
    h("header", { class: "brand" }, h("b", {}, "health.md"), h("span", {}, "Practice")),
    h("main", {},
      heading("Home blood pressure readings, ready before the visit"),
      h("p", { class: "lead" }, "Ask a patient for a week of readings. They measure at home as usual, and their phone sends you ", h("mark", {}, "one clear report"), "."),
      h("ol", { class: "steps" },
        h("li", {}, h("b", {}, "You ask."), " Choose the days and times."),
        h("li", {}, h("b", {}, "They agree on their phone."), " Readings come from Apple Health or Health Connect, so they don't type anything into Health.md."),
        h("li", {}, h("b", {}, "You read it."), " Every reading, where it came from, and which times have none.")),
      h("div", { class: "row" }, button("Open the demo", () => go("reports"), { id: "open-demo" }), button("Try it from the start", () => go("ask"), { class: "btn sec", id: "from-start" }))),
    h("footer", { class: "small" }, "This is a demo of a product in development. Every patient and reading is made up, and nothing is saved or sent. Health.md Practice shares documents. It doesn't monitor patients, send alerts or give medical advice."));
}

function reports() {
  const all = reportsNewestFirst(demo); const fresh = all.filter(item => !item.openedAt);
  const collecting = demo.requests.filter(item => item.status === "collecting").length;
  return [
    h("div", { class: "top" }, heading(fresh.length ? plural(fresh.length, "new report") : "No new reports"),
      h("p", { class: "lead" }, fresh.length ? [h("mark", {}, fresh.map(item => person(demo, item.patientId).name).join(" and ")), ` sent readings you haven't opened. `] : "You've opened everything patients have sent. ", collecting ? `${plural(collecting, "patient")} ${collecting === 1 ? "is" : "are"} still measuring.` : ""),
      h("div", { class: "row" }, button("Ask for readings", () => go("ask"), { id: "ask" }))),
    h("section", {}, subheading("Reports"),
      table("Reports", ["Patient", "Readings from", "Received", "Status"], all.map(item => {
        const patientInfo = person(demo, item.patientId);
        return h("tr", {}, h("th", { scope: "row" }, link(patientInfo.name, "report", item.id), h("span", { class: "sub" }, patientInfo.ref)), h("td", {}, period(requestOf(demo, item.requestId)), h("span", { class: "sub" }, plural(item.readings.length, "reading"))), h("td", {}, ago(item.receivedAt)), h("td", {}, status(reportStatus(item))));
      }))),
  ];
}
const status = text => (text === "New" ? h("mark", { class: "status" }, text) : h("span", { class: "status" }, text));

function report(id) {
  if (!id || !reportOf(demo, id)) return null;
  const item = openReport(demo, id); const request = requestOf(demo, item.requestId); const who = person(demo, item.patientId);
  const covered = coverage(request, item.readings);
  const typed = item.readings.filter(reading => reading.manual).length; const pulses = item.readings.filter(reading => reading.pulse !== null).length;
  const source = who.phone === "iPhone" ? "Apple Health" : "Health Connect";
  const act = (change, message) => () => { change(demo, id); show({ focus: false }); announce(message); root.querySelector("#report-actions button:not(:disabled)")?.focus(); };
  const others = reportsNewestFirst(demo).filter(other => other.patientId === item.patientId && other.id !== id);
  return [
    h("div", { class: "top" }, link("Back to reports", "reports", null, { class: "back noprint" }), heading(who.name),
      h("p", { class: "small" }, `Born ${who.born} · ${who.ref}`),
      h("p", { class: "lead" }, h("mark", {}, plural(item.readings.length, "blood pressure reading")), ` from ${longDay(request.start)} to ${longDay(lastDay(request))}. `, covered.asked ? `${covered.withReading} of the ${covered.asked} times you asked for have a reading.` : "You asked for every reading they took."),
      h("div", { class: "row noprint", id: "report-actions" },
        button(item.reviewedAt ? "Reviewed" : "Mark as reviewed", act(reviewReport, "Marked as reviewed."), { id: "review", disabled: Boolean(item.reviewedAt) }),
        button(item.acknowledgedAt ? "Acknowledged" : "Acknowledge", act(acknowledgeReport, "Acknowledged."), { class: "btn sec", id: "acknowledge", disabled: Boolean(item.acknowledgedAt) }),
        h("button", { type: "button", class: "linkbtn", onclick: () => print() }, "Print or save as PDF"),
        h("button", { type: "button", class: "linkbtn", id: "download", onclick: () => download(item) }, "Download a spreadsheet"))),
    h("section", {}, subheading("Over time"), h("p", { class: "small" }, "Blood pressure in mmHg.", h("span", { class: "noprint" }, " Point at the chart to see each reading.")),
      pressureChart(item.readings, { day: weekday, moment, label: `Blood pressure from ${period(request)}, ${plural(item.readings.length, "reading")}. Use the left and right arrow keys to step through them; the table below lists them all.` })),
    covered.asked ? h("section", {}, subheading("Times you asked for"), coverageTable(covered)) : null,
    h("section", {}, subheading("Every reading"),
      table("Every reading", ["Day", "Time", "Blood pressure", "Pulse", "Note"], item.readings.map((reading, index) => {
        const sameDay = index > 0 && startOfDay(item.readings[index - 1].at).getTime() === startOfDay(reading.at).getTime();
        return h("tr", { class: sameDay ? "same" : null }, h("th", { scope: "row" }, sameDay ? h("span", { class: "sr" }, tableDay(reading.at)) : tableDay(reading.at)), h("td", {}, clock(reading.at)), h("td", {}, h("b", {}, `${reading.systolic}/${reading.diastolic}`)), h("td", {}, reading.pulse ?? h("span", { class: "muted" }, "None")), h("td", {}, reading.manual ? "Typed in by hand" : ""));
      }), "readings")),
    h("section", {}, subheading("About this report"), h("ul", { class: "plain" },
      [`Read from ${source} on the patient's ${who.phone === "iPhone" ? "iPhone" : "Android phone"}, and sent by the patient.`,
        typed ? `${plural(typed, "reading")} ${typed === 1 ? "was" : "were"} typed in by hand. The others aren't marked that way.` : "No reading was marked as typed in by hand.",
        `${pulses} of ${plural(item.readings.length, "reading")} ${pulses === 1 ? "has" : "have"} a pulse the patient confirmed.`,
        "Every reading found is listed. Nothing is averaged or left out.",
        "A time without a reading doesn't prove the patient didn't measure. The phone may not have been able to read it."].map(text => h("li", {}, h("span", { class: "dash", "aria-hidden": "true" }, "-"), h("span", { class: "grow" }, text))))),
    h("section", {}, subheading("What happened"), h("ul", { class: "plain" }, [["Received", item.receivedAt], ["Opened", item.openedAt], ["Acknowledged", item.acknowledgedAt], ["Reviewed", item.reviewedAt]].map(([name, when]) => h("li", {}, h("span", { class: "fact" }, name), h("span", { class: when ? "" : "muted" }, when ? ago(when) : "Not yet"))))),
    others.length ? h("section", { class: "noprint" }, subheading("Other reports"), h("ul", { class: "plain" }, others.map(other => h("li", {}, h("span", { class: "dash", "aria-hidden": "true" }, "-"), link(period(requestOf(demo, other.requestId)), "report", other.id), h("span", { class: "muted" }, reportStatus(other)))))) : null,
  ];
}
function coverageTable({ rows }) {
  return h("div", { class: "tablewrap", tabindex: 0, role: "region", "aria-label": "Readings for each time you asked for" }, h("table", { class: "coverage" },
    h("thead", {}, h("tr", {}, h("td", {}), rows[0].days.map(({ day }) => h("th", { scope: "col" }, dayName(day), h("span", { class: "sub" }, String(day.getDate())))))),
    h("tbody", {}, rows.map(row => h("tr", {}, h("th", { scope: "row" }, row.slot), row.days.map(({ count }) => h("td", { class: count ? "has" : "none" }, count ? String(count) : "None")))))));
}
function download(item) {
  const url = URL.createObjectURL(new Blob([toCsv(item)], { type: "text/csv" }));
  h("a", { href: url, download: "demo-blood-pressure-report.csv" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce("Spreadsheet downloaded.");
}

function patients() {
  return [
    h("div", { class: "top" }, heading("Patients"), h("p", { class: "lead" }, `${plural(demo.patients.length, "patient")} you've asked for readings.`), h("div", { class: "row" }, button("Ask for readings", () => go("ask")))),
    h("section", {}, table("Patients", ["Patient", "Latest request", "Where it is"], demo.patients.map(who => {
      const request = latestRequest(demo, who.id);
      return h("tr", {}, h("th", { scope: "row" }, link(who.name, "patient", who.id), h("span", { class: "sub" }, who.ref)), h("td", {}, `${request.days} days, ${TIMES[request.times].label}`), h("td", {}, requestStatus(demo, request)));
    }))),
  ];
}

function patient(id) {
  const who = person(demo, id);
  if (!who) return null;
  const requests = demo.requests.filter(item => item.patientId === id).sort((a, b) => b.sentAt - a.sentAt);
  return [
    h("div", { class: "top" }, link("Back to patients", "patients", null, { class: "back" }), heading(who.name), h("p", { class: "small" }, `Born ${who.born} · ${who.ref} · uses Health.md on ${who.phone}`),
      h("div", { class: "row" }, button("Ask for readings", () => { draft = { ...blankDraft(), patientId: id }; go("ask"); }))),
    h("section", {}, subheading("Requests"), h("ul", { class: "plain lined" }, requests.map(request => {
      const done = demo.reports.find(item => item.requestId === request.id);
      return h("li", {}, h("div", { class: "grow" }, h("b", {}, period(request)), h("span", { class: "sub" }, `${TIMES[request.times].label}, ${REASONS[request.reason]}`)), h("span", {}, done ? reportStatus(done) : requestStatus(demo, request)),
        done ? link("Read the report", "report", done.id) : request.status === "declined" ? null : link("See their phone", "phone", request.id));
    }))),
  ];
}

function ask() {
  const preview = h("div", {});
  const refresh = () => preview.replaceChildren(phoneFrame(invitation(draft, { live: false })));
  const pick = (key, label, options) => h("select", { class: "fill", id: `pick-${key}`, "aria-label": label, onchange: event => { draft[key] = key === "days" ? Number(event.target.value) : event.target.value; refresh(); } }, options.map(([value, text]) => h("option", { value, selected: String(draft[key]) === String(value) }, text)));
  refresh();
  return [
    h("div", { class: "top" }, heading("Ask for readings"), h("p", { class: "small" }, "The patient sees exactly this and can say no.")),
    h("div", { class: "split" },
      h("form", { class: "grow", onsubmit: event => { event.preventDefault(); const request = sendRequest(demo, draft); draft = blankDraft(); go("phone", request.id); announce("Request sent. This is the patient's phone."); } },
        h("p", { class: "sentence" }, "Ask ", pick("patientId", "Patient", demo.patients.map(item => [item.id, item.name])), " to share blood pressure readings for ", pick("days", "Number of days", LENGTHS.map(days => [days, `${days} days`])), ", ", pick("times", "Times", Object.entries(TIMES).map(([key, value]) => [key, value.label])), ", ", pick("reason", "Reason", Object.entries(REASONS)), "."),
        h("label", { class: "field" }, "A note from you", h("textarea", { id: "note", rows: 3, maxlength: 300, value: draft.note, oninput: event => { draft.note = event.target.value; refresh(); } }), h("span", { class: "small" }, "Optional. In the real product, your clinic approves this wording first.")),
        h("div", { class: "row" }, h("button", { class: "btn", id: "send-request" }, "Send request"), h("span", { class: "small" }, "In the demo, nothing is really sent."))),
      h("div", { class: "side-phone" }, h("p", { class: "small" }, "What the patient sees"), preview)),
  ];
}

const phoneFrame = content => h("div", { class: "phone" }, h("div", { class: "screen" }, content));
function invitation(request, { live, onYes, onNo }) {
  const first = live ? request.start : startOfDay(demo.now);
  return [
    h("p", { class: "app-name" }, "Health.md"),
    h("h2", {}, `${CLINIC} asks for your blood pressure readings`),
    h("dl", {}, [["Days", `${period({ start: first, days: request.days })} (${request.days} days)`], ["Times", sentence(TIMES[request.times].label)], ["Why", sentence(REASONS[request.reason].replace("their", "your"))], ["What they get", "Blood pressure, and pulse if you confirm it"]].map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value)))),
    request.note.trim() ? h("p", { class: "quote" }, request.note.trim()) : null,
    h("p", { class: "fine" }, "You check everything before it's sent. The clinic doesn't watch your readings live. If you need help now, contact your clinic or emergency services."),
    live ? [button("Agree", onYes, { id: "phone-agree" }), button("Say no", onNo, { class: "btn sec", id: "phone-decline" })] : [h("span", { class: "btn", "aria-hidden": "true" }, "Agree"), h("span", { class: "btn sec", "aria-hidden": "true" }, "Say no")],
  ];
}

function phone(id) {
  const request = id && requestOf(demo, id);
  if (!request) return null;
  const who = person(demo, request.patientId); const first = who.name.split(" ")[0];
  const step = (change, message) => () => { change(); show({ focus: false }); announce(message); root.querySelector("#phone-next, .phone button")?.focus(); };
  const app = h("p", { class: "app-name" }, "Health.md");
  let screen; let title; let text; let next = null;
  if (request.status === "invited") {
    title = `${first} gets your request`; text = `This is ${first}'s phone. Nothing is shared until they agree.`;
    screen = invitation(request, { live: true, onYes: step(() => answerRequest(demo, id, true), `${first} agreed.`), onNo: step(() => answerRequest(demo, id, false), `${first} said no.`) });
  } else if (request.status === "declined") {
    title = `${first} said no`; text = "Nothing was shared. You'll see that they said no, and you can ask again another time.";
    screen = [app, h("h2", {}, "You said no"), h("p", {}, `${CLINIC} won't get any readings.`)];
    next = button("Back to the clinic", () => go("patient", who.id), { id: "phone-next" });
  } else if (request.status === "collecting" && !request.readings) {
    title = `${first} measures at home`; text = `They use their own blood pressure monitor, as usual. Health.md picks up the readings from ${who.phone === "iPhone" ? "Apple Health" : "Health Connect"}.`;
    screen = [app, h("h2", {}, requestStatus(demo, request)), h("p", {}, `Measure ${TIMES[request.times].label}. Your report is ready to check after ${shortDay(lastDay(request))}.`), h("p", { class: "fine" }, "Nothing has been sent yet.")];
    next = button("Skip to the end", step(() => skipToEnd(demo, id), "Skipped ahead. The report is ready to check."), { id: "phone-next" });
  } else if (request.status === "collecting") {
    title = `${first} checks the report`; text = `It's now ${longDay(demo.now)}. ${first} looks through the readings, then sends them. They can't change a value here, only in the app it came from.`;
    screen = [app, h("h2", {}, `${plural(request.readings.length, "reading")} ready to send`), h("ul", { class: "phone-list", tabindex: 0, "aria-label": "Readings" }, request.readings.map(item => h("li", {}, h("span", {}, moment(item.at)), h("b", {}, `${item.systolic}/${item.diastolic}`)))),
      button(`Send to ${CLINIC}`, step(() => sendReport(demo, id), "Sent. The clinic has a new report."), { id: "phone-send" })];
  } else {
    const done = demo.reports.find(item => item.requestId === id);
    title = "The report has arrived"; text = `${first} is done. The report is waiting in the clinic.`;
    screen = [app, h("h2", {}, "Sent"), h("p", {}, `${CLINIC} has your report from ${period(request)}.`), h("p", { class: "fine" }, "Sharing has ended. The clinic has to ask again for more.")];
    next = button("Read the report", () => go("report", done.id), { id: "phone-next" });
  }
  return [h("div", { class: "split" }, h("div", { class: "top grow" }, link("Back to patients", "patients", null, { class: "back" }), heading(title), h("p", { class: "lead" }, text), next ? h("div", { class: "row" }, next) : null), h("div", { class: "side-phone" }, phoneFrame(screen)))];
}

function activity() {
  const items = [...demo.activity].map((item, order) => ({ ...item, order })).sort((a, b) => b.at - a.at || b.order - a.order);
  return [
    h("div", { class: "top" }, heading("Activity"), h("p", { class: "lead" }, "Who asked, sent, opened and reviewed, and when. No readings are shown here.")),
    h("section", {}, table("Activity", ["When", "Who", "What", "Patient"], items.map(item => h("tr", {}, h("td", { class: "nowrap" }, ago(item.at)), h("td", {}, item.who), h("td", {}, item.what), h("td", {}, person(demo, item.patientId).name))))),
  ];
}

addEventListener("popstate", () => show());
show({ focus: false });
