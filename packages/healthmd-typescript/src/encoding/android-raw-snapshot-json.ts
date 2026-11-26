import type { ByteSink, JsonValue } from './types.js';
import { compareStrings, encodeUtf8 } from './utf8.js';

const chunkSize = 65_536;

function* scalarChunks(text: string): Generator<string> {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 8192, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    yield text.slice(start, end);
    start = end;
  }
}

class RawSnapshotJsonWriter {
  private readonly buffer = new Uint8Array(chunkSize);
  private used = 0;

  constructor(private readonly sink: ByteSink, private readonly yieldToHost: () => Promise<void>) {}

  private async append(text: string): Promise<void> {
    const bytes = encodeUtf8(text);
    if (!bytes) throw Error('invalid_json');
    if (this.used + bytes.length > this.buffer.length) await this.flush();
    this.buffer.set(bytes, this.used);
    this.used += bytes.length;
  }

  async flush(): Promise<void> {
    if (this.used === 0) return;
    await this.yieldToHost();
    await this.sink.write(this.buffer.slice(0, this.used));
    this.used = 0;
  }

  private async quoted(text: string): Promise<void> {
    await this.append('"');
    for (const chunk of scalarChunks(text)) {
      await this.append(JSON.stringify(chunk).slice(1, -1));
    }
    await this.append('"');
  }

  async value(value: JsonValue): Promise<void> {
    switch (value.kind) {
      case 'null': return this.append('null');
      case 'boolean': return this.append(value.value ? 'true' : 'false');
      case 'number':
        for (const chunk of scalarChunks(value.lexeme)) await this.append(chunk);
        return;
      case 'string': return this.quoted(value.value);
      case 'array':
        await this.append('[');
        for (let index = 0; index < value.items.length; index++) {
          if (index > 0) await this.append(',');
          await this.value(value.items[index]!);
        }
        return this.append(']');
      case 'object': {
        const fields = new Map<string, JsonValue>();
        for (const { key, value: child } of value.entries) fields.set(key, child);
        const keys = [...fields.keys()].sort(compareStrings);
        await this.append('{');
        for (let index = 0; index < keys.length; index++) {
          if (index > 0) await this.append(',');
          const key = keys[index]!;
          await this.quoted(key);
          await this.append(':');
          await this.value(fields.get(key)!);
        }
        return this.append('}');
      }
    }
  }
}

/** Emit canonical Android raw v1 JSON from the validated lossless parser tree. */
export async function writeAndroidRawSnapshotV1Json(value: JsonValue, sink: ByteSink,
  yieldToHost: () => Promise<void>): Promise<void> {
  const writer = new RawSnapshotJsonWriter(sink, yieldToHost);
  await writer.value(value);
  await writer.flush();
}
