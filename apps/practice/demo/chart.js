// One type over time. Totals for a day are bars from zero; levels and readings are lines with a dot for each value.
// No thresholds or color judgments. The table under a chart holds the same values; the readout only repeats them.
const SVG = "http://www.w3.org/2000/svg";
export const s = (tag, attributes = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
};
const COLORS = ["systolic", "diastolic"];

/** Round axis steps: 1, 2 or 5 times a power of ten, about four of them. */
function axis(low, high, fromZero) {
  const rough = Math.max(high - (fromZero ? 0 : low), 1e-6) / 3.5; const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(value => value * power).find(value => value >= rough);
  const start = fromZero ? 0 : Math.floor(low / step) * step; let end = Math.ceil(high / step) * step;
  if (end === start) end += step;
  const count = Math.round((end - start) / step);
  return { start, end, decimals: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)), ticks: Array.from({ length: count + 1 }, (_, index) => start + index * step) };
}

export function healthChart(entries, { series, bars, unit, start, days, day, when, readout, label }) {
  const holder = document.createElement("div");
  holder.className = "chart";
  const tip = document.createElement("div");
  tip.className = "tip"; tip.hidden = true;
  let selected = -1; let width = 0;

  const draw = () => {
    const phone = width < 560; const several = series.length > 1;
    const height = phone ? 240 : 280; const right = several && !phone ? 92 : 14; const top = several && phone ? 56 : unit ? 34 : 14; const bottom = 34;
    const values = entries.flatMap(item => series.map(([key]) => item[key]));
    const scale = axis(Math.min(...values), Math.max(...values), bars);
    const tickText = value => value.toLocaleString("en-US", { minimumFractionDigits: scale.decimals, maximumFractionDigits: scale.decimals });
    const left = 16 + Math.max(...scale.ticks.map(value => tickText(value).length)) * 9;
    const first = new Date(start); first.setHours(0, 0, 0, 0);
    const last = new Date(first); last.setDate(last.getDate() + days);
    const noon = date => { const middle = new Date(date); middle.setHours(12, 0, 0, 0); return middle; };
    const x = item => { const time = item.timed ? item.at : noon(item.at); return left + ((time - first) / (last - first)) * (width - left - right); };
    const y = value => top + ((scale.end - value) / (scale.end - scale.start)) * (height - top - bottom);
    const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", tabindex: 0, "aria-label": label });
    if (unit) svg.append(s("text", { class: "tick", x: 0, y: 14 }, unit === "h" ? "hours" : unit));
    for (const value of scale.ticks) svg.append(s("line", { class: "grid", x1: left, x2: width - right, y1: y(value), y2: y(value) }), s("text", { class: "tick", x: left - 10, y: y(value) + 5, "text-anchor": "end" }, tickText(value)));
    const every = Math.max(1, Math.ceil(days / ((width - left - right) / 74)));
    for (let index = 0; index < days; index += every) {
      const date = new Date(first); date.setDate(date.getDate() + index);
      svg.append(s("text", { class: "tick", x: x({ at: date, timed: false }), y: height - 8, "text-anchor": "middle" }, day(date)));
    }
    const cross = s("line", { class: "cross", y1: top, y2: height - bottom, visibility: "hidden" });
    svg.append(cross);
    const radius = entries.length > (phone ? 12 : 40) ? 3 : 4; const thick = Math.min(24, Math.max(3, (width - left - right) / days - 6));
    const marks = [];
    series.forEach(([key, name], order) => {
      const color = COLORS[order];
      if (bars) {
        marks.push(entries.map(item => {
          const tall = Math.max(1, y(0) - y(item[key])); const round = Math.min(4, tall, thick / 2); const edge = x(item) - thick / 2;
          const bar = s("path", { class: `bar ${color}`, d: `M${edge} ${y(0)}v${-(tall - round)}q0 ${-round} ${round} ${-round}h${thick - 2 * round}q${round} 0 ${round} ${round}v${tall - round}z` });
          svg.append(bar); return bar;
        }));
        return;
      }
      svg.append(s("polyline", { class: `line ${color}`, points: entries.map(item => `${x(item)},${y(item[key])}`).join(" ") }));
      marks.push(entries.map(item => { const dot = s("circle", { class: `dot ${color}`, cx: x(item), cy: y(item[key]), r: radius }); svg.append(dot); return dot; }));
      if (!several) return;
      if (phone) svg.append(s("line", { class: `line ${color}`, x1: left + order * 110, x2: left + order * 110 + 18, y1: 34, y2: 34 }), s("text", { class: "name", x: left + order * 110 + 24, y: 39 }, name));
      else svg.append(s("text", { class: "name", x: x(entries.at(-1)) + 14, y: y(entries.at(-1)[key]) + 5 }, name));
    });
    const show = index => {
      marks.forEach(list => list.forEach((mark, at) => { if (bars) mark.classList.toggle("on", at === index); else mark.setAttribute("r", String(at === index ? radius + 2 : radius)); }));
      selected = index; tip.hidden = index < 0;
      cross.setAttribute("visibility", index < 0 || bars ? "hidden" : "visible");
      if (index < 0) return;
      const item = entries[index]; const position = x(item);
      cross.setAttribute("x1", String(position)); cross.setAttribute("x2", String(position));
      const [value, ...more] = readout(item);
      const strong = document.createElement("b"); strong.textContent = value;
      tip.replaceChildren(strong, ...[...more, when(item)].map(text => { const line = document.createElement("span"); line.textContent = text; return line; }));
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(Math.max(position, half), width - half)}px`;
    };
    svg.addEventListener("pointermove", event => {
      const pointer = event.clientX - svg.getBoundingClientRect().left;
      show(entries.reduce((best, item, index) => (Math.abs(x(item) - pointer) < Math.abs(x(entries[best]) - pointer) ? index : best), 0));
    });
    svg.addEventListener("pointerleave", () => show(-1));
    svg.addEventListener("blur", () => show(-1));
    svg.addEventListener("focus", () => { if (selected < 0 && svg.matches(":focus-visible")) show(0); });
    svg.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault(); show(Math.min(entries.length - 1, Math.max(0, selected + step)));
    });
    selected = -1; tip.hidden = true;
    holder.replaceChildren(svg, tip);
  };
  // Drawn once at a usual width, so a section opened for printing has its chart, then at the real width.
  width = 700; draw();
  new ResizeObserver(([entry]) => { const next = Math.floor(entry.contentRect.width); if (next && next !== width) { width = next; draw(); } }).observe(holder);
  return holder;
}
