// Artwork for the welcome page: home readings run through the Health.md heart and come out as one report, after
// the threads on healthmd.app. Decoration only; the words beside it say the same thing.
import { s } from "./chart.js";

const STRANDS = [-2.6, -1.3, 0, 1.3, 2.6];

/** Threads from each of `count` readings to one point. Drawn sideways on wide screens and downward on phones. */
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

/** The report's two lines without axes, for the small report card. */
export function smallChart(readings) {
  const values = readings.flatMap(item => [item.systolic, item.diastolic]);
  const low = Math.min(...values) - 4; const high = Math.max(...values) + 4;
  const first = readings[0].at; const last = readings.at(-1).at;
  const points = key => readings.map(item => `${(((item.at - first) / (last - first)) * 100).toFixed(2)},${(((high - item[key]) / (high - low)) * 100).toFixed(2)}`).join(" ");
  return s("svg", { class: "small-chart", viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" },
    ...["systolic", "diastolic"].map(key => s("polyline", { class: `line ${key}`, points: points(key) })));
}
