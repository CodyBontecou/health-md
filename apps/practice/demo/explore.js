// The data table: every value in one report, by type or day, in any order. It shows the same columns and rows as the spreadsheet.
import { GROUPS, typeOf, typesIn } from "./catalog.js";
import { clock, h, plural, sentence, tableDay } from "./dom.js";
import { sortRows, startOfDay, toCsv, toTable, typesWithData } from "./model.js";

const PAGE = 50; // rows at a time, so a report with every type stays quick
const kept = new WeakMap(); // report -> what a person chose, kept while they go back and forth
const shown = (column, value) => (typeof value === "number" ? value.toLocaleString("en-US", { minimumFractionDigits: column.type.form === "pressure" ? 0 : column.type.decimals, maximumFractionDigits: 2 }) : value);

export function explorer(report, request, address, download) {
  const sent = typesWithData(report.data);
  if (!kept.has(report)) kept.set(report, { show: "all", day: "all", sort: "when", down: false, from: 0 });
  const view = kept.get(report);
  const dayNumber = time => Math.round((time - startOfDay(request.start)) / 86_400_000) + 1; // days go by number, so a link still works tomorrow
  const days = [...new Set(toTable(report).rows.map(row => startOfDay(row.at).getTime()))].sort((a, b) => a - b);
  const groups = GROUPS.map(group => [group, typesIn(group.id).map(type => type.id).filter(id => sent.includes(id))]).filter(([, ids]) => ids.length);
  const chosen = () => (view.show === "all" ? sent : groups.find(([group]) => `all-${group.id}` === view.show)?.[1] ?? [view.show]);
  const asked = Object.fromEntries(["show", "day", "sort", "order", "page"].map(name => [name, address.chosen(name)]));
  if (Object.values(asked).some(value => value !== null)) {
    const shows = ["all", ...sent, ...groups.map(([group]) => `all-${group.id}`)]; const page = Math.floor(Number(asked.page));
    Object.assign(view, { show: shows.includes(asked.show) ? asked.show : "all", day: days.some(day => String(dayNumber(day)) === asked.day) ? asked.day : "all", sort: asked.sort ?? "when", down: asked.order === "down", from: page > 1 ? (page - 1) * PAGE : 0 });
  }
  const option = (value, text, current) => h("option", { value, selected: value === current }, text);
  const change = values => { Object.assign(view, { from: 0 }, values); draw(); };
  const count = h("p", { class: "small", role: "status", id: "table-count" }); const area = h("div", { class: "tablewrap", tabindex: 0, role: "region", "aria-label": "Data table. Scroll to see more." }); const pager = h("div", { class: "row noprint" });

  /** The table for the current choices, before it's cut into pages. */
  const current = () => {
    const all = toTable(report, chosen());
    if (view.sort !== "when" && !all.columns.some(column => column.key === view.sort)) Object.assign(view, { sort: "when", down: false });
    return { columns: all.columns, rows: sortRows(view.day === "all" ? all.rows : all.rows.filter(row => dayNumber(startOfDay(row.at)) === Number(view.day)), view.sort, view.down) };
  };
  const order = columns => {
    if (view.sort === "when") return view.down ? "newest first" : "oldest first";
    const column = columns.find(item => item.key === view.sort); const words = ["event", "clock", "fact"].includes(column.type.form);
    return `${column.name}, ${words ? (view.down ? "Z to A" : "A to Z") : view.down ? "highest first" : "lowest first"}`;
  };
  function draw(focus = null) {
    const { columns, rows } = current(); if (view.from >= rows.length) view.from = 0;
    address.remember({ show: view.show === "all" ? null : view.show, day: view.day === "all" ? null : view.day, sort: view.sort === "when" ? null : view.sort, order: view.down ? "down" : null, page: view.from ? view.from / PAGE + 1 : null });
    const notes = rows.some(row => row.notes.length); const page = rows.slice(view.from, view.from + PAGE);
    const head = (key, title) => {
      const on = view.sort === key; const id = `sort-${key.replaceAll(".", "-")}`;
      return h("th", { scope: "col", "aria-sort": on ? (view.down ? "descending" : "ascending") : null }, h("button", { type: "button", class: "sort", id, onclick: () => { Object.assign(view, { from: 0, down: on && !view.down, sort: key }); draw(id); } }, h("span", {}, title), h("span", { class: "way", "aria-hidden": "true" }, on ? (view.down ? "↓" : "↑") : "")));
    };
    const { scrollLeft } = area;
    area.replaceChildren(h("table", { class: "data" },
      h("thead", {}, h("tr", {}, head("when", "When"), columns.map(column => head(column.key, [sentence(column.name.replace("Blood pressure, ", "")), column.unit ? [" ", h("span", { class: "sub" }, column.unit)] : null])), notes ? h("th", { scope: "col" }, h("span", { class: "sort" }, "Note")) : null)),
      h("tbody", {}, page.map(row => h("tr", {}, h("th", { scope: "row" }, tableDay(row.at), h("span", { class: "sub" }, row.timed ? clock(row.at) : "Whole day")),
        columns.map(column => { const value = row.values[column.key]; return h("td", {}, value === undefined || value === null ? "" : shown(column, value)); }), notes ? h("td", {}, row.notes.join(". ")) : null)))));
    area.scrollTop = 0; area.scrollLeft = scrollLeft;
    count.textContent = `${rows.length > PAGE ? `Rows ${view.from + 1} to ${view.from + page.length} of ${rows.length}` : plural(rows.length, "row")}. ${sentence(order(columns))}.`;
    const turn = (id, text, from, off) => h("button", { type: "button", class: "btn sec", id, disabled: off, onclick: () => { view.from = from; draw(id); } }, text);
    pager.replaceChildren(...(rows.length > PAGE ? [turn("rows-back", "Previous rows", view.from - PAGE, view.from === 0), turn("rows-next", "Next rows", view.from + PAGE, view.from + PAGE >= rows.length)] : []));
    if (focus) { const target = document.getElementById(focus); (target?.disabled ? pager.querySelector("button:not(:disabled)") : target)?.focus({ preventScroll: true }); }
  }
  draw();
  return h("section", { class: "explore" },
    h("div", { class: "fields noprint" },
      h("label", { class: "field" }, "Show", h("select", { id: "table-show", onchange: event => change({ show: event.target.value }) }, option("all", sent.length === 1 ? "The one type they sent" : `All ${sent.length} types`, view.show),
        groups.map(([group, ids]) => h("optgroup", { label: group.name }, ids.length > 1 && groups.length > 1 ? option(`all-${group.id}`, `All of ${group.name.split(",")[0]}`, view.show) : null, ids.map(id => option(id, typeOf(id).name, view.show)))))),
      h("label", { class: "field" }, "Days", h("select", { id: "table-day", onchange: event => change({ day: event.target.value }) }, option("all", days.length === 1 ? "The one day with data" : `All ${days.length} days with data`, view.day), days.map(day => option(String(dayNumber(day)), tableDay(new Date(day)), view.day))))),
    h("p", { class: "small noprint" }, "Choose a column's name to sort by it. Choose it again to turn the order around. A blank means nothing was sent for that moment."),
    count, area, pager,
    h("div", { class: "row noprint" }, h("button", { type: "button", class: "linkbtn", id: "download-table", onclick: () => download(toCsv(current())) }, "Download what's shown as a spreadsheet")));
}
