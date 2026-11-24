/*
 * Restricted Fast/Sub encoder adapted from fdeflate 0.3.7, src/compress.rs,
 * src/tables.rs and src/lib.rs. The upstream package is dual MIT/Apache-2.0.
 * This adaptation uses the upstream MIT option.
 *
 * MIT License
 *
 * Permission is hereby granted, free of charge, to any
 * person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the
 * Software without restriction, including without
 * limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software
 * is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions
 * of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
 * TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
 * SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
 * IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */
import { dataFields, ownedBytes } from './internal/native-query.js';
import { metricChartWidth as width, metricChartHeight as height } from './internal/metric-chart-raster.js';

const bytesPerPixel = 4;
const stride = width * bytesPerPixel;
const rasterLength = stride * height;
const maximumIdat = 65_536;
const adlerModulus = 65_521;
const pngSignature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// fdeflate 0.3.7 emits this zlib and dynamic-Huffman header independent of image data.
const fastHeader = new Uint8Array([
            120, 1, 237, 192, 3, 160, 36, 89, 150, 198, 241, 255, 119, 238, 141, 200, 204, 167,
            114, 75, 99, 174, 109, 219, 182, 109, 219, 182, 109, 219, 182, 109, 105, 140, 158, 150,
            74, 175, 158, 50, 51, 34, 238, 249, 118, 183, 106, 122, 166, 135, 59, 107, 213, 15,
]);
const literalLengths = new Uint8Array([
    2, 3, 4, 5, 5, 6, 6, 7, 7, 7, 8, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 9, 10, 10, 10, 10, 10, 10, 10,
    10, 10, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 11, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 11, 11, 11, 11, 11, 11, 11,
    11, 11, 11, 10, 11, 10, 10, 10, 10, 10, 10, 10, 10, 10, 9, 9, 9, 9, 9, 8, 9, 8, 8, 8, 8, 8, 7,
    7, 7, 6, 6, 6, 5, 4, 3, 12, 12, 12, 9, 9, 11, 10, 11, 11, 10, 11, 11, 11, 11, 11, 11, 12, 11,
    12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 9,
]);

const lengthBases = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27,
  31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258] as const;
const matchLengths = new Uint16Array(256);
const matchExtraBits = new Uint8Array(256);
for (let index = 0; index < lengthBases.length; index++) {
  const base = lengthBases[index]!;
  const end = lengthBases[index + 1] ?? 259;
  const extra = index === lengthBases.length - 1 ? 0 : Math.max(0, (index >> 2) - 1);
  matchLengths.fill(257 + index, base - 3, end - 3);
  matchExtraBits.fill(extra, base - 3, end - 3);
}

const literalCodes = new Uint16Array(literalLengths.length);
let nextCode = 0;
for (let bits = 1; bits <= 12; bits++) {
  for (let symbol = 0; symbol < literalLengths.length; symbol++) {
    if (literalLengths[symbol] !== bits) continue;
    let reversed = 0;
    for (let bit = 0; bit < bits; bit++) reversed = (reversed << 1) | ((nextCode >> bit) & 1);
    literalCodes[symbol] = reversed;
    nextCode++;
  }
  nextCode <<= 1;
}

class FastOutputLimit extends Error {}

class FastStream {
  private readonly buffer: Uint8Array;
  private offset = fastHeader.length - 1;
  private bits = fastHeader[fastHeader.length - 1]!;
  private bitCount = 5;
  private adlerLow = 1;
  private adlerHigh = 0;

  constructor(limit: number) {
    this.buffer = new Uint8Array(limit);
    this.buffer.set(fastHeader.subarray(0, -1));
  }

  private byte(value: number): void {
    if (this.offset >= this.buffer.length) throw new FastOutputLimit('Private Fast PNG output exceeds its scope');
    this.buffer[this.offset++] = value;
  }

  private write(value: number, length: number): void {
    this.bits |= value << this.bitCount;
    this.bitCount += length;
    while (this.bitCount >= 8) {
      this.byte(this.bits);
      this.bits >>>= 8;
      this.bitCount -= 8;
    }
  }

  private literal(symbol: number): void {
    this.write(literalCodes[symbol]!, literalLengths[symbol]!);
  }

  private zeroRun(length: number): void {
    this.literal(0);
    let remaining = length - 1;
    while (remaining >= 258) {
      // The low distance code is 0, encoded immediately after symbol 285.
      this.write(literalCodes[285]!, literalLengths[285]! + 1);
      remaining -= 258;
    }
    if (remaining <= 4) {
      this.write(0, remaining * literalLengths[0]!);
      return;
    }
    const index = remaining - 3;
    const extraBits = matchExtraBits[index]!;
    this.literal(matchLengths[index]!);
    this.write(index & ((1 << extraBits) - 1), extraBits + 1);
  }

  writeRow(row: Uint8Array): void {
    let low = this.adlerLow;
    let high = this.adlerHigh;
    for (const byte of row) {
      low += byte;
      high += low;
    }
    // Each call covers only one fixed 4,801-byte row, within exact integer precision.
    this.adlerLow = low % adlerModulus;
    this.adlerHigh = high % adlerModulus;

    // fdeflate resets run state per write_data call. The one-byte row remainder
    // is always literal and is not part of the preceding complete groups.
    let run = 0;
    const complete = row.length - row.length % 8;
    for (let group = 0; group < complete; group += 8) {
      const groupEnd = group + 8;
      let firstNonzero = group;
      while (firstNonzero < groupEnd && row[firstNonzero] === 0) firstNonzero++;
      if (firstNonzero === groupEnd) {
        run += 8;
        continue;
      }
      let literalStart = group;
      if (run > 0) {
        this.zeroRun(run + firstNonzero - group);
        literalStart = firstNonzero;
      }
      let literalEnd = groupEnd;
      while (row[literalEnd - 1] === 0) literalEnd--;
      for (let index = literalStart; index < literalEnd; index++) this.literal(row[index]!);
      run = groupEnd - literalEnd;
    }
    if (run > 0) this.zeroRun(run);
    for (let index = complete; index < row.length; index++) this.literal(row[index]!);
  }

  finish(): Uint8Array {
    this.literal(256);
    if (this.bitCount !== 0) this.byte(this.bits);
    this.byte(this.adlerHigh >>> 8);
    this.byte(this.adlerHigh);
    this.byte(this.adlerLow >>> 8);
    this.byte(this.adlerLow);
    return this.buffer.subarray(0, this.offset);
  }
}

interface PrivatePngChecksum {
  crc32(bytes: Uint8Array): number;
}

function pngChunk(name: string, data: Uint8Array, crc: (input: Uint8Array) => unknown): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < name.length; index++) chunk[4 + index] = name.charCodeAt(index);
  chunk.set(data, 8);
  const sum: unknown = crc(chunk.slice(4, 8 + data.length));
  if (typeof sum !== 'number' || !Number.isInteger(sum) || sum < 0 || sum > 0xffff_ffff) {
    throw new Error('Private PNG checksum unavailable');
  }
  view.setUint32(8 + data.length, sum);
  return chunk;
}

function fastIdat(rgba: Uint8Array, limit: number): Uint8Array {
  const stream = new FastStream(limit);
  const row = new Uint8Array(stride + 1);
  row[0] = 1;
  for (let start = 0; start < rasterLength; start += stride) {
    row.set(rgba.subarray(start, start + bytesPerPixel), 1);
    for (let index = bytesPerPixel; index < stride; index++) {
      row[index + 1] = rgba[start + index]! - rgba[start + index - bytesPerPixel]!;
    }
    stream.writeRow(row);
  }
  return stream.finish();
}

const filteredRowLength = stride + 1;
const rawImageLength = filteredRowLength * height;
const storedBlockLimit = 0xffff;
const storedIdatLength = rawImageLength + 5 * Math.ceil(rawImageLength / storedBlockLimit) + 6;

function storedIdat(rgba: Uint8Array): Uint8Array {
  const idat = new Uint8Array(storedIdatLength);
  idat.set([120, 1]);
  const view = new DataView(idat.buffer);
  let output = 2;
  let imageOffset = 0;
  let rowOffset = 0;
  let low = 1;
  let high = 0;
  for (let remaining = rawImageLength; remaining > 0;) {
    const block = Math.min(remaining, storedBlockLimit);
    remaining -= block;
    idat[output] = remaining === 0 ? 1 : 0;
    view.setUint16(output + 1, block, true);
    view.setUint16(output + 3, storedBlockLimit ^ block, true);
    output += 5;
    for (let index = 0; index < block; index++) {
      // The native stored fallback always emits NoFilter rows.
      const value = rowOffset === 0 ? 0 : rgba[imageOffset++]!;
      idat[output++] = value;
      if (++rowOffset === filteredRowLength) rowOffset = 0;
      low += value;
      high += low;
    }
    low %= adlerModulus;
    high %= adlerModulus;
  }
  view.setUint32(output, (high << 16) | low);
  return idat;
}

function encodeChart(
  input: Uint8Array, extent: Readonly<{ width: number; height: number }>, checksum: PrivatePngChecksum,
  privateLimit: boolean,
): Uint8Array {
  const dimensions = dataFields(extent, ['width', 'height']);
  if (dimensions.width !== width || dimensions.height !== height) throw new Error('Private PNG extent outside scope');
  const rgba = ownedBytes(input, rasterLength);
  if (rgba.length !== rasterLength) throw new Error('Private PNG raster size outside scope');
  const field = dataFields(checksum, ['crc32']).crc32;
  if (!Object.isFrozen(checksum) || typeof field !== 'function') throw new Error('Private PNG checksum unavailable');
  const crc = (bytes: Uint8Array) => Reflect.apply(field, checksum, [bytes]);

  let idat: Uint8Array;
  try {
    idat = fastIdat(rgba, privateLimit ? maximumIdat : storedIdatLength);
  } catch (error) {
    if (privateLimit || !(error instanceof FastOutputLimit)) throw error;
    idat = storedIdat(rgba);
  }
  const ihdr = new Uint8Array(13);
  const fields = new DataView(ihdr.buffer);
  fields.setUint32(0, width);
  fields.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts = [
    pngSignature, pngChunk('IHDR', ihdr, crc), pngChunk('IDAT', idat, crc), pngChunk('IEND', new Uint8Array(), crc),
  ];
  const png = new Uint8Array(idat.length + 57);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/** Encode the fixed native chart extent using the incumbent Fast/Sub or stored branch. */
export function encodeMetricChartPng(
  input: Uint8Array, extent: Readonly<{ width: number; height: number }>, checksum: PrivatePngChecksum,
): Uint8Array {
  return encodeChart(input, extent, checksum, false);
}

/** Keep the existing narrow one-point preview compression bound. */
export function encodePrivateOnePointStepsPng(
  input: Uint8Array, extent: Readonly<{ width: number; height: number }>, checksum: PrivatePngChecksum,
): Uint8Array {
  return encodeChart(input, extent, checksum, true);
}
