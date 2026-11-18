import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const dist = process.env.HEALTHMD_FAILED_STATUS_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const module = await import(pathToFileURL(resolve(dist, 'desktop/legacy-failed-job-status.js')));
const { losslessJson } = await import(pathToFileURL(resolve(dist, 'encoding/json.js')));
const expectedRaw = await readFile(new URL('./fixtures/legacy-v1-failed-status-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(expectedRaw).digest('hex'), 'f6c8b01b590b7d9d613ad4a4437bdfbc8c2f05262800d28ad7a079b00cc4801d');
const expected = JSON.parse(expectedRaw).case;
const recordRaw = await readFile(new URL('./fixtures/legacy-v1-failed-job-record-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(recordRaw).digest('hex'), 'd1349b64fe504cd00b0cc9385a5411f11c31f42f4786fc275532462290e9b8a8');
const parsed = await losslessJson.parse(recordRaw, { maximumBytes: recordRaw.length, yieldToHost: async () => {} });
assert.equal(parsed.ok, true);
function field(object, key) {
  assert.equal(object.kind, 'object');
  const found = object.entries.filter(entry => entry.key === key);
  assert.equal(found.length, 1); return found[0].value;
}
function scalar(object, key) { const value = field(object, key); assert.equal(value.kind, 'string'); return value.value; }
function integer(object, key) { const value = field(object, key); assert.equal(value.kind, 'number'); return value.lexeme; }
// Unit INPUTS come from original raw record, never the expected public projection.
// This port is synthetic; only later installed proof may claim actual native reads.
function input() {
  const record = parsed.value, request = field(record, 'request');
  return { version: 1, state: scalar(record, 'state'), jobId: scalar(request, 'jobID').toLowerCase(),
    sessionId: scalar(record, 'sessionID').toLowerCase(), createdAt: scalar(record, 'createdAt'),
    updatedAt: scalar(record, 'updatedAt'), expiresAt: scalar(record, 'expiresAt'),
    committedBytes: integer(record, 'committedBytes'), committedPartitions: integer(record, 'committedPartitions'),
    processedDays: integer(record, 'processedDays'), totalDays: null };
}
const scope = error => error instanceof module.PrivateFailedV1JobStatusScope &&
  error.message === 'Private failed job status unavailable.';
test('exact public Rust live-status stdout with one private native dispatch', async () => {
  let calls = 0; const value = input(), before = structuredClone(value);
  const actual = await module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { calls++; return value; } });
  assert.equal(actual.stdout, expected.stdout_utf8); assert.equal(actual.stderr, expected.stderr_utf8);
  assert.equal(actual.exitCode, expected.exit); assert.equal(calls, 1); assert.deepEqual(value, before);
});
test('exact source quota boundary strings stay integer tokens; invalid i64 domains fail closed', async () => {
  const value = { ...input(), committedBytes: '68719476736', committedPartitions: '16384',
    processedDays: '36600', totalDays: '36600' };
  const actual = await module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { return value; } });
  assert.match(actual.stdout, /"committed_bytes": 68719476736/u);
  assert.match(actual.stdout, /"committed_partitions": 16384/u);
  assert.match(actual.stdout, /"processed_days": 36600/u);
  assert.match(actual.stdout, /"total_days": 36600/u);
  for (const patch of [{committedBytes:'68719476737'}, {committedPartitions:'16385'},
      {processedDays:'36601'}, {totalDays:'36601'}, {committedBytes:'9007199254740993'},
      {committedBytes:'9223372036854775807'}]) {
    await assert.rejects(module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { return {...input(),...patch}; } }), scope);
  }
  // These are synthetic boundary controls, not new actual Rust corpus cases.
});
test('validated canonical UTC fractions truncate to exact public milliseconds', async () => {
  const value = { ...input(), createdAt: '2026-11-18T01:17:32.123456789Z',
    updatedAt: '2026-11-18T01:17:32.999999999Z', expiresAt: '2026-11-25T01:17:32.123456789Z' };
  const actual = await module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { return value; } });
  assert.match(actual.stdout, /"created_at": "2026-11-18T01:17:32.123Z"/u);
  assert.match(actual.stdout, /"updated_at": "2026-11-18T01:17:32.999Z"/u);
});
test('closed fields, accessors, native failures and invalid scalar domains fail health-free', async () => {
  let getters = 0;
  const accessor = input(); Object.defineProperty(accessor, 'jobId', { get() { getters++; throw Error('private'); } });
  const variants = [accessor, { ...input(), rawRecord: recordRaw }, { ...input(), version: 2 },
    { ...input(), state: 'paused' }, { ...input(), sessionId: null }, { ...input(), jobId: input().sessionId },
    ...['-1', '-0', '01', '1e0', '9223372036854775808', 0].map(committedBytes => ({ ...input(), committedBytes })),
    { ...input(), createdAt: '2026-11-18T01:17:32+00:00' }, { ...input(), totalDays: '-1' },
    { ...input(), expiresAt: '2026-11-25T01:17:33Z' }];
  for (const value of variants) {
    let calls = 0;
    await assert.rejects(module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { calls++; return value; } }), scope);
    assert.equal(calls, 1);
  }
  assert.equal(getters, 0);
  await assert.rejects(module.readFailedV1JobStatus({ async loadFailedV1JobStatus() { throw Error('private root'); } }), scope);
  const port = {}; Object.defineProperty(port, 'loadFailedV1JobStatus', { get() { getters++; throw Error('private'); } });
  await assert.rejects(module.readFailedV1JobStatus(port), scope); assert.equal(getters, 0);
});
