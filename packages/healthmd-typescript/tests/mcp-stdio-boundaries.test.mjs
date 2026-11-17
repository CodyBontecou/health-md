import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openAgentDataSessionConformance } from '../dist/desktop/agent-data-catalog-conformance.js';
import { pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from '../dist/desktop/internal/mcp-frames.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const root = new URL('../../../', import.meta.url);
const directory = new URL('apps/cli/tests/typescript-host/agent-data/fixtures/', root);

function fixture(name, digest) {
  const bytes = readFileSync(new URL(name, directory));
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes);
}

const wire = fixture('stdio-boundaries-rust-v1.json', 'e8fc6922b18a4f532ab53466d3ceecf51f81eb95b5a483d5a8446b934317017d');
const original = fixture('catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const grant = original.cases.find(entry => entry.case_id === 'full').grant_utf8;
const cargo = readFileSync(new URL('apps/cli/Cargo.toml', root), 'utf8');
const version = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(version);

async function* chunks(bytes, width) {
  for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
}

function frames(entry) {
  const wire = entry.wire_frame;
  const bytes = Buffer.concat([
    Buffer.from(wire.prefix_hex, 'hex'),
    Buffer.alloc(wire.repeat_count, wire.repeat_byte),
    Buffer.from(wire.suffix_hex, 'hex'),
  ]);
  assert.equal(bytes.length, entry.frame_bytes);
  assert.equal(sha(bytes), entry.frame_sha256);
  return bytes;
}

test('incumbent wire framing matches actual Rust at byte, decoding and continuation boundaries', async () => {
  for (const entry of wire.cases) {
    const content = Buffer.concat([
      Buffer.from(wire.prefix_hex, 'hex'),
      frames(entry),
      Buffer.from(entry.recover_after_frame ? wire.continuation_hex : '', 'hex'),
    ]);
    assert.equal(sha(content), entry.stdin_sha256);
    for (const width of content.length > 65536 ? [127, 65521] : [1, 7, 65536]) {
      const calls = { grant: 0, snapshot: 0, key: 0, closed: 0 };
      const source = {
        async loadGrant() {
          calls.grant++;
          return { status: 'success', grantJson: grant };
        },
        async loadSnapshot() {
          calls.snapshot++;
          return {
            status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot',
            schemaVersion: 1, backing: 'database', indexRevision: 'synthetic', records: [],
          };
        },
      };
      const mac = {
        async create() { calls.key++; return {}; },
        async close() { calls.closed++; },
        async sign() { assert.fail('unexpected cursor sign'); },
        async verify() { assert.fail('unexpected cursor verify'); },
      };
      const hashes = { async create() { assert.fail('unexpected canonical hash'); } };
      const session = await openAgentDataSessionConformance(source, hashes, mac, version, 'incumbent');
      const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
      const output = [];
      try {
        await pumpIncumbentAgentDataFrames(chunks(content, width), async frame => {
          const text = trimIncumbentStdioText(decoder.decode(frame));
          if (text.length === 0) return;
          const reply = await session.handle(Buffer.from(text, 'utf8'));
          if (reply !== undefined) output.push(reply, Buffer.from('\n'));
        });
        assert.deepEqual(Buffer.concat(output), Buffer.from(entry.stdout_utf8), entry.id);
      } finally {
        await session.close();
      }
      assert.deepEqual(calls, { grant: 1, snapshot: 1, key: 1, closed: 1 }, entry.id);
    }
  }
});
