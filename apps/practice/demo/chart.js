// Blood pressure over time: two labeled lines on one mmHg axis, every reading a dot. No thresholds or color
// judgments. The readings table under it holds the same values; the hover and keyboard readout only repeats them.
const SVG = "http://www.w3.org/2000/svg";
export const s = (tag, attributes = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
};
const SERIES = [["systolic", "Systolic"], ["diastolic", "Diastolic"]];

export function pressureChart(readings, { day, moment, label }) {
  const holder = document.createElement("div");
  holder.className = "chart";
  const tip = document.createElement("div");
  tip.className = "tip"; tip.hidden = true;
  let selected = -1; let width = 0;

  const draw = () => {
    const phone = width < 560;
    const height = phone ? 260 : 320; const left = 40; const right = phone ? 12 : 92; const top = phone ? 30 : 16; const bottom = 34;
    const values = readings.flatMap(item => [item.systolic, item.diastolic]);
    const low = Math.floor((Math.min(...values) - 5) / 20) * 20; const high = Math.ceil((Math.max(...values) + 5) / 20) * 20;
    const first = new Date(readings[0].at); first.setHours(0, 0, 0, 0);
    const last = new Date(readings.at(-1).at); last.setHours(24, 0, 0, 0);
    const x = time => left + ((time - first) / (last - first)) * (width - left - right);
    const y = value => top + ((high - value) / (high - low)) * (height - top - bottom);
    const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", tabindex: 0, "aria-label": label });
    for (let value = low; value <= high; value += 20) svg.append(s("line", { class: "grid", x1: left, x2: width - right, y1: y(value), y2: y(value) }), s("text", { class: "tick", x: left - 10, y: y(value) + 5, "text-anchor": "end" }, String(value)));
    const days = Math.round((last - first) / 86_400_000); const every = Math.max(1, Math.ceil(days / ((width - left - right) / 74)));
    for (let index = 0; index < days; index += every) {
      const noon = new Date(first); noon.setDate(noon.getDate() + index); noon.setHours(12);
      svg.append(s("text", { class: "tick", x: x(noon), y: height - 8, "text-anchor": "middle" }, day(noon)));
    }
    const cross = s("line", { class: "cross", y1: top, y2: height - bottom, visibility: "hidden" });
    svg.append(cross);
    const radius = readings.length > (phone ? 12 : 40) ? 3 : 4;
    const dots = [];
    SERIES.forEach(([key, name], order) => {
      svg.append(s("polyline", { class: `line ${key}`, points: readings.map(item => `${x(item.at)},${y(item[key])}`).join(" ") }));
      dots.push(readings.map(item => { const dot = s("circle", { class: `dot ${key}`, cx: x(item.at), cy: y(item[key]), r: radius }); svg.append(dot); return dot; }));
      if (phone) svg.append(s("line", { class: `line ${key}`, x1: left + order * 110, x2: left + order * 110 + 18, y1: 10, y2: 10 }), s("text", { class: "name", x: left + order * 110 + 24, y: 15 }, name));
      else svg.append(s("text", { class: "name", x: x(readings.at(-1).at) + 14, y: y(readings.at(-1)[key]) + 5 }, name));
    });
    const show = index => {
      dots.forEach(list => list.forEach((dot, at) => dot.setAttribute("r", String(at === index ? radius + 2 : radius))));
      selected = index; tip.hidden = index < 0;
      cross.setAttribute("visibility", index < 0 ? "hidden" : "visible");
      if (index < 0) return;
      const item = readings[index]; const position = x(item.at);
      cross.setAttribute("x1", String(position)); cross.setAttribute("x2", String(position));
      const strong = document.createElement("b"); strong.textContent = `${item.systolic}/${item.diastolic} mmHg`;
      const when = document.createElement("span"); when.textContent = moment(item.at);
      const pulse = document.createElement("span"); pulse.textContent = item.pulse === null ? "No pulse" : `Pulse ${item.pulse}`;
      tip.replaceChildren(strong, pulse, when);
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(Math.max(position, half), width - half)}px`;
    };
    svg.addEventListener("pointermove", event => {
      const pointer = event.clientX - svg.getBoundingClientRect().left;
      show(readings.reduce((best, item, index) => (Math.abs(x(item.at) - pointer) < Math.abs(x(readings[best].at) - pointer) ? index : best), 0));
    });
    svg.addEventListener("pointerleave", () => show(-1));
    svg.addEventListener("blur", () => show(-1));
    svg.addEventListener("focus", () => { if (selected < 0 && svg.matches(":focus-visible")) show(0); });
    svg.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault(); show(Math.min(readings.length - 1, Math.max(0, selected + step)));
    });
    selected = -1; tip.hidden = true;
    holder.replaceChildren(svg, tip);
  };
  new ResizeObserver(([entry]) => { const next = Math.floor(entry.contentRect.width); if (next && next !== width) { width = next; draw(); } }).observe(holder);
  return holder;
}
