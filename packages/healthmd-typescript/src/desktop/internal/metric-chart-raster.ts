import type { JsonValue } from '../../encoding/types.js';
import { compareStrings } from '../../encoding/utf8.js';

export const metricChartWidth = 1200;
export const metricChartHeight = 675;
type Color = readonly [number, number, number, number];
type MetricPoint = Readonly<{ date: string; value: number | undefined }>;
type Series = { name: string; unit: string; points: MetricPoint[] };
const colors: readonly Color[] = [
  [9, 105, 218, 255], [24, 121, 78, 255], [138, 82, 204, 255],
  [201, 117, 0, 255], [199, 34, 46, 255], [34, 139, 139, 255],
];
const label: Color = [74, 85, 99, 255];
const grid: Color = [225, 229, 235, 255];
const border: Color = [220, 225, 232, 255];

// Native 5×7 glyph rows from healthmd-mcp chart.rs. Unlisted scalars are blank.
const glyphs: Readonly<Record<string, readonly number[]>> = {
  'A': [14, 17, 17, 31, 17, 17, 17],
  'B': [30, 17, 17, 30, 17, 17, 30],
  'C': [14, 17, 16, 16, 16, 17, 14],
  'D': [30, 17, 17, 17, 17, 17, 30],
  'E': [31, 16, 16, 30, 16, 16, 31],
  'F': [31, 16, 16, 30, 16, 16, 16],
  'G': [14, 17, 16, 23, 17, 17, 15],
  'H': [17, 17, 17, 31, 17, 17, 17],
  'I': [31, 4, 4, 4, 4, 4, 31],
  'J': [7, 2, 2, 2, 2, 18, 12],
  'K': [17, 18, 20, 24, 20, 18, 17],
  'L': [16, 16, 16, 16, 16, 16, 31],
  'M': [17, 27, 21, 21, 17, 17, 17],
  'N': [17, 25, 21, 19, 17, 17, 17],
  'O': [14, 17, 17, 17, 17, 17, 14],
  'P': [30, 17, 17, 30, 16, 16, 16],
  'Q': [14, 17, 17, 17, 21, 18, 13],
  'R': [30, 17, 17, 30, 20, 18, 17],
  'S': [15, 16, 16, 14, 1, 1, 30],
  'T': [31, 4, 4, 4, 4, 4, 4],
  'U': [17, 17, 17, 17, 17, 17, 14],
  'V': [17, 17, 17, 17, 17, 10, 4],
  'W': [17, 17, 17, 21, 21, 21, 10],
  'X': [17, 17, 10, 4, 10, 17, 17],
  'Y': [17, 17, 10, 4, 4, 4, 4],
  'Z': [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 16, 30, 1, 1, 30],
  '6': [14, 16, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 1, 14],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '_': [0, 0, 0, 0, 0, 0, 31],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '=': [0, 31, 0, 31, 0, 0, 0],
};

function member(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind !== 'object') return undefined;
  for (let index = value.entries.length - 1; index >= 0; index--) {
    const entry = value.entries[index]!;
    if (entry.key === key) return entry.value;
  }
  return undefined;
}

function string(value: JsonValue | undefined): string | undefined {
  return value?.kind === 'string' ? value.value : undefined;
}

function number(value: JsonValue | undefined): number | undefined {
  if (value?.kind === 'number') {
    const numeric = Number(value.lexeme);
    if (Number.isFinite(numeric)) return numeric;
  }
}

function chartItems(response: JsonValue): readonly JsonValue[] {
  const direct = member(response, 'items');
  if (direct?.kind === 'array') return direct.items;
  const pages = member(response, 'pages');
  return pages?.kind === 'array' ? pages.items.flatMap(page => {
    const items = member(page, 'items');
    return items?.kind === 'array' ? items.items : [];
  }) : [];
}

function collectSeries(response: JsonValue): Series[] | undefined {
  const pending: { name: string; unit: string; point: MetricPoint }[] = [];
  const knownUnits = new Map<string, Set<string>>();
  for (const item of chartItems(response)) {
    if (string(member(item, 'type')) !== 'metric') continue;
    const metric = member(item, 'metric');
    const name = string(member(metric, 'metric_id'));
    const date = string(member(metric, 'owner_date'));
    if (name === undefined || date === undefined) return undefined;
    const typed = member(metric, 'value');
    const type = string(member(typed, 'type'));
    const unit = string(member(typed, 'unit')) ?? (type === 'count' ? 'count' : type === 'duration' ? 's' : 'unknown');
    const valueKey = type === 'duration' ? 'seconds' : type === 'count' || type === 'quantity' ? 'value' : undefined;
    const value = string(member(metric, 'status')) === 'available' && valueKey !== undefined
      ? number(member(typed, valueKey)) : undefined;
    pending.push({ name, unit, point: { date, value } });
    if (unit !== 'unknown') {
      let known = knownUnits.get(name);
      if (!known) knownUnits.set(name, known = new Set());
      known.add(unit);
    }
  }

  const grouped = new Map<string, Map<string, Series>>();
  for (const { name, unit, point } of pending) {
    let groups = grouped.get(name);
    if (!groups) grouped.set(name, groups = new Map());
    const units = unit === 'unknown' ? knownUnits.get(name) ?? [unit] : [unit];
    for (const effective of units) {
      let series = groups.get(effective);
      if (!series) groups.set(effective, series = { name, unit: effective, points: [] });
      series.points.push(point);
    }
  }
  return [...grouped.values()].flatMap(units => [...units.values()])
    .sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.unit, b.unit))
    .slice(0, colors.length)
    .map(series => {
      series.points.sort((a, b) => compareStrings(a.date, b.date));
      return series;
    });
}

function formatNumber(value: number): string {
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  const absolute = Math.abs(value);
  const decimals = absolute >= 1000 ? 0 : absolute >= 10 ? 1 : 2;
  // Rust fixed decimals round the exact binary64 value to nearest with ties to even.
  // toFixed uses a different tie rule and switches to exponential form for large values.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, absolute);
  const bits = view.getBigUint64(0);
  const exponent = Number(bits >> 52n);
  const fraction = bits & 0x000f_ffff_ffff_ffffn;
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n);
  const shift = BigInt((exponent || 1) - 1075);
  const scaled = significand * (10n ** BigInt(decimals));
  let rounded: bigint;
  if (shift >= 0) {
    rounded = scaled << shift;
  } else {
    const divisor = 1n << -shift;
    rounded = scaled / divisor;
    const twiceRemainder = scaled % divisor * 2n;
    if (twiceRemainder > divisor || (twiceRemainder === divisor && rounded % 2n === 1n)) rounded++;
  }
  const digits = String(rounded).padStart(decimals + 1, '0');
  const sign = value < 0 || Object.is(value, -0) ? '-' : '';
  return sign + (decimals === 0 ? digits : digits.slice(0, -decimals) + '.' + digits.slice(-decimals));
}

class Canvas {
  readonly rgba = new Uint8Array(metricChartWidth * metricChartHeight * 4);

  pixel(x: number, y: number, color: Color): void {
    if (x < 0 || y < 0 || x >= metricChartWidth || y >= metricChartHeight) return;
    this.rgba.set(color, 4 * (y * metricChartWidth + x));
  }

  fill(x: number, y: number, columns: number, rows: number, color: Color): void {
    const right = Math.min(metricChartWidth, x + columns);
    const bottom = Math.min(metricChartHeight, y + rows);
    for (let row = y; row < bottom; row++) {
      for (let col = x; col < right; col++) this.pixel(col, row, color);
    }
  }

  line(x: number, y: number, endX: number, endY: number, color: Color): void {
    const dx = Math.abs(endX - x);
    const dy = -Math.abs(endY - y);
    const stepX = x < endX ? 1 : -1;
    const stepY = y < endY ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      this.pixel(x, y, color);
      if (x === endX && y === endY) return;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x += stepX; }
      if (twice <= dx) { error += dx; y += stepY; }
    }
  }

  text(x: number, y: number, value: string, scale: number, color: Color): void {
    let cursor = x;
    for (const character of value) {
      const glyph = glyphs[character >= 'a' && character <= 'z' ? character.toUpperCase() : character];
      if (glyph !== undefined) {
        for (let row = 0; row < glyph.length; row++) {
          const mask = glyph[row]!;
          for (let column = 0; column < 5; column++) {
            if (mask & (1 << (4 - column))) {
              this.fill(cursor + column * scale, y + row * scale, scale, scale, color);
            }
          }
        }
      }
      cursor += 6 * scale;
      if (cursor >= metricChartWidth - 5 * scale) break;
    }
  }

  point(x: number, y: number, color: Color): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (dx * dx + dy * dy <= 16) this.pixel(x + dx, y + dy, color);
      }
    }
  }
}

const left = 92;
const right = metricChartWidth - 54;
const top = 94;
const bottom = metricChartHeight - 88;
const gap = 8;

function plotSeries(
  canvas: Canvas, series: Series, color: Color, panelTop: number, panelHeight: number,
  dates: ReadonlyMap<string, number>,
): void {
  const plotTop = panelTop + 16;
  const plotBottom = panelTop + panelHeight - 3;
  canvas.line(left, plotTop, right, plotTop, grid);
  canvas.line(left, plotBottom, right, plotBottom, grid);
  canvas.line(left, plotTop, left, plotBottom, [100, 110, 122, 255]);
  canvas.fill(left + 8, panelTop + 2, 14, 8, color);
  canvas.text(left + 30, panelTop + 1, `${series.name} [${series.unit}]`, 1, [45, 55, 68, 255]);

  let minimum = Infinity;
  let maximum = -Infinity;
  for (const { value } of series.points) {
    if (value === undefined) continue;
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  if (minimum === Infinity) return;
  if (Math.abs(maximum - minimum) < Number.EPSILON) {
    const padding = Math.max(Math.abs(maximum), 1) * 0.08;
    minimum -= padding;
    maximum += padding;
  }
  canvas.text(38, plotTop, formatNumber(maximum), 1, label);
  canvas.text(38, plotBottom - 6, formatNumber(minimum), 1, label);
  let previous: { x: number; y: number } | undefined;
  for (const { date, value } of series.points) {
    if (value === undefined) {
      previous = undefined;
      continue;
    }
    const index = dates.get(date)!;
    const x = dates.size === 1 ? Math.trunc((left + right) / 2)
      : left + Math.trunc((right - left) * index / (dates.size - 1));
    const ratio = Math.max(0, Math.min(1, (value - minimum) / (maximum - minimum)));
    // Rust's float-to-integer conversion yields zero for NaN.
    const y = plotBottom - (Number.isNaN(ratio) ? 0 : Math.round(ratio * (plotBottom - plotTop)));
    if (previous) {
      for (let offset = -2; offset <= 2; offset++) {
        canvas.line(previous.x, previous.y + offset, x, y + offset, color);
      }
    }
    canvas.point(x, y, color);
    previous = { x, y };
  }
}

/** Render a native-owned typed response or multipage envelope in the incumbent chart layout. */
export function renderMetricChartRgba(response: JsonValue): Uint8Array | undefined {
  const series = collectSeries(response);
  if (!series?.some(group => group.points.some(point => point.value !== undefined))) return undefined;
  const dates = [...new Set(series.flatMap(group => group.points.map(point => point.date)))].sort(compareStrings);
  const indices = new Map(dates.map((date, index) => [date, index]));
  const canvas = new Canvas();
  canvas.fill(0, 0, metricChartWidth, metricChartHeight, [247, 248, 250, 255]);
  canvas.fill(24, 24, metricChartWidth - 48, metricChartHeight - 48, [255, 255, 255, 255]);
  canvas.line(24, 24, metricChartWidth - 24, 24, border);
  canvas.line(24, 24, 24, metricChartHeight - 24, border);
  canvas.line(metricChartWidth - 24, 24, metricChartWidth - 24, metricChartHeight - 24, border);
  canvas.line(24, metricChartHeight - 24, metricChartWidth - 24, metricChartHeight - 24, border);
  canvas.text(52, 48, 'HEALTH.MD DIRECT IPHONE METRICS', 3, [23, 32, 42, 255]);
  const panelHeight = Math.trunc((bottom - top - gap * (series.length - 1)) / series.length);
  series.forEach((group, index) => plotSeries(canvas, group, colors[index]!, top + index * (panelHeight + gap), panelHeight, indices));

  const last = dates[dates.length - 1]!;
  canvas.text(left, bottom + 22, dates[0]!, 1, label);
  canvas.text(Math.max(0, right - [...last].length * 6), bottom + 22, last, 1, label);
  canvas.text(52, metricChartHeight - 48, 'UP TO 6 SERIES; ONLY STATUS=AVAILABLE IS PLOTTED; JSON IS AUTHORITATIVE', 1, label);
  return canvas.rgba;
}
