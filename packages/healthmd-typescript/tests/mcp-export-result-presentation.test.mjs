import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { losslessJson } from '../dist/encoding/json.js';
import { canonical } from '../dist/desktop/internal/native-query.js';
import { presentExportToolResult } from '../dist/desktop/internal/export-tool-result.js';

const bytes = readFileSync(new URL('./fixtures/mcp-export-result-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '389d9a8c917191ce696c8f7c90021608306f707c49fd0995154c7784eb059494');
const { cases } = JSON.parse(bytes);
assert.equal(cases.length, 35);

for (const fixture of cases) {
  test('native MCP export presentation matches ' + fixture.name, async () => {
    const parsed = await losslessJson.parse(Buffer.from(fixture.input_json_utf8), {
      maximumBytes: 4096, yieldToHost: async () => {},
    });
    assert.equal(parsed.ok, true);
    const result = await presentExportToolResult(fixture.operation, parsed.value, {
      isError: fixture.is_error, apps: fixture.apps,
    });
    assert.equal(Buffer.from(await canonical(result)).toString('utf8'), fixture.result_json_utf8);
  });
}
