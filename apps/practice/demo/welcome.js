// Artwork for the welcome page: health data runs through the Health.md heart and comes out as one report, after
// the threads on healthmd.app. Decoration only; the words beside it say the same thing.
import { s } from "./chart.js";

const STRANDS = [-2.6, -1.3, 0, 1.3, 2.6];

/** Threads from each of `count` values to one point. Drawn sideways on wide screens and downward on phones. */
export function threads(count, down = false) {
  const svg = s("svg", { class: `threads ${down ? "down" : "across"}`, viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" });
  for (let index = 0; index < count; index += 1) {
    const from = ((index + 0.5) / count) * 100;
    for (const offset of STRANDS) {
      const start = from + offset; const end = 50 + offset / 3;
      const d = down ? `M${start} 0 C${start} 55 ${end} 45 ${end} 100` : `M0 ${start} C55 ${start} 45 ${end} 100 ${end}`;
      svg.append(s("path", { d, class: offset === 0 ? "main" : "faint" }));
    }
  }
  return svg;
}

/** One type's line without axes, for the small report card. */
export function smallChart(entries) {
  const pressure = entries[0].systolic !== undefined;
  const lines = pressure ? ["systolic", "diastolic"] : ["value"];
  const values = entries.flatMap(item => lines.map(key => item[key]));
  const low = Math.min(...values); const high = Math.max(...values, low + 0.01);
  const first = entries[0].at; const last = entries.at(-1).at;
  const points = key => entries.map(item => `${(((item.at - first) / (last - first)) * 100).toFixed(2)},${(((high - item[key]) / (high - low)) * 100).toFixed(2)}`).join(" ");
  return s("svg", { class: "small-chart", viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" }, ...lines.map(key => s("polyline", { class: `line ${key === "diastolic" ? "diastolic" : "systolic"}`, points: points(key) })));
}
