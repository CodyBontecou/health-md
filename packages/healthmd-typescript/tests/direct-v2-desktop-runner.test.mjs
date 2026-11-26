import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = realpathSync(process.env.HEALTHMD_PROTOCOL_CONFORMANCE_PACKAGE ??
  fileURLToPath(new URL('..', import.meta.url)));
const dist = join(root, 'dist');
const runner = join(dist, 'desktop/internal/private-direct-v2-runner.mjs');
const failure = 'Private Direct v2 desktop runner unavailable.\n';
const id = '11111111-2222-4333-8444-555555555555';
const request = {
  created_at: '2026-07-24T10:11:12Z',
  date_selection: { type: 'all_available' },
  expires_at: '2026-07-31T10:11:12Z',
  job_id: id,
  product: { product_id: 'generated_files_v1', settings_policy: 'saved_device_settings' },
  source_installation_id: id,
};
const probe = { probe: 1 };
const initial = { version: 1, request: Buffer.from(JSON.stringify(request)).toString('base64') };
const line = frame => JSON.stringify(frame) + '\n';

function run(input, { permission = true, args = [] } = {}) {
  const permissions = permission ? ['--permission', `--allow-fs-read=${dist}/*`] : [];
  const result = spawnSync(process.execPath, [...permissions, runner, ...args], {
    cwd: root, env: {}, input, encoding: 'utf8', timeout: 6000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test('private desktop runner sends the exact request and handles native EOF', () => {
  const result = run([
    probe, initial, { ok: true }, { ok: true, requested: false }, { ok: true, eof: true },
  ].map(line).join(''));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const expected = { payload: request, protocol_version: 2, type: 'export_request' };
  const calls = result.stdout.trimEnd().split('\n').map(frame => JSON.parse(frame));
  const startup = calls.shift();
  assert.equal(startup.version, 1);
  assert.ok(startup.loadedLibraries.length > 0);
  assert.ok(startup.loadedLibraries.every(path => typeof path === 'string'));
  assert.deepEqual(calls, [
    { method: 'send', bytes: Buffer.from(JSON.stringify(expected)).toString('base64') },
    { method: 'cancellationRequested', bytes: '' },
    { method: 'receive', bytes: '' },
    { outcome: 'disconnected' },
  ]);
});

test('private desktop runner refuses invalid startup framing without opening a native port', () => {
  for (const [input, options] of [
    [line(initial), { permission: false }],
    [line(initial), { args: ['unexpected'] }],
    [line({ ...initial, version: 2 })],
    [line({ ...initial, request: initial.request + ' ' })],
    [JSON.stringify(initial)],
    [Buffer.from([255, 10])],
    ['x'.repeat(4 * Math.ceil((2 * 1024 * 1024) / 3) + 257)],
  ]) {
    const result = run(input, options);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, failure);
  }
});

test('private desktop runner fails closed on a malformed cancellation reply', () => {
  const result = run([probe, initial, { ok: true }, { ok: true, requested: 'internal details' }].map(line).join(''));
  assert.equal(result.status, 2);
  assert.equal(result.stderr, failure);
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(1).map(frame => JSON.parse(frame).method),
    ['send', 'cancellationRequested']);
});

test('private scoped frontmatter accepts only the native output shape and emits a digest', () => {
  const invalid = [
    null,
    { kind: 'plain', existing: '\ud800', generated: '---\n---\n' },
    { kind: 'plain', existing: '', generated: '---\n---\n', injectSections: true },
    {
      kind: 'splice', opening: '---\n', closing: '---\n', suffix: '',
      lineEnding: '\n', existing: [], incoming: [{ key: 1, lines: ['crossed\nline'] }],
    },
  ];
  for (const generatedScopedFrontmatter of invalid) {
    const result = run([probe, { version: 1, generatedScopedFrontmatter }].map(line).join(''));
    assert.equal(result.status, 2);
    assert.equal(result.stderr, failure);
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  }
  const generatedScopedFrontmatter = { kind: 'plain', existing: 'Keep.', generated: '---\nsteps: 42\n---\n' };
  const expected = '---\nsteps: 42\n---\n\nKeep.';
  const result = run([probe, { version: 1, generatedScopedFrontmatter }].map(line).join(''));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(1).map(JSON.parse), [
    { stageBytes: Buffer.byteLength(expected), stageSha256: createHash('sha256').update(expected).digest('hex') },
  ]);
});

test('private section renderer rejects an embedded frontmatter suffix or invalid section boundaries', () => {
  const input = {
    frontmatter: { kind: 'plain', existing: '', generated: '---\n---\n' },
    preamble: 'Personal note', boundaryLineEnding: '\r\n',
    existing: [], incoming: [{ key: 0, heading: '## Activity', body: 'New section' }],
  };
  for (const generatedScopedSections of [
    { ...input, frontmatter: { ...input.frontmatter, existing: 'wrong suffix' } },
    { ...input, boundaryLineEnding: '' },
    { ...input, incoming: [{ key: -1, heading: '## Activity', body: '' }] },
  ]) {
    const result = run([probe, { version: 1, generatedScopedSections }].map(line).join(''));
    assert.equal(result.status, 2);
    assert.equal(result.stderr, failure);
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  }
});

function scopedNoteStream(kind, bytes) {
  const header = { kind, byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const frames = [{ version: 1, generatedScopedNoteStream: header }];
  for (let offset = 0; offset < bytes.length; offset += 65_536) {
    frames.push({ chunk: bytes.subarray(offset, offset + 65_536).toString('base64') });
  }
  return { header, frames, end: { end: true } };
}

test('scoped note streaming retains UTF-8 across the 64 KiB chunk boundary', () => {
  const request = { kind: 'plain', existing: '', generated: '---\n---\n' };
  const offset = JSON.stringify(request).indexOf('"existing":"') + '"existing":"'.length;
  request.existing = 'x'.repeat(65_535 - offset) + '🌊';
  const bytes = Buffer.from(JSON.stringify(request));
  assert.equal(bytes.indexOf(Buffer.from('🌊')), 65_535);
  const { frames, end } = scopedNoteStream('frontmatter', bytes);
  const result = run([probe, ...frames, end].map(line).join(''));
  const expected = request.generated + '\n' + request.existing;
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(1).map(JSON.parse), [
    { stageBytes: Buffer.byteLength(expected), stageSha256: createHash('sha256').update(expected).digest('hex') },
  ]);
});

test('scoped note streaming refuses incomplete, crossed and extra frames before yielding a digest', () => {
  const bytes = Buffer.from('{"kind":"plain","existing":"","generated":"synthetic"}');
  const { header, frames: [start, chunk], end } = scopedNoteStream('frontmatter', bytes);
  const unreadable = scopedNoteStream('frontmatter', Buffer.from([0xff])).frames;
  const replacement = fields => ({ ...start, generatedScopedNoteStream: { ...header, ...fields } });
  for (const messages of [
    [replacement({ kind: 'unknown' }), chunk, end],
    [replacement({ byteCount: 256 * 1024 ** 2 + 1 })],
    [replacement({ sha256: '0'.repeat(64) }), chunk, end],
    [start, { chunk: Buffer.alloc(65_537).toString('base64') }, end],
    [start, { chunk: bytes.subarray(0, -1).toString('base64') }, end],
    [start, chunk],
    [start, end],
    [start, chunk, end, { chunk: '' }],
    [...unreadable, end],
  ]) {
    const result = run([probe, ...messages].map(line).join(''));
    assert.equal(result.status, 2);
    assert.equal(result.stderr, failure);
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  }
});

test('scoped note streamed rendering rejects output one byte over the native limit', () => {
  const generated = '---\n---\n';
  const request = { kind: 'plain', existing: 'x'.repeat(8 * 1024 ** 2 - generated.length), generated };
  const { frames, end } = scopedNoteStream('frontmatter', Buffer.from(JSON.stringify(request)));
  const result = run([probe, ...frames, end].map(line).join(''));
  assert.equal(result.status, 2);
  assert.equal(result.stderr, failure);
  assert.equal(result.stdout.trimEnd().split('\n').length, 1);
});

for (const [role, oracle, count] of [
  ['generatedScopedFrontmatter', process.env.HEALTHMD_SCOPED_FRONTMATTER_ORACLE, 35],
  ['generatedScopedSections', process.env.HEALTHMD_SCOPED_SECTIONS_ORACLE, 30],
]) {
  test('packed runner matches native scoped note oracle for ' + role, { skip: !oracle }, () => {
    const cases = JSON.parse(readFileSync(oracle, 'utf8'));
    assert.equal(cases.length, count);
    assert.equal(new Set(cases.map(entry => entry.id)).size, cases.length);
    for (const { id, request, expected } of cases) {
      const reply = [
        { stageBytes: Buffer.byteLength(expected), stageSha256: createHash('sha256').update(expected).digest('hex') },
      ];
      const kind = role === 'generatedScopedSections' ? 'sections' : 'frontmatter';
      const { frames, end } = scopedNoteStream(kind, Buffer.from(JSON.stringify(request)));
      for (const messages of [[{ version: 1, [role]: request }], [...frames, end]]) {
        const result = run([probe, ...messages].map(line).join(''));
        assert.equal(result.status, 0, id);
        assert.equal(result.stderr, '', id);
        assert.deepEqual(result.stdout.trimEnd().split('\n').slice(1).map(JSON.parse), reply, id);
      }
    }
  });
}

test('private desktop runner verifies exact native files through bounded stdin only', () => {
  for (const format of ['JSON', 'NDJSON']) {
    const fixture = readFileSync(new URL(`./fixtures/android-raw-snapshot-v1-integrity/populated.${format.toLowerCase()}`,
      import.meta.url));
    const text = fixture.toString('utf8');
    const manifest = format === 'JSON' ? JSON.parse(text).manifest : JSON.parse(text.trimEnd().split('\n').at(-1)).manifest;
    const sha256 = createHash('sha256').update(fixture).digest('hex');
    const rawSnapshot = { format, sha256, byteCount: fixture.length };
    const request = { version: 1, rawSnapshot };
    const boundary = fixture.indexOf(Buffer.from('𐀀')) + 1;
    assert.ok(boundary > 1);
    const chunks = [fixture.subarray(0, boundary), fixture.subarray(boundary, boundary + 2), fixture.subarray(boundary + 2)];
    const input = chunks.map(chunk => ({ chunk: chunk.toString('base64') }));
    const result = run([probe, request, ...input, { end: true }].map(line).join(''));
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout.trimEnd().split('\n')[1]), {
      rawSnapshot: { artifactSha256: sha256, logicalSha256: manifest.logicalChecksumSha256 },
    });
    for (const bad of [
      [request, ...input.slice(0, 2), { end: true }],
      [request, ...input, { end: true, extra: true }],
      [{ version: 1, rawSnapshot: { ...rawSnapshot, sha256: '0'.repeat(64) } }, ...input, { end: true }],
      [{ version: 1, rawSnapshot: { ...rawSnapshot, byteCount: 65_537 } }, { chunk: Buffer.alloc(65_537).toString('base64') }],
    ]) {
      const refused = run([probe, ...bad].map(line).join(''));
      assert.equal(refused.status, 2);
      assert.equal(refused.stderr, failure);
      assert.equal(refused.stdout.trimEnd().split('\n').length, 1);
    }
  }
});
