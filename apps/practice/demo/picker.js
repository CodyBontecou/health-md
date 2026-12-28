// Choosing what to ask for: starting points, a search, and every type by group. The controls stay in place while
// the choice changes, so the keyboard never loses its spot.
import { GROUPS, TOPICS, TYPES, inOrder, typesIn } from "./catalog.js";
import { h } from "./dom.js";

const onlyOn = type => (type.phones === "ia" ? null : type.phones === "i" ? "iPhone only" : "Android only");

export function picker(start, onChange) {
  const chosen = new Set(start); const boxes = new Map(); const rows = [];
  const total = h("span", { class: "muted", id: "picked", role: "status" });
  const none = h("p", { hidden: true }, "No type matches that search.");
  const set = (ids, on) => { ids.forEach(id => (on ? chosen.add(id) : chosen.delete(id))); update(); };
  const only = ids => { chosen.clear(); set(ids, true); };

  const topics = TOPICS.map(topic => h("button", { type: "button", class: "chip", onclick: () => only(topic.types) }, topic.name));
  const groups = GROUPS.map(group => {
    const types = typesIn(group.id); const ids = types.map(type => type.id); const count = h("span", { class: "muted" });
    const all = h("button", { type: "button", class: "linkbtn", onclick: () => set(ids, !ids.every(id => chosen.has(id))) });
    const items = types.map(type => {
      const box = h("input", { type: "checkbox", id: `type-${type.id}`, onchange: event => set([type.id], event.target.checked) });
      boxes.set(type.id, box);
      const item = h("li", {}, h("label", {}, box, h("span", {}, type.name, onlyOn(type) ? h("span", { class: "sub" }, onlyOn(type)) : null)));
      return { item, text: `${type.name} ${group.name}`.toLowerCase() };
    });
    const node = h("details", { class: "group" }, h("summary", {}, h("b", {}, group.name), group.isPrivate ? h("span", { class: "tag" }, "Private") : null, count), all, h("ul", { class: "types" }, items.map(({ item }) => item)));
    rows.push({ node, items, ids, count, all });
    return node;
  });
  const search = h("input", { type: "search", id: "find-type", placeholder: "Search, for example glucose", autocomplete: "off", oninput: event => {
    const words = event.target.value.trim().toLowerCase(); let found = 0;
    for (const { node, items, all } of rows) {
      let here = 0;
      for (const { item, text } of items) { item.hidden = words !== "" && !text.includes(words); if (!item.hidden) here += 1; }
      node.hidden = here === 0; node.open = words !== "" && here > 0; all.hidden = words !== ""; found += here;
    }
    none.hidden = found > 0;
  }, onkeydown: event => { if (event.key === "Enter") event.preventDefault(); } });

  function update() {
    for (const [id, box] of boxes) box.checked = chosen.has(id);
    for (const { ids, count, all } of rows) {
      const on = ids.filter(id => chosen.has(id)).length;
      count.textContent = on ? `${on} of ${ids.length}` : `${ids.length}`; count.classList.toggle("some", on > 0);
      all.textContent = on === ids.length ? "Choose none" : `Choose all ${ids.length}`;
    }
    TOPICS.forEach((topic, index) => topics[index].setAttribute("aria-pressed", String(topic.types.length === chosen.size && topic.types.every(id => chosen.has(id)))));
    total.textContent = `${chosen.size} chosen`;
    onChange(inOrder([...chosen]));
  }
  const node = h("fieldset", { class: "picker" }, h("legend", {}, "What to ask for"),
    h("div", { class: "chips-row", role: "group", "aria-label": "Starting points" }, topics),
    h("details", { class: "every-type" }, h("summary", { id: "all-types" }, h("b", {}, `See all ${TYPES.length} types`), total),
      h("div", { class: "find" }, h("label", { for: "find-type", class: "sr" }, "Search types"), search),
      none, h("div", { class: "groups" }, groups)));
  const change = onChange; onChange = () => {}; update(); onChange = change;
  return node;
}
