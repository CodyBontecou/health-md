import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createAndroidRawIntegrityControl } from '../dist/operations/internal/android-raw-integrity-control.js';

const request = '["android-raw-integrity-v1"]';
const frame = value => Buffer.from(JSON.stringify(value)).toString('base64');
const capture = readFileSync(new URL('./fixtures/android-raw-snapshot-v1-integrity/populated.json', import.meta.url), 'utf8');
const [, header, recordBody, issueBody, manifest] =
  /^\{"header":(.*?),"records":\[(.*?)\],"issues":\[(.*?)\],"manifest":(.*)\}$/.exec(capture);
const records = recordBody.split(/(?<=\}),(?=\{"endTime")/u);
const issues = issueBody.split(/(?<=\}),(?=\{"code")/u);
const declared = JSON.parse(manifest);

function hasher(onUpdate = () => {}) {
  const active = new Map();
  let created = 0;
  return {
    async yieldToHost() {},
    sha256: {
      async create() { const id = String(++created); active.set(id, createHash('sha256')); return id; },
      async update(id, bytes) { active.get(id).update(bytes); onUpdate(); },
      async finish(id) { const digest = active.get(id).digest('hex'); active.delete(id); return digest; },
      async discard(id) { assert.equal(active.delete(id), true); },
    },
    get open() { return active.size; },
    get created() { return created; },
  };
}

test('the Android control sends four checksum preimages only to its native hash port', async () => {
  assert.equal(records.length, 2);
  assert.equal(issues.length, 2);
  const ports = hasher();
  const control = createAndroidRawIntegrityControl(ports);
  assert.deepEqual(JSON.parse(await control.execute(request, frame([header, records, issues, manifest]))),
    { ok: true, result: [declared.logicalChecksumSha256, declared.manifestChecksumSha256,
      records.map(record => JSON.parse(record).hash)] });
  assert.equal(ports.open, 0);
  assert.equal(ports.created, 4);
});

test('the packaged composer host uses one control for range admission, integrity, and exact document assembly', async () => {
  const runtime = createContext();
  for (const path of [
    '../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js',
    '../build/android-raw-integrity-host-conformance/android-raw-integrity-embedded.js',
    '../../../apps/android/typescript-host/src/main/js/automation-composer-draft-entry.js',
  ]) runInContext(readFileSync(new URL(path, import.meta.url), 'utf8'), runtime);
  const ports = hasher();
  const control = runtime.HealthMdDailyShadowHost.createControl(ports);
  const select = await control.execute('["android-raw-range-admission","INSTANT",["0",0],["1",0],["0",0],null]', '');
  assert.deepEqual(JSON.parse(select), { ok: true, result: [true] });
  assert.deepEqual(JSON.parse(await control.execute(request, frame([header, records, issues, manifest]))),
    { ok: true, result: [declared.logicalChecksumSha256, declared.manifestChecksumSha256,
      records.map(record => JSON.parse(record).hash)] });
  assert.equal(ports.created, 4);
  assert.equal(ports.open, 0);
  assert.deepEqual(JSON.parse(await control.execute('["android-raw-document-v1","json"]', frame([header, records, issues, manifest]))),
    { ok: true, result: [capture] });
  const ndjson = readFileSync(new URL('./fixtures/android-raw-snapshot-v1-integrity/populated.ndjson', import.meta.url), 'utf8');
  const wrapped = ndjson.trimEnd().split('\n');
  const ndHeader = wrapped[0].slice('{"header":'.length, -',"kind":"header"}'.length);
  const ndManifest = wrapped.at(-1).slice('{"kind":"manifest","manifest":'.length, -1);
  assert.deepEqual(JSON.parse(await control.execute('["android-raw-document-v1","ndjson"]', frame([ndHeader, records, issues, ndManifest]))),
    { ok: true, result: [ndjson] });
  assert.equal(ports.created, 4);
  assert.deepEqual(JSON.parse(await control.execute('["android-raw-preview-request",0,0,false]', '')),
    { ok: true, result: ['ready', 1, [0, 1]] });
});

test('the control refuses crossed commands, oversized inventories and noncanonical transport', async () => {
  const ports = hasher();
  const control = createAndroidRawIntegrityControl(ports);
  for (const [operation, payload] of [
    ['[]', frame([header, records, issues, manifest])],
    [request, frame([header, Array(33).fill(records[0]), issues, manifest])],
    [request, 'e31='],
    ['["android-raw-document-v1","json"]', frame([header, Array(33).fill('{}'), issues, manifest])],
    ['["android-raw-document-v1","ndjson"]', frame(['{}\n{}', records, issues, manifest])],
    ['["android-raw-document-v1","json"]', frame([header, [`{"long":"${'é'.repeat(20_000)}"}`], issues, manifest])],
  ]) {
    assert.equal(JSON.parse(await control.execute(operation, payload)).ok, false);
  }
  assert.equal(ports.created, 0);
});

test('cancellation discards the in-progress native hash and allows a fresh exchange', async () => {
  let interrupt = true;
  const ports = hasher(() => { if (interrupt) control.cancel(); });
  const control = createAndroidRawIntegrityControl(ports);
  const payload = frame([header, records, issues, manifest]);
  assert.equal(JSON.parse(await control.execute(request, payload)).ok, false);
  assert.equal(ports.open, 0);
  assert.equal(ports.created, 1);
  interrupt = false;
  assert.equal(JSON.parse(await control.execute(request, payload)).ok, true);
  assert.equal(ports.open, 0);
});
