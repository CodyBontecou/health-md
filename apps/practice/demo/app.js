import {
  CLINIC, LENGTHS, NEWCOMER, REASONS, TIMES, YOU, chosenTypes, createDemo, daysAreOver, lastDay, measured, noteFor, patientsByNextStep, person, latestRequest,
  reportOf, reportStatus, reportsNewestFirst, requestOf, requestStatus, everyType, playBack, startOfDay, take, toCsv, toTable, typesWithData, unavailableOn, written,
} from "./model.js";
import { GROUPS, TYPES, inOrder, isPrivate, typeOf, typesIn, typesText, valueText } from "./catalog.js";
import { bullets, button, cards, clock, h, longDay, moment, period, plural, sentence, shortDay, subheading } from "./dom.js";
import { picker } from "./picker.js";
import { howMuch, reportSections } from "./report.js";
import { explorer } from "./explore.js";
import { fromOldHash, pageAt, pathOf, query } from "./routes.js";
import { smallChart, threads } from "./welcome.js";

const SITE = "https://healthmd.app";
const APP_STORE = "https://apps.apple.com/us/app/health-md/id6757763969";
const GOOGLE_PLAY = "https://play.google.com/store/apps/details?id=com.healthmd.android";
const EMAIL = "support@healthmd.app";
const BOOKING = "https://cal.com/healthmd/practice";
let demo = playBack(history.state?.demo);
let draft = blankDraft();
const root = document.querySelector("#app");
const announce = text => { document.querySelector("#announce").textContent = text; };

function blankDraft() { return { patientId: "jules", types: ["blood_pressure", "resting_heart_rate", "sleep_total", "steps", "weight"], days: 7, times: "morning_evening", reason: "pre_visit", note: noteFor(["blood_pressure"]), ownNote: false }; }

function ago(date) {
  const days = Math.round((startOfDay(demo.now) - startOfDay(date)) / 86_400_000);
  return days === 0 ? `Today, ${clock(date)}` : days === 1 ? `Yesterday, ${clock(date)}` : moment(date);
}

const pages = { "": welcome, reports, report, table, patients, patient, invite, ask, phone, activity, privacy, contact };
const sitePages = new Set(["", "privacy", "contact", "missing"]);
const titles = { "": "Welcome", reports: "Reports", report: "Report", table: "Data table", patients: "Patients", patient: "Patient", invite: "Invite a patient", ask: "Ask for data", phone: "The patient's phone", activity: "Activity", privacy: "Privacy", contact: "Contact", missing: "Not found" };

// What someone did travels in the tab's own history entry, so a refresh keeps it. It isn't in the address, and nothing is stored.
const keep = (address = location.href) => history.replaceState({ demo: written(demo) }, "", address);
/** Does something in the demo, and makes sure a refresh remembers it. */
function act(name, ...details) { const result = take(demo, name, ...details); keep(); return result; }
const chosen = name => new URLSearchParams(location.search).get(name);
/** Writes a page's choices into its address, a moment later so a burst of them is one change. Skipped once someone has moved on. */
function remember() {
  const page = location.pathname; let timer = 0;
  return choices => { clearTimeout(timer); timer = setTimeout(() => { const address = page + query(choices); if (location.pathname === page && page + location.search !== address) keep(address); }, 100); };
}
function go(page, id = null) { history.pushState(null, "", pathOf(page, id)); show(); }
function show({ focus = true } = {}) {
  const old = location.pathname === "/" ? fromOldHash(location.hash) : null;
  if (old) keep(old);
  let { page, id } = pageAt(location.pathname) ?? { page: "missing", id: null };
  if (page === "invite" && person(demo, NEWCOMER.id)) { page = "patient"; id = NEWCOMER.id; keep(pathOf(page, id)); }
  let content = page === "missing" ? null : pages[page](id);
  if (!content) { page = "missing"; content = missing(); }
  root.replaceChildren(sitePages.has(page) ? sitePage(page, content) : shell(page, content));
  keep();
  document.title = `${titles[page]} · Health.md Practice`;
  if (focus) { scrollTo(0, 0); root.querySelector("h1")?.focus({ preventScroll: true }); }
}
function missing() {
  return [h("div", { class: "top" }, heading("Nothing at this address"),
    h("p", { class: "lead" }, "If someone sent you this link, it may be for a request they made themselves. Those stay in their own browser."),
    h("div", { class: "row" }, button("See the reports", () => go("reports"), { id: "missing-reports" })))];
}
const link = (text, page, id = null, attributes = {}) => h("a", { href: pathOf(page, id), ...attributes, onclick: event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); go(page, id); } }, text);
const heading = text => h("h1", { tabindex: -1 }, h("span", { class: "hash", "aria-hidden": "true" }, "#"), h("span", {}, text));

const outside = (text, path, attributes = {}) => h("a", { href: path.startsWith("/") ? `${SITE}${path}` : path, target: "_blank", rel: "noopener", ...attributes }, text, h("span", { class: "sr" }, " (opens in a new tab)"));
const QUESTIONS = ["How patients send you health data today", "Which data you need, and how often", "Roughly how many patients it would be for", "The software you keep patient records in"];
const email = (text = EMAIL, attributes = {}, body = "") => h("a", { href: `mailto:${EMAIL}?subject=${encodeURIComponent("Health.md Practice for our clinic")}${body && `&body=${encodeURIComponent(body)}`}`, ...attributes }, text);
const logo = () => link([h("img", { src: "/brand/mark.png", alt: "", width: 40, height: 40 }), h("span", {}, h("b", {}, "Health.md"), " ", h("span", {}, "Practice"))], "", null, { class: "brand" });
const footer = () => h("footer", { class: "foot" },
  h("p", {}, h("b", {}, "Demo."), " Every patient and health value here is made up. Nothing you type is saved or sent."),
  h("nav", { "aria-label": "About Health.md" }, link("Contact", "contact"), link("Privacy", "privacy", null, { id: "footer-privacy" }), outside("Terms", "/terms-of-service.html"), outside("About Health.md", "/about/")));

/** The pages around the demo: welcome, privacy and contact. */
function sitePage(page, content) {
  const item = (name, text) => link(text, name, null, { id: `menu-${name}`, "aria-current": page === name ? "page" : null });
  return h("div", { class: "page" },
    h("header", { class: "site-head" }, logo(), h("nav", { class: "menu", "aria-label": "Main" }, page === "" ? null : item("reports", "Open the demo"), item("contact", "Contact"))),
    h("main", { class: page === "" ? "site-main wide" : "site-main" }, content), footer());
}

function startOver() { demo = createDemo(); draft = blankDraft(); go("reports"); announce("The demo started over."); }

function shell(page, content) {
  const section = { report: "reports", table: "reports", patient: "patients", invite: "patients", ask: "ask", phone: "patients" }[page] ?? page;
  const fresh = demo.reports.filter(item => !item.openedAt).length;
  const item = (name, text, count = 0) => link(count ? [h("span", {}, text), " ", h("span", { class: "count" }, `${count} new`)] : text, name, null, { "aria-current": section === name ? "page" : null });
  return h("div", { class: "page" }, h("div", { class: "shell" },
    h("aside", { class: "side", "aria-label": "Clinic" },
      logo(),
      h("nav", { class: "menu", "aria-label": "Practice" }, item("reports", "Reports", fresh), item("patients", "Patients"), item("ask", "Ask for data"), item("activity", "Activity")),
      h("div", { class: "who" }, h("span", {}, CLINIC), h("span", {}, YOU), h("span", { id: "demo-date" }, longDay(demo.now)), h("button", { type: "button", class: "linkbtn", id: "start-over", onclick: startOver }, "Start the demo over"))),
    h("main", {}, content)),
    footer());
}

function welcome() {
  const example = demo.reports.find(item => item.patientId === "morgan"); const request = requestOf(demo, example.requestId);
  return [
    h("div", { class: "hero" },
      heading("Health data from home, ready before the visit"),
      h("div", { class: "hero-copy" }, h("p", { class: "lead" }, "For clinics that ask patients to track their health at home. In place of paper logs and phone screenshots, you get ", h("mark", {}, "one clear report"), "."),
        h("div", { class: "row" }, button("Open the demo", () => go("reports"), { id: "open-demo" }), button("Follow one request, start to end", () => go("ask"), { class: "linkbtn", id: "from-start" })),
        h("p", { class: "small" }, "Practice is in development. Every patient here is made up.")),
      flow(example, request)),
    h("section", {}, subheading("How it works"), h("ol", { class: "three" },
      stage("You ask", `Pick from ${TYPES.length} types of health data, and for how long.`, h("div", { class: "ask-card" }, h("p", {}, "Ask ", ...["Jules Example", " to share ", "blood pressure, sleep, weight and steps", " for ", "7\u00a0days", ", ", REASONS.pre_visit, "."].map((text, index) => (index % 2 ? text : h("span", { class: "filled" }, text)))), h("p", { class: "quote" }, blankDraft().note), h("span", { class: "btn" }, "Send request"))),
      stage("They agree on their phone", "They can turn any type off. The rest comes from Apple Health or Health Connect, with nothing to type in.", phoneFrame(invitation({ ...blankDraft(), note: "", declined: [], unavailable: [] }, { live: false }))),
      stage("You read it", "A summary first, then a chart and every entry. Save it as a PDF for the patient's record.", sectionList(example, request)))),
    h("section", { class: "app-band" },
      h("div", { class: "band-copy" }, subheading("Built on an app people already use"),
        h("p", {}, "Health.md is on the App Store and Google Play today. People use it to take their own health data out of Apple Health and Health Connect."),
        h("ul", { class: "plain" }, bullets(["It only reads health data. It never changes it.", "It works without a Health.md account.", "Its clinician report turns their data into a PDF for an appointment, made on the phone. That's part of the paid app."])),
        h("p", { class: "band-note" }, "Requests from a clinic, as shown in this demo, are still in development."),
        h("div", { class: "row" }, outside(h("img", { src: "/brand/app-store.svg", width: 162, height: 54, alt: "Download Health.md on the App Store" }), APP_STORE, { class: "badge" }), outside(h("img", { src: "/brand/google-play.png", width: 209, height: 81, alt: "Get Health.md on Google Play" }), GOOGLE_PLAY, { class: "badge google" }))),
      h("figure", { class: "device" }, h("div", { class: "device-frame" }, h("img", { src: "/brand/clinician-report.webp", width: 603, height: 1311, alt: "The clinician report screen in Health.md: a period of 30 days, with resting heart rate, blood pressure and weight turned on, and a Create PDF button." })), h("figcaption", { class: "sr" }, "Health.md on iPhone"))),
    h("section", { class: "closing" }, h("img", { src: "/brand/mark.png", alt: "", width: 72, height: 72 }), subheading("See if it fits your clinic"),
      h("p", {}, "Practice is still in development, and we're looking for clinics to try it first. Tell us how you collect patients' health data today, and what would make it easier."),
      h("div", { class: "row" }, button("Contact us", () => go("contact"), { id: "contact-us" })),
      h("p", { class: "small" }, "Practice shares documents. It doesn't monitor patients, send alerts or give medical advice.")),
  ];
}
/** Some of a report's latest values, through the heart, into the report itself. */
function flow(item, request) {
  const ids = typesWithData(item.data);
  return h("div", { class: "flow" },
    h("ul", { class: "chips", "aria-label": "Some of the values" }, ids.map(id => h("li", {}, h("b", {}, valueText(typeOf(id), item.data[id].at(-1))), h("span", {}, typeOf(id).name)))),
    threads(ids.length), threads(3, true),
    h("div", { class: "heart" }, h("img", { src: "/brand/mark.png", alt: "", width: 84, height: 84 })),
    h("div", { class: "dots", "aria-hidden": "true" }),
    h("div", { class: "report-card" }, h("b", {}, person(demo, item.patientId).name), h("span", { class: "sub" }, `${plural(ids.length, "type")}, ${period(request)}`),
      h("ul", { class: "small-charts" }, ids.slice(0, 5).map(id => h("li", {}, h("span", {}, typeOf(id).name), smallChart(item.data[id])))), link("Read this report", "report", item.id, { id: "example-report" })));
}
/** One step: the words, then a picture made from the demo's own screens. The picture is hidden from screen readers. */
const stage = (title, text, picture) => h("li", {}, h("h3", {}, title), h("p", {}, text), h("div", { class: "stage", "aria-hidden": "true", inert: true }, picture));
function sectionList(item, request) {
  return h("div", { class: "report-card" }, h("b", {}, "In this report"), h("ul", { class: "slots" }, typesWithData(item.data).map(id => h("li", {}, h("span", {}, typeOf(id).name), h("b", {}, howMuch(typeOf(id), item.data[id], request))))));
}

function contact() {
  return [
    h("div", { class: "top" }, heading("Talk to us about your clinic"),
      h("p", { class: "lead" }, "Book a 20-minute video call, or email ", email(), "."),
      h("div", { class: "row" }, outside("Book a call", BOOKING, { class: "btn", id: "book-call" }), email("Write an email", { class: "btn sec", id: "write-email" }, `${QUESTIONS.map(text => `${text}:\r\n\r\n`).join("\r\n")}Please leave out patient names, records and health data.`)),
      h("p", { class: "small" }, "Booking opens Cal.com in a new tab. Email opens in your own email app with the questions below already in it.")),
    h("section", {}, subheading("Good things to include"), h("ul", { class: "plain" }, bullets(QUESTIONS.map(text => `${text}.`)))),
    h("section", {}, subheading("Please leave out"), h("p", {}, "Don't include patient names, records or health data. We don't need them, and email and booking forms aren't the place for them.")),
  ];
}

function privacy() {
  return [
    h("div", { class: "top" }, heading("Privacy in this demo"), h("p", { class: "small" }, "Last updated December 28, 2026"),
      h("p", { class: "lead" }, h("mark", {}, "Nothing you type in the demo is saved or sent to us."), " It runs in your browser. The tab you have open remembers what you did, so you can refresh the page. Choose \"Start the demo over\" to clear it.")),
    h("section", {}, subheading("What's in the demo"), h("ul", { class: "plain" }, bullets([
      "Every patient, clinic and health value is made up.",
      "Notes you type stay on the open page, and are gone when you refresh it. Please don't type anything about a real patient.",
      "The address of a page says what you're looking at, like the made-up patient and your filters, so you can share the link. It doesn't include anything you type, or what you did, like marking a report as reviewed.",
      "If you download a report, the file is made on your device and stays there."]))),
    h("section", {}, subheading("What we collect"), h("ul", { class: "plain" }, bullets([
      "The demo has no account, no cookies, no ads and no analytics.",
      "Cloudflare hosts the page. Like any web host, it handles technical details such as your IP address, your browser type and the address of the page you open to deliver the page and keep it secure.",
      "If you email us, we get your address and what you write, and use them to answer you.",
      "If you book a call, that happens on Cal.com, not in the demo. Cal.com and we get the name, email address and clinic name you enter, and use them to arrange the call. Google gets them too, because the call goes in our Google Calendar and happens on Google Meet. Cal.com's and Google's own privacy policies apply there."]))),
    h("section", {}, subheading("The rest of Health.md"),
      h("p", {}, "This page covers the demo only. The Health.md apps, Health.md Cloud and healthmd.app work differently, and are covered by the ", outside("Health.md privacy policy", "/privacy-policy.html"), "."),
      h("p", {}, "If Practice becomes a live service for clinics, it will have its own privacy terms before it handles any patient data.")),
    h("section", { id: "before-patients" }, subheading("Before a clinic uses it with real patients"),
      h("p", {}, "Practice isn't ready for real patient data yet, and we won't take any until these are finished:"),
      h("ul", { class: "plain" }, bullets(["A HIPAA review, and a business associate agreement (BAA) to sign with each clinic.", "Where the data is stored, for how long, and how it's deleted.", "Who can sign in, and a record of who opened what.", "A security test by an outside company."])),
      h("p", {}, "None of these are in place today. If your clinic needs something else, ", link("tell us", "contact"), ".")),
    h("section", {}, subheading("Questions"), h("p", {}, "Email ", email(), ".")),
  ];
}

function reports() {
  const all = reportsNewestFirst(demo); const fresh = all.filter(item => !item.openedAt);
  const collecting = demo.requests.filter(item => item.status === "collecting").length;
  return [
    h("div", { class: "top" }, heading(fresh.length ? plural(fresh.length, "new report") : "No new reports"),
      h("p", { class: "lead" }, fresh.length ? [h("mark", {}, fresh.map(item => person(demo, item.patientId).name).join(" and ")), ` sent health data you haven't opened. `] : "You've opened everything patients have sent. ", collecting ? `${plural(collecting, "patient")} ${collecting === 1 ? "is" : "are"} still collecting.` : ""),
      h("div", { class: "row" }, button("Ask for data", () => go("ask"), { id: "ask" }))),
    h("section", {}, subheading("Reports"),
      cards("Reports", ["Patient", "What they sent", "Received", "Status"], all.map(item => {
        const patientInfo = person(demo, item.patientId);
        return h("tr", {}, h("th", { scope: "row" }, link(patientInfo.name, "report", item.id), h("span", { class: "sub" }, patientInfo.ref)), h("td", {}, sentence(typesText(typesWithData(item.data))), h("span", { class: "sub" }, period(requestOf(demo, item.requestId)))), h("td", {}, ago(item.receivedAt)), h("td", {}, status(reportStatus(item))));
      }))),
  ];
}
const status = text => (text === "New" ? h("mark", { class: "status" }, text) : h("span", { class: "status" }, text));

function report(id) {
  if (!id || !reportOf(demo, id)) return null;
  const item = reportOf(demo, id); if (!item.openedAt) act("openReport", id); const request = requestOf(demo, item.requestId); const who = person(demo, item.patientId);
  const sent = typesWithData(item.data);
  /** A button that marks the report, and unmarks it when chosen again. */
  const mark = (name, done, words, change, undo, attributes) => button(done ? words.on : words.off, () => { act(done ? undo : change, id); show({ focus: false }); announce(done ? words.undone : `${words.on}.`); root.querySelector(`#${name}`)?.focus({ preventScroll: true }); }, { id: name, class: `btn ${attributes}${done ? " on" : ""}`, "aria-description": done ? "Choose again to undo" : null });
  const others = reportsNewestFirst(demo).filter(other => other.patientId === item.patientId && other.id !== id);
  return [
    h("div", { class: "top" }, link("Back to reports", "reports", null, { class: "back noprint" }), heading(who.name),
      h("p", { class: "small" }, `Born ${who.born} · ${who.ref} · ${who.phone}`),
      h("p", { class: "lead" }, h("mark", {}, sentence(typesText(sent))), ` from ${longDay(request.start)} to ${longDay(lastDay(request))}.`),
      h("ul", { class: "plain", id: "why-asked" }, h("li", {}, h("span", { class: "fact muted" }, "Why you asked"), h("span", { class: "grow" }, sentence(REASONS[request.reason]))), request.note ? h("li", {}, h("span", { class: "fact muted" }, "Your note"), h("span", { class: "grow" }, request.note)) : null),
      h("div", { class: "row noprint", id: "report-actions" },
        mark("review", Boolean(item.reviewedAt), { on: "Reviewed", off: "Mark as reviewed", undone: "No longer marked as reviewed." }, "reviewReport", "undoReview", ""),
        mark("acknowledge", Boolean(item.acknowledgedAt), { on: "Acknowledged", off: "Acknowledge", undone: "No longer acknowledged." }, "acknowledgeReport", "undoAcknowledge", "sec"),
        link("See the data as a table", "table", id, { class: "linkbtn", id: "open-table" }),
        h("button", { type: "button", class: "linkbtn", onclick: () => print() }, "Print or save as PDF"),
        h("button", { type: "button", class: "linkbtn", id: "download", onclick: () => download(toCsv(toTable(item)), fileName(item, who)) }, "Download a spreadsheet")),
      h("p", { class: "small noprint" }, `The spreadsheet has everything in this report, with a column for each type: ${typesText(sent)}. `, h("button", { type: "button", class: "linkbtn", id: "download-every", onclick: () => download(toCsv(toTable(everyType(demo.now))), "demo-every-type.csv") }, `Download an example with all ${TYPES.length} types`)),
      h("p", { class: "small noprint" }, "Acknowledge means you received it. Reviewed means you read it. Each is recorded on its own, so marking one never marks the other. Tap either again to undo it. For the patient's record, save the PDF and attach it like any other document.")),
    ...reportSections(item, request, who, { open: chosen("open"), remember: remember() }),
    h("section", {}, subheading("What happened"), h("ul", { class: "plain" }, [["Received", item.receivedAt], ["Opened", item.openedAt], ["Acknowledged", item.acknowledgedAt], ["Reviewed", item.reviewedAt]].map(([name, when]) => h("li", {}, h("span", { class: "fact" }, name), h("span", { class: when ? "" : "muted" }, when ? ago(when) : "Not yet"))))),
    others.length ? h("section", { class: "noprint" }, subheading("Other reports"), h("ul", { class: "plain" }, others.map(other => h("li", {}, h("span", { class: "dash", "aria-hidden": "true" }, "-"), link(period(requestOf(demo, other.requestId)), "report", other.id), h("span", { class: "muted" }, reportStatus(other)))))) : null,
    h("section", { class: "noprint" }, subheading("Would this help your clinic?"), h("p", {}, "Tell us what you'd want in a report like this one."), h("div", { class: "row" }, button("Talk to us", () => go("contact"), { id: "report-contact" }))),
  ];
}
/** Every value in one report, to look through on screen. */
function table(id) {
  const item = id && reportOf(demo, id);
  if (!item) return null;
  const request = requestOf(demo, item.requestId); const who = person(demo, item.patientId);
  return [
    h("div", { class: "top" }, link("Back to the report", "report", id, { class: "back noprint" }), heading(`${who.name}'s data`),
      h("p", { class: "lead" }, `Every value they sent, from ${longDay(request.start)} to ${longDay(lastDay(request))}.`)),
    explorer(item, request, { chosen, remember: remember() }, csv => download(csv, fileName(item, who))),
  ];
}
const fileName = (item, who) => `demo-${who.name.toLowerCase().replaceAll(" ", "-")}-${fileDay(item.receivedAt)}.csv`;
const fileDay = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
// The mark at the start tells Excel the file is UTF-8, so units like °F read correctly.
function download(text, name) {
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv;charset=utf-8" }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce("Spreadsheet downloaded.");
}

function patients() {
  return [
    h("div", { class: "top" }, heading("Patients"), h("p", { class: "lead" }, `${plural(demo.patients.length, "patient")}. The ones waiting on you come first.`), h("div", { class: "row" }, button("Ask for data", () => go("ask")), person(demo, NEWCOMER.id) ? null : button("Invite a patient", () => go("invite"), { class: "btn sec", id: "invite" }))),
    h("section", {}, cards("Patients", ["Patient", "Latest request", "Where it is"], patientsByNextStep(demo).map(({ who, next }) => {
      const request = latestRequest(demo, who.id);
      return h("tr", {}, h("th", { scope: "row" }, link(who.name, "patient", who.id), h("span", { class: "sub" }, who.ref)), h("td", {}, request ? [sentence(typesText(request.types)), h("span", { class: "sub" }, `${request.days} days`)] : h("span", { class: "muted" }, "None")), h("td", {}, next.rank === 0 ? [h("mark", {}, next.text), " ", link("Read it", "report", next.report.id, { "aria-label": `Read ${who.name}'s new report` })] : next.text));
    }))),
  ];
}

function invite() {
  if (person(demo, NEWCOMER.id)) return null;
  const first = NEWCOMER.name.split(" ")[0];
  const screen = [appName(), h("h2", {}, `${CLINIC} would like to connect with you`), h("p", {}, "They can then ask you for health data. You decide each time, and you can say no."), h("p", { class: "fine" }, "Connecting shares nothing by itself."),
    button("Connect", () => { act("connectNewcomer"); draft = { ...blankDraft(), patientId: NEWCOMER.id }; go("ask"); announce(`${first} is connected. You can ask for data now.`); }, { id: "invite-connect" })];
  return [h("div", { class: "split" },
    h("div", { class: "top grow" }, link("Back to patients", "patients", null, { class: "back" }), heading("Invite a patient"),
      h("p", { class: "lead" }, `Give ${NEWCOMER.name} a link that works once. It opens Health.md on their phone, and says nothing about their health.`),
      h("p", { class: "small" }, `This is ${first}'s phone after opening the link. Choose Connect to continue as ${first}.`)),
    h("div", { class: "side-phone" }, phoneFrame(screen)))];
}

function patient(id) {
  const who = person(demo, id);
  if (!who) return null;
  const requests = demo.requests.filter(item => item.patientId === id).sort((a, b) => b.sentAt - a.sentAt);
  return [
    h("div", { class: "top" }, link("Back to patients", "patients", null, { class: "back" }), heading(who.name), h("p", { class: "small" }, `Born ${who.born} · ${who.ref} · uses Health.md on ${who.phone}`),
      h("div", { class: "row" }, button("Ask for data", () => { draft = { ...blankDraft(), patientId: id }; go("ask"); }))),
    h("section", {}, subheading("Requests"), requests.length ? null : h("p", {}, "You haven't asked them for anything yet."), h("ul", { class: "plain lined" }, requests.map(request => {
      const done = demo.reports.find(item => item.requestId === request.id);
      return h("li", {}, h("div", { class: "grow" }, h("b", {}, sentence(typesText(request.types))), h("span", { class: "sub" }, `${period(request)}, ${REASONS[request.reason]}`)), h("span", {}, done ? reportStatus(done) : requestStatus(demo, request)),
        done ? link("Read the report", "report", done.id) : request.status === "declined" ? null : link("See their phone", "phone", request.id));
    }))),
  ];
}

/** The request being written, from the address when it says. The note is never in there, so it starts from the usual one. */
function draftFromAddress() {
  const types = chosen("types"); const days = Number(chosen("days")); const patientId = chosen("patient");
  if (patientId && person(demo, patientId)) draft.patientId = patientId;
  if (types !== null) draft.types = inOrder(types.split(","));
  if (LENGTHS.includes(days)) draft.days = days;
  if (chosen("times") in TIMES) draft.times = chosen("times");
  if (chosen("reason") in REASONS) draft.reason = chosen("reason");
}

function ask() {
  draftFromAddress(); const write = remember();
  const preview = h("div", {}); const what = h("span", { class: "filled" }); const times = h("span", {}); const missing = h("p", { class: "small", id: "not-on-phone" }); const why = h("span", { class: "small", id: "send-why", role: "status" });
  const note = h("textarea", { id: "note", rows: 3, maxlength: 300, value: draft.note, oninput: event => { draft.note = event.target.value; draft.ownNote = true; refresh(); } });
  const send = h("button", { class: "btn", id: "send-request" }, "Send request");
  const pick = (key, label, options) => h("select", { class: "fill", id: `pick-${key}`, "aria-label": label, onchange: event => { draft[key] = key === "days" ? Number(event.target.value) : event.target.value; refresh(); } }, options.map(([value, text]) => h("option", { value, selected: String(draft[key]) === String(value) }, text)));
  times.append(" For ", h("span", { id: "measured" }), ", ask them to measure ", pick("times", "Times", Object.entries(TIMES).map(([key, value]) => [key, value.label])), ".");
  let choices = null;
  function refresh() {
    const who = person(demo, draft.patientId);
    choices?.setPhone(who.phone);
    if (!draft.ownNote) note.value = draft.note = noteFor(draft.types);
    const hand = measured(draft.types); const absent = unavailableOn(who.phone, draft.types);
    what.textContent = typesText(draft.types);
    times.hidden = hand.length === 0; times.querySelector("#measured").textContent = typesText(hand);
    missing.hidden = absent.length === 0; missing.textContent = `${who.name.split(" ")[0]} uses ${who.phone === "iPhone" ? "an iPhone" : "an Android phone"}, which doesn't have ${typesText(absent)}. The rest is still asked for.`;
    send.disabled = absent.length === draft.types.length;
    why.textContent = !draft.types.length ? "Choose at least one type first." : send.disabled ? "Choose a type their phone has." : "In the demo, nothing is really sent.";
    write({ patient: draft.patientId, days: draft.days, times: draft.times, reason: draft.reason, types: draft.types.join(",") || "none" });
    preview.replaceChildren(phoneFrame(invitation({ ...draft, declined: [], unavailable: absent }, { live: false })));
  }
  choices = picker(draft.types, person(demo, draft.patientId).phone, types => { draft.types = types; refresh(); });
  refresh();
  return [
    h("div", { class: "top" }, step(1), heading("Ask for data"), h("p", { class: "small" }, "Ask for anything Health.md reads. The patient sees exactly this, can turn any of it off, and can say no.")),
    h("div", { class: "split" },
      h("form", { class: "grow", onsubmit: event => { event.preventDefault(); const request = act("sendRequest", { ...draft }); draft = blankDraft(); go("phone", request.id); announce("Request sent. This is the patient's phone."); } },
        h("p", { class: "sentence" }, "Ask ", pick("patientId", "Patient", demo.patients.map(item => [item.id, item.name])), " to share ", what, " for ", pick("days", "Number of days", LENGTHS.map(days => [days, `${days} days`])), ", ", pick("reason", "Reason", Object.entries(REASONS)), ".", times),
        missing, choices.node,
        h("label", { class: "field" }, "A note from you", note, h("span", { class: "small" }, "Optional. In the real product, your clinic approves this wording first.")),
        h("div", { class: "row" }, send, why)),
      h("div", { class: "side-phone" }, h("p", { class: "small" }, "What the patient sees"), preview)),
  ];
}

/** Where someone is in the walkthrough: ask, agree, collect, check, read. */
const step = number => h("p", { class: "step" }, `Step ${number} of 5`);
const appName = () => h("p", { class: "app-name" }, h("img", { src: "/brand/mark.png", alt: "", width: 24, height: 24 }), "Health.md");
const phoneFrame = content => h("div", { class: "phone" }, h("div", { class: "screen" }, content));
/** What the patient is asked. Live, each type has a switch; private groups stand apart, as in the app. */
function invitation(request, { live, onYes, onNo, onChoose }) {
  const first = live ? request.start : startOfDay(demo.now);
  const facts = [["Days", `${period({ start: first, days: request.days })} (${request.days} days)`], measured(request.types).length ? ["When to measure", sentence(TIMES[request.times].label)] : null, ["Why", sentence(REASONS[request.reason].replace("their", "your"))]].filter(Boolean);
  const here = request.types.filter(id => !request.unavailable.includes(id));
  return [
    appName(),
    h("h2", {}, `${CLINIC} asks for some of your health data`),
    h("dl", {}, facts.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value)))),
    request.note.trim() ? h("p", { class: "quote" }, request.note.trim()) : null,
    live ? typeSwitches(request, here, onChoose) : !here.length ? null : h("div", { class: "asked" }, h("b", {}, "They ask for"), h("ul", {}, here.slice(0, 4).map(id => h("li", {}, typeOf(id).name)), here.length > 4 ? h("li", {}, `and ${here.length - 4} more`) : null)),
    live && request.unavailable.length ? h("p", { class: "fine" }, `${plural(request.unavailable.length, "type")} they asked for ${request.unavailable.length === 1 ? "isn't" : "aren't"} on this phone.`) : null,
    h("p", { class: "fine" }, "You check everything before it's sent. The clinic sees which types you turn off. It doesn't watch your data live. If you need help now, contact your clinic or emergency services."),
    live ? h("p", { class: "fine", id: "phone-why", role: "status" }) : null,
    live ? [button("Agree", onYes, { id: "phone-agree" }), button("Say no", onNo, { class: "btn sec", id: "phone-decline" })] : [h("span", { class: "btn", "aria-hidden": "true" }, "Agree"), h("span", { class: "btn sec", "aria-hidden": "true" }, "Say no")],
  ];
}
function typeSwitches(request, ids, onChoose) {
  const list = (name, types) => (types.length ? [h("h3", {}, name), h("ul", {}, types.map(type => h("li", {}, h("label", {}, h("span", {}, type.name), h("input", { type: "checkbox", class: "switch", id: `share-${type.id}`, checked: !request.declined.includes(type.id), onchange: event => onChoose(type.id, event.target.checked) })))))] : null);
  const types = ids.map(typeOf); const open = types.filter(type => !isPrivate(type)); const own = types.filter(isPrivate);
  return h("div", { class: "switches", tabindex: 0, role: "group", "aria-label": "What to share" }, list("They ask for", open), list("More private", own));
}

function phone(id) {
  const request = id && requestOf(demo, id);
  if (!request) return null;
  const who = person(demo, request.patientId); const first = who.name.split(" ")[0];
  const then = (change, message) => () => { change(); show({ focus: false }); announce(message); root.querySelector("#phone-next, .phone button")?.focus(); };
  const app = appName();
  // The days can run out while another patient's request is being played.
  if (request.status === "collecting" && !request.data && daysAreOver(demo, request)) act("skipToEnd", id);
  let screen; let title; let text; let next = null; let number = 2;
  if (request.status === "invited") {
    title = `${first} gets your request`; text = `This is ${first}'s phone. They can turn any type off, and nothing is shared until they agree.`;
    screen = invitation(request, { live: true, onChoose: (typeId, on) => { act("chooseType", id, typeId, on); const none = chosenTypes(request).length === 0; root.querySelector("#phone-agree").disabled = none; root.querySelector("#phone-why").textContent = none ? "Turn on at least one type to agree, or say no." : ""; }, onYes: then(() => act("answerRequest", id, true), `${first} agreed.`), onNo: then(() => act("answerRequest", id, false), `${first} said no.`) });
  } else if (request.status === "declined") {
    title = `${first} said no`; text = "Nothing was shared. You'll see that they said no, and you can ask again another time.";
    screen = [app, h("h2", {}, "You said no"), h("p", {}, `${CLINIC} won't get any of your data.`)];
    next = button("Back to the clinic", () => go("patient", who.id), { id: "phone-next" });
  } else if (request.status === "collecting" && !request.data) {
    const from = who.phone === "iPhone" ? "Apple Health" : "Health Connect"; const hand = measured(chosenTypes(request)); const rest = chosenTypes(request).filter(typeId => !hand.includes(typeId)); const { slots } = TIMES[request.times];
    number = 3; title = `${first} collects the data`; text = `They use their own phone, watch and devices, as usual. Health.md picks up the data from ${from}.`;
    screen = [app, h("h2", {}, requestStatus(demo, request)), h("dl", {}, (hand.length ? (slots.length ? slots : ["When you can"]).map(slot => [slot, `Measure ${typesText(hand)}`]) : []).concat(rest.length ? [[`From ${from}`, sentence(typesText(rest))]] : [], [["Ready to check", `After ${shortDay(lastDay(request))}`]]).map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value)))), h("p", { class: "fine" }, "Nothing has been sent yet. You check it all first.")];
    next = button("Skip to the end", then(() => act("skipToEnd", id), "Skipped ahead. The report is ready to check."), { id: "phone-next" });
  } else if (request.status === "collecting") {
    number = 4; title = `${first} checks the report`; text = `It's now ${longDay(demo.now)}. ${first} looks through the data, then sends it. They can't change a value here, only in the app it came from.`;
    const ready = typesWithData(request.data);
    screen = [app, h("h2", {}, `${plural(ready.length, "type")} ready to send`), h("ul", { class: "phone-list", tabindex: 0, "aria-label": "What will be sent" }, ready.map(typeId => h("li", {}, h("span", {}, typeOf(typeId).name), h("b", {}, howMuch(typeOf(typeId), request.data[typeId], request))))),
      button(`Send to ${CLINIC}`, then(() => act("sendReport", id), "Sent. The clinic has a new report."), { id: "phone-send" })];
  } else {
    const done = demo.reports.find(item => item.requestId === id);
    number = 5; title = "The report has arrived"; text = `${first} is done. The report is waiting in the clinic.`;
    screen = [app, h("h2", {}, "Sent"), h("p", {}, `${CLINIC} has your report from ${period(request)}.`), h("ul", { class: "phone-list", tabindex: 0, "aria-label": "What was sent" }, typesWithData(done.data).map(typeId => h("li", {}, h("span", {}, typeOf(typeId).name), h("b", {}, howMuch(typeOf(typeId), done.data[typeId], request))))), h("p", { class: "fine" }, "Sharing has ended. The clinic has to ask again for more.")];
    next = button("Read the report", () => go("report", done.id), { id: "phone-next" });
  }
  return [h("div", { class: "split" }, h("div", { class: "top grow" }, link("Back to patients", "patients", null, { class: "back" }), step(number), heading(title), h("p", { class: "lead" }, text), next ? h("div", { class: "row" }, next) : null), h("div", { class: "side-phone" }, phoneFrame(screen)))];
}

function activity() {
  const items = [...demo.activity].map((item, order) => ({ ...item, order })).sort((a, b) => b.at - a.at || b.order - a.order);
  const holder = h("div", {}); const write = remember(); let activityOf = person(demo, chosen("patient"))?.id ?? "";
  const list = () => holder.replaceChildren(cards("Activity", ["When", "Who", "What", "Patient"], items.filter(item => !activityOf || item.patientId === activityOf).map(item => h("tr", {}, h("td", { class: "nowrap" }, ago(item.at)), h("td", {}, item.who), h("td", {}, item.what), h("td", {}, person(demo, item.patientId).name)))));
  list();
  return [
    h("div", { class: "top" }, heading("Activity"), h("p", { class: "lead" }, "Who asked, sent, opened and reviewed, and when. No health data is shown here.")),
    h("section", {}, h("label", { class: "pick" }, "Show ", h("select", { class: "fill", id: "activity-patient", onchange: event => { activityOf = event.target.value; write({ patient: activityOf }); list(); announce(`Showing ${activityOf ? person(demo, activityOf).name : "all patients"}.`); } }, [["", "all patients"], ...demo.patients.map(who => [who.id, who.name])].map(([value, text]) => h("option", { value, selected: value === activityOf }, text)))), holder),
  ];
}

addEventListener("popstate", () => { if (pageAt(location.pathname)?.page === "ask") draft = { ...blankDraft(), note: draft.note, ownNote: draft.ownNote }; show(); });
show({ focus: false });
