// The body of a report: a section for every type that was sent, by group, then what wasn't sent and how to read it.
import { GROUPS, typeOf, typesIn, typesText, valueText } from "./catalog.js";
import { healthChart } from "./chart.js";
import { smallChart } from "./welcome.js";
import { bullets, cards, clock, dayName, h, moment, period, plural, sentence, subheading, table, tableDay, weekday } from "./dom.js";
import { coverage, daysWithData, startOfDay, summarize, typesWithData } from "./model.js";

const oneADay = type => ["sum", "avg", "clock"].includes(type.form);
/** "7 of 7 days", "13 of 14 times" or "4 entries". */
export function howMuch(type, entries, request) {
  if (type.form === "fact") return valueText(type, entries[0]);
  if (["take", "pressure"].includes(type.form)) { const { asked, withReading } = coverage(request, entries); if (asked) return `${withReading} of ${asked} times`; }
  return oneADay(type) ? `${daysWithData(entries)} of ${request.days} days` : plural(entries.length, "entry").replace("entrys", "entries");
}

/** One line per type, in plain numbers. It never says whether a number is good or bad. */
function summary(report, request, sent, jump) {
  const text = (type, value) => valueText(type, value);
  let levels = false;
  const rows = sent.map(id => {
    const type = typeOf(id); const entries = report.data[id]; const numbers = summarize(type, entries);
    if (numbers && !numbers.average) levels = true;
    const range = !numbers ? null : type.form === "pressure" ? [`${numbers.low.systolic} to ${numbers.high.systolic}`, h("span", { class: "sub" }, `${numbers.low.diastolic} to ${numbers.high.diastolic} diastolic`)] : `${text(type, numbers.low)} to ${text(type, numbers.high)}`;
    const none = words => h("span", { class: "muted" }, words);
    return h("tr", {}, h("th", { scope: "row" }, h("button", { type: "button", class: "linkbtn", onclick: () => jump(id) }, type.name)),
      h("td", {}, !numbers ? none("Not a number") : !numbers.average ? none("Daily levels") : [h("b", {}, text(type, numbers.average)), type.form === "sum" ? " a day" : ""]),
      h("td", {}, range ?? none("Listed below")), h("td", {}, howMuch(type, entries, request)),
      h("td", { class: "trend" }, numbers && entries.length > 2 ? smallChart(entries) : none("No chart")));
  });
  return h("section", { id: "summary" }, subheading("Summary"), cards("Summary of each type", ["Type", "Average", "Lowest to highest", "Recorded", "Over time"], rows),
    h("p", { class: "small" }, "Averages use every entry that was sent.", levels ? " Types that already come as one level a day show only their lowest and highest." : ""));
}

const opened = new Map(); // report id -> the types a person has open, kept while they work on the report
export function reportSections(report, request, who, address) {
  const sent = typesWithData(report.data);
  if (!opened.has(report)) opened.set(report, new Set(sent.slice(0, 3)));
  if (address.open !== null) opened.set(report, new Set(sent.filter(id => address.open.split(",").includes(id))));
  const open = opened.get(report); const sections = []; const usual = sent.slice(0, 3).join();
  const write = () => { const now = sent.filter(id => open.has(id)).join(); address.remember({ open: now === usual ? null : now || "none" }); };
  const section = id => {
    const type = typeOf(id); const entries = report.data[id]; let built = false;
    const body = h("div", { class: "type-body" });
    const build = () => { if (!built) { built = true; body.append(...details(type, entries, request)); } };
    const node = h("details", { class: "type", id: `section-${id}`, open: open.has(id), ontoggle: () => { if (node.open) { build(); open.add(id); } else open.delete(id); write(); } },
      h("summary", {}, h("h3", {}, type.name), h("span", { class: "muted" }, howMuch(type, entries, request))), body);
    if (open.has(id)) build();
    sections.push({ node, build, id });
    return node;
  };
  const groups = GROUPS.map(group => [group, typesIn(group.id).filter(type => sent.includes(type.id))]).filter(([, types]) => types.length)
    .map(([group, types]) => h("section", { class: "report-group" }, subheading(group.name), h("div", { class: "type-list" }, types.map(type => section(type.id)))));
  const all = on => { for (const { node, build } of sections) { if (on) build(); node.open = on; } };
  const jump = id => { const { node, build } = sections.find(item => item.id === id); build(); node.open = true; node.scrollIntoView(); node.querySelector("summary").focus({ preventScroll: true }); };
  // On paper every type has its chart, and the full lists move to the end.
  printing = () => {
    const closed = sections.filter(({ node }) => !node.open).map(({ node }) => node); all(true);
    const appendix = h("section", { class: "appendix" }, subheading("Every entry"), sent.filter(id => typeOf(id).form !== "fact").map(id => h("div", {}, h("h3", {}, typeOf(id).name), entryTable(typeOf(id), report.data[id]))));
    document.querySelector("main").append(appendix);
    return () => { appendix.remove(); closed.forEach(node => { node.open = false; }); };
  };

  const empty = request.types.filter(id => report.data[id]?.length === 0); const typed = Object.values(report.data).flat().filter(entry => entry.manual).length;
  const missing = [["Turned off by the patient", request.declined], [`Not on ${who.phone === "iPhone" ? "iPhone" : "Android"}`, request.unavailable], ["Nothing found on the phone", empty]].filter(([, ids]) => ids.length);
  const phone = who.phone === "iPhone" ? ["Apple Health", "iPhone"] : ["Health Connect", "Android phone"];
  return [
    summary(report, request, sent, jump),
    sent.length > 3 ? h("div", { class: "row noprint" }, h("button", { type: "button", class: "linkbtn", id: "show-all", onclick: () => all(true) }, `Show all ${sent.length} types`), h("button", { type: "button", class: "linkbtn", id: "hide-all", onclick: () => all(false) }, "Hide all")) : null,
    ...groups,
    missing.length ? h("section", {}, subheading("Asked for, but not in this report"), h("ul", { class: "plain lined" }, missing.map(([why, ids]) => h("li", {}, h("b", { class: "fact" }, why), h("span", { class: "grow" }, sentence(ids.map(id => typesText([id])).join(", ")), "."))))) : null,
    h("section", {}, subheading("About this report"), h("ul", { class: "plain" }, bullets([
      `Read from ${phone[0]} on the patient's ${phone[1]}, and sent by the patient.`,
      sent.some(id => oneADay(typeOf(id))) ? "Types with one value a day, like steps or sleep, show the day's total or level as Health.md works it out on the phone." : null,
      "Every entry that was sent is listed. Nothing is judged or left out.",
      typed ? `${plural(typed, "entry").replace("entrys", "entries")} ${typed === 1 ? "was" : "were"} typed in by hand.` : null,
      "A day or time without data doesn't prove nothing happened. The phone may not have recorded it, or may not have been able to read it."].filter(Boolean)))),
  ];
}

let printing = null;
let afterPrint = null;
addEventListener("beforeprint", () => { afterPrint = document.querySelector(".type-list") && printing ? printing() : null; });
addEventListener("afterprint", () => { afterPrint?.(); afterPrint = null; });

function details(type, entries, request) {
  const pressure = type.form === "pressure"; const daily = oneADay(type);
  const numbers = pressure || entries.every(entry => entry.value !== undefined);
  const covered = ["take", "pressure"].includes(type.form) ? coverage(request, entries) : null;
  const chart = numbers && entries.length > 2 ? healthChart(entries, {
    series: pressure ? [["systolic", "Systolic"], ["diastolic", "Diastolic"]] : [["value", type.name]], bars: type.form === "sum", unit: pressure ? "mmHg" : type.unit,
    start: request.start, days: request.days, day: weekday, when: entry => (daily ? tableDay(entry.at) : moment(entry.at)),
    readout: entry => (pressure ? [`${valueText(type, entry)} mmHg`, entry.pulse === null ? "No pulse" : `Pulse ${entry.pulse}`] : [valueText(type, entry)]),
    label: `${type.name}, ${period(request)}. Use the left and right arrow keys to step through the values; the list below has them all.`,
  }) : null;
  if (type.form === "fact") return [h("p", {}, valueText(type, entries[0]))];
  const many = plural(entries.length, "entry").replace("entrys", "entries");
  const list = h("details", { class: "entries" }, h("summary", {}, h("b", {}, entries.length === 1 ? "See the entry" : `See all ${many}`)), entryTable(type, entries));
  return [chart, covered?.asked ? [h("h4", {}, "Times you asked for"), coverageTable(covered, type)] : null, list].flat().filter(Boolean);
}
function entryTable(type, entries) {
  const pressure = type.form === "pressure"; const daily = oneADay(type);
  const manual = entries.some(entry => entry.manual);
  const headers = ["Day", daily ? null : "Time", pressure ? "Blood pressure" : "Value", pressure ? "Pulse" : null, manual ? "Note" : null].filter(Boolean);
  return table(`Every entry for ${type.name}`, headers, entries.map((entry, index) => {
    const same = index > 0 && startOfDay(entries[index - 1].at).getTime() === startOfDay(entry.at).getTime();
    return h("tr", { class: same ? "same" : null }, h("th", { scope: "row" }, same ? h("span", { class: "sr" }, tableDay(entry.at)) : tableDay(entry.at)), daily ? null : h("td", {}, clock(entry.at)), h("td", {}, h("b", {}, valueText(type, entry))),
      pressure ? h("td", {}, entry.pulse ?? h("span", { class: "muted" }, "None")) : null, manual ? h("td", {}, entry.manual ? "Typed in by hand" : "") : null);
  }), "readings");
}
function coverageTable({ rows }, type) {
  return h("div", { class: "tablewrap", tabindex: 0, role: "region", "aria-label": `${type.name} for each time you asked for` }, h("table", { class: "coverage" },
    h("thead", {}, h("tr", {}, h("td", {}), rows[0].days.map(({ day }) => h("th", { scope: "col" }, dayName(day), h("span", { class: "sub" }, String(day.getDate())))))),
    h("tbody", {}, rows.map(row => h("tr", {}, h("th", { scope: "row" }, row.slot), row.days.map(({ count }) => h("td", { class: count ? "has" : "none" }, count ? String(count) : "None")))))));
}
