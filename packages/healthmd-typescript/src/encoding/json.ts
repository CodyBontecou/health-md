import type { ByteSink, JsonParseOptions, JsonParseResult, JsonStructuralLimits, JsonValue, LosslessJsonCodec } from './types.js';
import { exactScalars, serdeNumberSteps } from './numbers.js';
import { scalarAt, scalarBytes, utf8Scalar } from './utf8.js';

const QUANTUM = 65536;
const PARSED_ESCAPES: Readonly<Record<number, string>> = { 34: '"', 92: '\\', 47: '/', 98: '\b', 102: '\f', 110: '\n', 114: '\r', 116: '\t' };
const WRITTEN_ESCAPES: Readonly<Record<number, string>> = { 34: '\\"', 92: '\\\\', 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' };
class Malformed extends Error {}
class Work {
  private used = 0;
  constructor(private readonly yieldToHost: () => Promise<void>) {}
  async take(amount: number): Promise<void> {
    while (amount > 0) {
      if (this.used === QUANTUM) await this.pause();
      const piece = Math.min(amount, QUANTUM - this.used);
      this.used += piece; amount -= piece;
    }
    if (this.used === QUANTUM) await this.pause();
  }
  async beforeAtomic(amount: number): Promise<void> {
    // Reserve a bounded synchronous scan as one unit; do not yield midway through
    // accounting and then perform the entire scan after that yield.
    if (this.used + amount > QUANTUM) await this.pause();
    this.used += amount;
  }
  async pause(): Promise<void> { this.used = 0; await this.yieldToHost(); }
}
async function numberValue(raw: string, work: Work) {
  if (raw.length <= 65520) {
    await work.beforeAtomic(raw.length);
    return exactScalars.parseSerdeNumber(raw);
  }
  // The shared scalar engine pauses every65,520 digits, leaving room for the four numeric
  // punctuation/sign bytes. Do not scan a huge token synchronously after lexical parsing.
  await work.pause();
  const steps = serdeNumberSteps(raw);
  let scanned = 0;
  let next = steps.next();
  while (!next.done) {
    scanned += 65520;
    await work.pause();
    next = steps.next();
  }
  await work.take(Math.max(0, raw.length - scanned));
  return next.value;
}
class Parser {
  private at = 0;
  private values = 0;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly work: Work,
    private readonly limits?: JsonStructuralLimits,
  ) {}
  private peek(): number { return this.bytes[this.at] ?? -1; }
  private async byte(): Promise<number> {
    if (this.at === this.bytes.length) throw new Malformed();
    await this.work.take(1);
    return this.bytes[this.at++]!;
  }
  private async whitespace(): Promise<void> {
    while ([9, 10, 13, 32].includes(this.peek())) await this.byte();
  }
  async parse(): Promise<JsonValue> {
    await this.whitespace();
    const result = await this.value(0);
    await this.whitespace();
    if (this.at !== this.bytes.length) throw new Malformed();
    return result;
  }
  private async hex4(): Promise<number> {
    let code = 0;
    for (let digit = 0; digit < 4; digit++) {
      const byte = await this.byte();
      const value = byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
      if (value < 0) throw new Malformed();
      code = code * 16 + value;
    }
    return code;
  }
  private async string(): Promise<string> {
    if (await this.byte() !== 34) throw new Malformed();
    let value = '';
    let remaining = this.limits?.maximumStringScalars ?? Infinity;
    while (true) {
      const code = this.peek();
      if (code < 0 || code < 32) throw new Malformed();
      if (code === 34) { await this.byte(); return value; }
      if (remaining-- === 0) throw new Malformed();
      if (code === 92) {
        await this.byte();
        const escape = await this.byte();
        if (escape === 117) {
          let scalar = await this.hex4();
          if (scalar >= 0xd800 && scalar <= 0xdbff) {
            if (await this.byte() !== 92 || await this.byte() !== 117) throw new Malformed();
            const low = await this.hex4();
            if (low < 0xdc00 || low > 0xdfff) throw new Malformed();
            scalar = 0x10000 + (scalar - 0xd800) * 0x400 + low - 0xdc00;
          } else if (scalar >= 0xdc00 && scalar <= 0xdfff) throw new Malformed();
          value += String.fromCodePoint(scalar);
        } else {
          const decoded = PARSED_ESCAPES[escape];
          if (decoded === undefined) throw new Malformed();
          value += decoded;
        }
      } else if (code < 128) value += String.fromCharCode(await this.byte());
      else {
        const count = code < 0xe0 ? 2 : code < 0xf0 ? 3 : 4;
        await this.work.take(count);
        const decoded = utf8Scalar(this.bytes, this.at);
        if (!decoded) throw new Malformed();
        this.at = decoded.next;
        value += String.fromCodePoint(decoded.scalar);
      }
    }
  }
  private async number(): Promise<JsonValue> {
    let lexeme = '';
    const digit = () => this.peek() >= 48 && this.peek() <= 57;
    const append = async () => { lexeme += String.fromCharCode(await this.byte()); };
    if (this.peek() === 45) await append();
    if (!digit()) throw new Malformed();
    if (this.peek() === 48) {
      await append();
      if (digit()) throw new Malformed();
    } else while (digit()) await append();
    if (this.peek() === 46) {
      await append();
      if (!digit()) throw new Malformed();
      while (digit()) await append();
    }
    if (this.peek() === 69 || this.peek() === 101) {
      await append();
      if (this.peek() === 43 || this.peek() === 45) await append();
      if (!digit()) throw new Malformed();
      while (digit()) await append();
    }
    if (await numberValue(lexeme, this.work) === undefined) throw new Malformed();
    return { kind: 'number', lexeme };
  }
  private async value(depth: number): Promise<JsonValue> {
    if (this.limits && (depth > this.limits.maximumDepth || ++this.values > this.limits.maximumValues)) {
      throw new Malformed();
    }
    await this.whitespace();
    const byte = this.peek();
    if (byte === 34) return { kind: 'string', value: await this.string() };
    for (const [text, value] of [['null', { kind: 'null' }], ['true', { kind: 'boolean', value: true }], ['false', { kind: 'boolean', value: false }]] as const) {
      if (byte === text.charCodeAt(0)) {
        for (let index = 0; index < text.length; index++) if (await this.byte() !== text.charCodeAt(index)) throw new Malformed();
        return value;
      }
    }
    if (byte === 45 || byte >= 48 && byte <= 57) return this.number();
    if (byte !== 91 && byte !== 123 || depth >= 127) throw new Malformed();
    await this.byte();
    await this.whitespace();
    const maximumEntries = this.limits?.maximumContainerEntries ?? Infinity;
    if (byte === 91) {
      const items: JsonValue[] = [];
      if (this.peek() === 93) { await this.byte(); return { kind: 'array', items }; }
      while (true) {
        if (items.length >= maximumEntries) throw new Malformed();
        items.push(await this.value(depth + 1));
        await this.whitespace();
        const separator = await this.byte();
        if (separator === 93) return { kind: 'array', items };
        if (separator !== 44) throw new Malformed();
      }
    }
    const entries: { key: string; value: JsonValue }[] = [];
    if (this.peek() === 125) { await this.byte(); return { kind: 'object', entries }; }
    while (true) {
      if (entries.length >= maximumEntries) throw new Malformed();
      await this.whitespace();
      const key = await this.string();
      await this.whitespace();
      if (await this.byte() !== 58) throw new Malformed();
      entries.push({ key, value: await this.value(depth + 1) });
      await this.whitespace();
      const separator = await this.byte();
      if (separator === 125) return { kind: 'object', entries };
      if (separator !== 44) throw new Malformed();
    }
  }
}

class Output {
  private readonly buffer = new Uint8Array(QUANTUM);
  private used = 0;
  constructor(private readonly sink: ByteSink, private readonly work: Work) {}
  async byte(byte: number): Promise<void> {
    await this.work.take(1);
    this.buffer[this.used++] = byte;
    if (this.used === QUANTUM) await this.flush();
  }
  async ascii(text: string): Promise<void> { for (let at = 0; at < text.length; at++) await this.byte(text.charCodeAt(at)); }
  async flush(): Promise<void> {
    if (this.used > 0) {
      const owned = this.buffer.slice(0, this.used);
      this.used = 0;
      await this.sink.write(owned);
    }
  }
}
async function validateScalarString(text: string, work: Work): Promise<void> {
  for (let at = 0; at < text.length;) {
    const next = scalarAt(text, at);
    if (!next) throw Error('invalid_json');
    await work.take(scalarBytes(next.scalar).length);
    at = next.next;
  }
}
async function sortedKeys(keys: string[], work: Work): Promise<string[]> {
  async function compare(left: string, right: string): Promise<number> {
    let a = 0; let b = 0;
    while (a < left.length && b < right.length) {
      const x = scalarAt(left, a)!; const y = scalarAt(right, b)!;
      await work.take(scalarBytes(x.scalar).length + scalarBytes(y.scalar).length);
      if (x.scalar !== y.scalar) return x.scalar < y.scalar ? -1 : 1;
      a = x.next; b = y.next;
    }
    return a === left.length ? b === right.length ? 0 : -1 : 1;
  }
  let source = keys;
  for (let width = 1; width < keys.length; width *= 2) {
    const target = new Array<string>(keys.length);
    for (let start = 0; start < keys.length; start += 2 * width) {
      let left = start; let right = Math.min(start + width, keys.length);
      const middle = right; const end = Math.min(start + 2 * width, keys.length);
      for (let out = start; out < end; out++) {
        await work.take(1);
        target[out] = right >= end || left < middle && await compare(source[left]!, source[right]!) <= 0 ? source[left++]! : source[right++]!;
      }
    }
    source = target;
  }
  return source;
}
async function canonical(value: JsonValue, output: Output, work: Work, active: Set<JsonValue>): Promise<void> {
  await work.take(1);
  if (active.has(value)) throw Error('invalid_json');
  switch (value.kind) {
    case 'null': return output.ascii('null');
    case 'boolean': return output.ascii(value.value ? 'true' : 'false');
    case 'number': {
      const parsed = await numberValue(value.lexeme, work);
      const text = parsed === undefined ? undefined : exactScalars.formatSerdeNumber(parsed);
      if (text === undefined) throw Error('invalid_json');
      return output.ascii(text);
    }
    case 'string': return quoted(value.value, output, work);
    case 'array': {
      active.add(value);
      await output.byte(91);
      for (let at = 0; at < value.items.length; at++) {
        if (at > 0) await output.byte(44);
        await canonical(value.items[at]!, output, work, active);
      }
      await output.byte(93); active.delete(value); return;
    }
    case 'object': {
      active.add(value);
      const last = new Map<string, JsonValue>();
      for (const entry of value.entries) {
        await work.take(1);
        await validateScalarString(entry.key, work);
        last.set(entry.key, entry.value);
      }
      const keys: string[] = [];
      for (const key of last.keys()) { await work.take(1); keys.push(key); }
      const ordered = await sortedKeys(keys, work);
      await output.byte(123);
      for (let index = 0; index < ordered.length; index++) {
        const key = ordered[index]!;
        if (index > 0) await output.byte(44);
        await quoted(key, output, work); await output.byte(58);
        await canonical(last.get(key)!, output, work, active);
      }
      await output.byte(125); active.delete(value); return;
    }
    default: throw Error('invalid_json');
  }
}
async function quoted(text: string, output: Output, work: Work): Promise<void> {
  await output.byte(34);
  for (let at = 0; at < text.length;) {
    const next = scalarAt(text, at);
    if (!next) throw Error('invalid_json');
    await work.take(scalarBytes(next.scalar).length);
    const escape = WRITTEN_ESCAPES[next.scalar];
    if (escape !== undefined) await output.ascii(escape);
    else if (next.scalar < 32) await output.ascii('\\u' + next.scalar.toString(16).padStart(4, '0'));
    else for (const byte of scalarBytes(next.scalar)) await output.byte(byte);
    at = next.next;
  }
  await output.byte(34);
}
export const losslessJson: LosslessJsonCodec = {
  async parse(bytes: Uint8Array, options: JsonParseOptions): Promise<JsonParseResult> {
    if (bytes.length > options.maximumBytes) return { ok: false, reason: 'too_large' };
    try { return { ok: true, value: await new Parser(bytes, new Work(options.yieldToHost), options.limits).parse() }; }
    catch (error) { if (error instanceof Malformed) return { ok: false, reason: 'malformed' }; throw error; }
  },
  async writeCanonical(value, sink, yieldToHost) {
    const work = new Work(yieldToHost); const output = new Output(sink, work);
    await canonical(value, output, work, new Set());
    await output.flush();
  },
};
