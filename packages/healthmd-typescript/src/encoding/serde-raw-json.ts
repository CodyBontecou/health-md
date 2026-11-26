import { losslessJson } from './json.js';
import type { JsonParseOptions } from './types.js';
import { utf8Scalar } from './utf8.js';

const SCAN_BYTES = 65_536;
const STACK_BLOCK = 4096;
const digit = (byte: number) => byte >= 48 && byte <= 57;
const hexDigit = (byte: number) => digit(byte) || byte >= 65 && byte <= 70 || byte >= 97 && byte <= 102;
const whitespace = (byte: number) => byte === 9 || byte === 10 || byte === 13 || byte === 32;

function malformed(): never {
  throw Error('android_raw_snapshot_v1_malformed');
}

/** Find RawValue spans while deferring depth and scalar checks to the surviving payloads. */
export class SerdeRawJson {
  private at = 0;
  private yieldAt = SCAN_BYTES;

  constructor(private readonly bytes: Uint8Array, private readonly options: JsonParseOptions) {}

  async object(): Promise<ReadonlyMap<string, Uint8Array>> {
    const entries = new Map<string, Uint8Array>();
    await this.skipWhitespace();
    this.require(123);
    await this.skipWhitespace();
    if (!this.take(125)) {
      do {
        await this.skipWhitespace();
        const start = this.at;
        await this.string();
        const result = await losslessJson.parse(this.bytes.subarray(start, this.at), this.options);
        if (!result.ok || result.value.kind !== 'string') malformed();
        await this.skipWhitespace();
        this.require(58);
        entries.set(result.value.value, await this.nextValue());
        await this.skipWhitespace();
      } while (this.take(44));
      this.require(125);
    }
    await this.end();
    return entries;
  }

  async array(accept: (item: Uint8Array) => Promise<void>): Promise<void> {
    await this.skipWhitespace();
    this.require(91);
    await this.skipWhitespace();
    if (!this.take(93)) {
      do {
        await accept(await this.nextValue());
        await this.skipWhitespace();
      } while (this.take(44));
      this.require(93);
    }
    await this.end();
  }

  private peek(): number { return this.bytes[this.at] ?? -1; }

  private take(byte: number): boolean {
    if (this.peek() !== byte) return false;
    this.at++;
    return true;
  }

  private require(byte: number): void {
    if (!this.take(byte)) malformed();
  }

  private async pause(): Promise<void> {
    this.yieldAt = this.at + SCAN_BYTES;
    await this.options.yieldToHost();
  }

  private async skipWhitespace(): Promise<void> {
    while (whitespace(this.peek())) {
      this.at++;
      if (this.at >= this.yieldAt) await this.pause();
    }
  }

  private async end(): Promise<void> {
    await this.skipWhitespace();
    if (this.at !== this.bytes.length) malformed();
  }

  private async string(): Promise<void> {
    this.require(34);
    while (!this.take(34)) {
      if (this.at + 6 >= this.yieldAt) await this.pause();
      const byte = this.peek();
      if (byte < 32) malformed();
      if (byte === 92) {
        this.at++;
        if (this.take(117)) {
          for (let i = 0; i < 4; i++, this.at++) if (!hexDigit(this.peek())) malformed();
        } else {
          if (![34, 47, 92, 98, 102, 110, 114, 116].includes(this.peek())) malformed();
          this.at++;
        }
      } else if (byte < 128) {
        this.at++;
      } else {
        const scalar = utf8Scalar(this.bytes, this.at);
        if (!scalar) malformed();
        this.at = scalar.next;
      }
    }
  }

  private async digits(): Promise<void> {
    if (!digit(this.peek())) malformed();
    do {
      this.at++;
      if (this.at >= this.yieldAt) await this.pause();
    } while (digit(this.peek()));
  }

  private async scalar(): Promise<void> {
    const start = this.peek();
    if (start === 34) return this.string();
    const literal = start === 110 ? 'null' : start === 116 ? 'true' : start === 102 ? 'false' : undefined;
    if (literal) {
      for (let i = 0; i < literal.length; i++) this.require(literal.charCodeAt(i));
      return;
    }
    this.take(45);
    if (!this.take(48)) await this.digits();
    if (this.take(46)) await this.digits();
    if (this.take(69) || this.take(101)) {
      if (!this.take(43)) this.take(45);
      await this.digits();
    }
  }

  private async objectKey(): Promise<void> {
    await this.skipWhitespace();
    await this.string();
    await this.skipWhitespace();
    this.require(58);
  }

  private async nextValue(): Promise<Uint8Array> {
    await this.skipWhitespace();
    const start = this.at;
    const ends: Uint8Array[] = [];
    let depth = 0;
    for (;;) {
      if (this.at + 6 >= this.yieldAt) await this.pause();
      await this.skipWhitespace();
      const close = this.take(123) ? 125 : this.take(91) ? 93 : undefined;
      if (close === undefined) {
        await this.scalar();
      } else {
        await this.skipWhitespace();
        if (!this.take(close)) {
          const block = Math.floor(depth / STACK_BLOCK);
          const offset = depth % STACK_BLOCK;
          const stack = ends[block] ?? (ends[block] = new Uint8Array(STACK_BLOCK));
          stack[offset] = close;
          depth++;
          if (close === 125) await this.objectKey();
          continue;
        }
      }
      while (depth > 0) {
        if (this.at >= this.yieldAt) await this.pause();
        await this.skipWhitespace();
        const end = ends[Math.floor((depth - 1) / STACK_BLOCK)]![(depth - 1) % STACK_BLOCK]!;
        if (!this.take(end)) {
          this.require(44);
          if (end === 125) await this.objectKey();
          break;
        }
        depth--;
      }
      if (depth === 0) return this.bytes.subarray(start, this.at);
    }
  }
}
