// Small helpers every page uses: elements, dates and words.
import { addDays } from "./model.js";

/** Builds an element. Text always goes in as text, never as HTML. */
export function h(tag, attributes = {}, ...children) {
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

export const format = options => { const formatter = new Intl.DateTimeFormat("en-US", options); return date => formatter.format(date); };
export const longDay = format({ weekday: "long", month: "long", day: "numeric" });
export const shortDay = format({ month: "short", day: "numeric" });
export const dayName = format({ weekday: "short" });
export const weekday = date => `${dayName(date)} ${date.getDate()}`;
export const tableDay = format({ weekday: "short", month: "short", day: "numeric" });
export const sentence = text => text[0].toUpperCase() + text.slice(1);
export const clock = format({ hour: "numeric", minute: "2-digit" });
export const moment = date => `${shortDay(date)}, ${clock(date)}`;
export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const period = request => `${shortDay(request.start)} to ${shortDay(addDays(request.start, request.days - 1))}`;

export const button = (text, onclick, attributes = {}) => h("button", { type: "button", class: "btn", ...attributes, onclick }, text);
export const subheading = text => h("h2", {}, h("span", { class: "hash", "aria-hidden": "true" }, "##"), h("span", {}, text));
export const table = (label, headers, rows, className = "") => h("div", { class: "tablewrap", tabindex: 0, role: "region", "aria-label": label }, h("table", { class: className }, h("thead", {}, h("tr", {}, headers.map(text => h("th", { scope: "col" }, text)))), h("tbody", {}, rows)));
/** A table that turns into one block per row on a phone, with each value next to its column name. Roles keep it a table there. */
export const cards = (label, headers, rows, attributes = {}) => {
  rows.forEach(row => { row.setAttribute("role", "row"); [...row.children].forEach((cell, index) => { cell.setAttribute("role", cell.tagName === "TH" ? "rowheader" : "cell"); cell.dataset.label = headers[index]; if (cell.tagName === "TD") cell.replaceChildren(h("div", {}, [...cell.childNodes])); }); });
  return h("table", { class: "cards", role: "table", "aria-label": label, ...attributes }, h("thead", { role: "rowgroup" }, h("tr", { role: "row" }, headers.map(text => h("th", { scope: "col", role: "columnheader" }, text)))), h("tbody", { role: "rowgroup" }, rows));
};
export const bullets = items => items.map(text => h("li", {}, h("span", { class: "dash", "aria-hidden": "true" }, "-"), h("span", { class: "grow" }, text)));
