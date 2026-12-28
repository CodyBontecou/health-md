// Choosing what to ask for: starting points, a search, and every type by group. The controls stay in place while
// the choice changes, so the keyboard never loses its spot.
import { GROUPS, TOPICS, TYPES, inOrder, typesIn } from "./catalog.js";
import { h } from "./dom.js";
import { isOn } from "./model.js";

const onlyOn = type => (type.phones === "ia" ? null : type.phones === "i" ? "iPhone only" : "Android only");

/** What people in a clinic type when they look for these. */
const ALSO = {
  blood_pressure: "bp systolic diastolic", blood_glucose: "bg sugar cgm diabetes", electrocardiograms: "ecg ekg", blood_oxygen: "spo2 o2 saturation sats pulse ox",
  hrv: "hrv sdnn", "android.hrv_rmssd": "hrv", heart_rate_avg: "hr pulse", heart_rate_min: "hr pulse", heart_rate_max: "hr pulse", resting_heart_rate: "rhr hr pulse", walking_heart_rate: "hr pulse",
  afib_burden: "af a-fib", irregular_heart_rhythm_event: "afib arrhythmia", respiratory_rate: "rr breathing", body_temperature: "temp fever", vo2_max: "vo2", fev1: "spirometry", forced_vital_capacity: "fvc spirometry",
  peak_expiratory_flow: "pef asthma", active_energy: "calories", basal_energy: "calories", dietary_energy: "calories",
};
const NOT_HERE = /^(hb)?a1c$|hemoglobin|cholesterol|\bldl\b|\blabs?\b/;

/** Short searches like "hr" only match the start of a word, so they don't find "throat". */
const matches = (text, words) => ` ${text}`.includes(` ${words}`) || (words.length > 2 && text.includes(words));

export function picker(start, phone, onChange) {
  const chosen = new Set(start); const boxes = new Map(); const rows = [];
  const total = h("span", { class: "muted", id: "picked", role: "status" });
  const none = h("p", { hidden: true }, "");
  const set = (ids, on) => { ids.forEach(id => (on ? chosen.add(id) : chosen.delete(id))); update(); };
  const only = ids => { chosen.clear(); set(ids, true); };

  const onPhone = ids => ids.filter(id => isOn(phone, id));
  const isChosen = topic => { const ids = onPhone(topic.types); return ids.length === chosen.size && ids.every(id => chosen.has(id)); };

  const topics = TOPICS.map(topic => h("button", { type: "button", class: "chip", onclick: () => only(onPhone(topic.types)) }, topic.name));
  const groups = GROUPS.map(group => {
    const types = typesIn(group.id); const ids = types.map(type => type.id); const count = h("span", { class: "muted" });
    const all = h("button", { type: "button", class: "linkbtn", onclick: () => { const here = onPhone(ids); set(here.every(id => chosen.has(id)) ? ids : here, !here.every(id => chosen.has(id))); } });
    const items = types.map(type => {
      const box = h("input", { type: "checkbox", id: `type-${type.id}`, onchange: event => set([type.id], event.target.checked) });
      boxes.set(type.id, box);
      const item = h("li", {}, h("label", {}, box, h("span", {}, type.name, onlyOn(type) ? h("span", { class: "sub" }, onlyOn(type)) : null)));
      return { item, text: `${type.name} ${group.name} ${ALSO[type.id] ?? ""}`.toLowerCase() };
    });
    const node = h("details", { class: "group" }, h("summary", {}, h("b", {}, group.name), group.isPrivate ? h("span", { class: "tag" }, "Private") : null, count), all, h("ul", { class: "types" }, items.map(({ item }) => item)));
    rows.push({ node, items, ids, count, all });
    return node;
  });
  const search = h("input", { type: "search", id: "find-type", placeholder: "Search, for example glucose", autocomplete: "off", oninput: event => {
    const words = event.target.value.trim().toLowerCase(); let found = 0;
    for (const { node, items, all } of rows) {
      let here = 0;
      for (const { item, text } of items) { item.hidden = words !== "" && !matches(text, words); if (!item.hidden) here += 1; }
      node.hidden = here === 0; node.open = words !== "" && here > 0; all.hidden = words !== ""; found += here;
    }
    none.hidden = found > 0;
    none.textContent = found ? "" : NOT_HERE.test(words) ? "That's a lab result, which this demo doesn't cover. You can ask for blood glucose." : "No type matches that search.";
  }, onkeydown: event => { if (event.key === "Enter") event.preventDefault(); } });

  function update() {
    for (const [id, box] of boxes) box.checked = chosen.has(id);
    for (const { ids, count, all } of rows) {
      const on = ids.filter(id => chosen.has(id)).length;
      count.textContent = on ? `${on} of ${ids.length}` : `${ids.length}`; count.classList.toggle("some", on > 0);
      const here = onPhone(ids); all.hidden = here.length === 0 || search.value.trim() !== "";
      all.textContent = here.every(id => chosen.has(id)) ? "Choose none" : `Choose all ${here.length}`;
    }
    TOPICS.forEach((topic, index) => topics[index].setAttribute("aria-pressed", String(isChosen(topic))));
    total.textContent = `${chosen.size} chosen`;
    onChange(inOrder([...chosen]));
  }
  const node = h("fieldset", { class: "picker" }, h("legend", {}, "What to ask for"),
    h("div", { class: "chips-row", role: "group", "aria-label": "Starting points" }, topics),
    h("details", { class: "every-type" }, h("summary", { id: "all-types" }, h("b", {}, `See all ${TYPES.length} types`), total),
      h("div", { class: "find" }, h("label", { for: "find-type", class: "sr" }, "Search types"), search),
      none, h("div", { class: "groups" }, groups)));
  const change = onChange; onChange = () => {}; update(); onChange = change;
  /** A starting point follows the patient's phone. Types picked one by one stay as they are. */
  const setPhone = next => { if (next === phone) return; const topic = TOPICS.find(isChosen); phone = next; if (topic) only(onPhone(topic.types)); else update(); };
  return { node, setPhone };
}
