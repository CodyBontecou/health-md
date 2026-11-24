import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { losslessJson } from '../dist/encoding/json.js';
import { canonical } from '../dist/desktop/internal/native-query.js';
import { presentQueryToolResult } from '../dist/desktop/internal/query-tool-result.js';

const fixture = readFileSync(new URL('./fixtures/mcp-query-result-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  '36b2a0953d9d0be5743b63f490b3bf772b6f8a1bc05df67071b94ebe6956e692');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 20);

for (const fixture of cases) {
  test('native MCP query presentation matches ' + fixture.name, async () => {
    const parsed = await losslessJson.parse(Buffer.from(fixture.input_json_utf8), {
      maximumBytes: 4096, yieldToHost: async () => {},
    });
    assert.equal(parsed.ok, true);
    const result = await presentQueryToolResult(parsed.value, { isError: fixture.is_error, apps: fixture.apps });
    assert.equal(Buffer.from(await canonical(result)).toString('utf8'), fixture.result_json_utf8);
  });
}
