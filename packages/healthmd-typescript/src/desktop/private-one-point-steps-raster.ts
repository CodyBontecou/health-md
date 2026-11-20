import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { canonical, ownedBytes, sameBytes } from './internal/native-query.js';
import { assertPrivateMetricSeriesPage } from './private-ios-v3-metric-series.js';

const width = 1200;
const height = 675;
const title = 'HEALTH.MD DIRECT IPHONE METRICS';
const footer = 'UP TO 6 SERIES; ONLY STATUS=AVAILABLE IS PLOTTED; JSON IS AUTHORITATIVE';
type Color = readonly [number, number, number, number];

// Exact reachable 5×7 glyph rows from healthmd-mcp chart.rs. Brackets, spaces and semicolons are blank.
const glyphs: Readonly<Record<string, readonly number[]>> = {
  'A': [14, 17, 17, 31, 17, 17, 17],
  'B': [30, 17, 17, 30, 17, 17, 30],
  'C': [14, 17, 16, 16, 16, 17, 14],
  'D': [30, 17, 17, 17, 17, 17, 30],
  'E': [31, 16, 16, 30, 16, 16, 31],
  'H': [17, 17, 17, 31, 17, 17, 17],
  'I': [31, 4, 4, 4, 4, 4, 31],
  'J': [7, 2, 2, 2, 2, 18, 12],
  'L': [16, 16, 16, 16, 16, 16, 31],
  'M': [17, 27, 21, 21, 17, 17, 17],
  'N': [17, 25, 21, 19, 17, 17, 17],
  'O': [14, 17, 17, 17, 17, 17, 14],
  'P': [30, 17, 17, 30, 16, 16, 16],
  'R': [30, 17, 17, 30, 20, 18, 17],
  'S': [15, 16, 16, 14, 1, 1, 30],
  'T': [31, 4, 4, 4, 4, 4, 4],
  'U': [17, 17, 17, 17, 17, 17, 14],
  'V': [17, 17, 17, 17, 17, 10, 4],
  'Y': [17, 17, 10, 4, 4, 4, 4],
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
  '.': [0, 0, 0, 0, 0, 12, 12],
  '=': [0, 31, 0, 31, 0, 0, 0],
};

function member(value: JsonValue | undefined, name: string): JsonValue | undefined {
  return value?.kind === 'object' ? value.entries.find(entry => entry.key === name)?.value : undefined;
}

async function readPoint(input: Uint8Array) {
  const bytes = ownedBytes(input, 4096);
  const page = await losslessJson.parse(bytes, { maximumBytes: 4096, yieldToHost: async () => {} });
  if (!page.ok || !sameBytes(bytes, await canonical(page.value))) {
    throw new Error('Private one-point steps raster unavailable.');
  }
  assertPrivateMetricSeriesPage(page.value);
  const items = member(page.value, 'items');
  const metric = member(items?.kind === 'array' ? items.items[0] : undefined, 'metric');
  const date = member(metric, 'owner_date');
  const amount = member(member(metric, 'value'), 'value');
  const count = amount?.kind === 'number' ? exactScalars.parseI64(amount.lexeme) : undefined;
  // This scope includes only positive counts with integer-form native labels at both endpoints.
  if (date?.kind !== 'string' || count === undefined || count < 10_000n || count > 99_999n) {
    throw new Error('Private one-point steps raster unavailable.');
  }
  return { date: date.value, count: Number(count) };
}

class Canvas {
  readonly rgba = new Uint8Array(width * height * 4);

  pixel(x: number, y: number, color: Color): void {
    this.rgba.set(color, 4 * (y * width + x));
  }

  fill(x: number, y: number, columns: number, rows: number, color: Color): void {
    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + columns; col++) this.pixel(col, row, color);
    }
  }

  text(x: number, y: number, value: string, scale: number, color: Color): void {
    let cursor = x;
    for (const character of value.toUpperCase()) {
      const glyph = glyphs[character];
      if (glyph !== undefined) {
        for (let row = 0; row < glyph.length; row++) {
          const mask = glyph[row]!;
          for (let column = 0; column < 5; column++) {
            if ((mask & (1 << (4 - column))) !== 0) {
              this.fill(cursor + column * scale, y + row * scale, scale, scale, color);
            }
          }
        }
      }
      cursor += 6 * scale;
      if (cursor >= width - 5 * scale) break;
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

/** Draw only the closed one-point native steps chart as unencoded, row-major RGBA. */
export async function renderPrivateOnePointStepsRgba(input: Uint8Array): Promise<Uint8Array> {
  const { date, count } = await readPoint(input);
  const canvas = new Canvas();
  const border = [220, 225, 232, 255] as const;
  canvas.fill(0, 0, width, height, [247, 248, 250, 255]);
  canvas.fill(24, 24, width - 48, height - 48, [255, 255, 255, 255]);
  // Native stroke lines include both endpoints. The only lines in this scope are axis-aligned.
  canvas.fill(24, 24, width - 47, 1, border);
  canvas.fill(24, height - 24, width - 47, 1, border);
  canvas.fill(24, 24, 1, height - 47, border);
  canvas.fill(width - 24, 24, 1, height - 47, border);
  canvas.text(52, 48, title, 3, [23, 32, 42, 255]);

  const left = 92;
  const right = width - 54;
  const top = 94;
  const bottom = height - 88;
  const plotTop = top + 16;
  const plotBottom = bottom - 3;
  const grid = [225, 229, 235, 255] as const;
  const label = [74, 85, 99, 255] as const;
  const series = [9, 105, 218, 255] as const;
  canvas.fill(left, plotTop, right - left + 1, 1, grid);
  canvas.fill(left, plotBottom, right - left + 1, 1, grid);
  canvas.fill(left, plotTop, 1, plotBottom - plotTop + 1, [100, 110, 122, 255]);
  canvas.fill(left + 8, top + 2, 14, 8, series);
  canvas.text(left + 30, top + 1, 'steps [count]', 1, [45, 55, 68, 255]);

  const padding = count * 0.08;
  const minimum = count - padding;
  const maximum = count + padding;
  // Both labels exceed 1,000. The admitted integer and 8% padding cannot produce half-integer ties.
  canvas.text(38, plotTop, String(Math.round(maximum)), 1, label);
  canvas.text(38, plotBottom - 6, String(Math.round(minimum)), 1, label);
  const ratio = Math.min(1, Math.max(0, (count - minimum) / (maximum - minimum)));
  canvas.point(Math.trunc((left + right) / 2), plotBottom - Math.round(ratio * (plotBottom - plotTop)), series);

  canvas.text(left, bottom + 22, date, 1, label);
  canvas.text(right - date.length * 6, bottom + 22, date, 1, label);
  canvas.text(52, height - 48, footer, 1, label);
  return canvas.rgba;
}
