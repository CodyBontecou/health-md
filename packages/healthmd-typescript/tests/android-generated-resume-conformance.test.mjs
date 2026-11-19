import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  PrivateAndroidGeneratedResumeScope,
  resumeFixedAwaitingGeneratedJob,
  resumeFixedAwaitingGeneratedMergeMarkdownJob,
  resumeFixedAwaitingGeneratedOverwriteJob,
} from '../dist/desktop/android-generated-resume-conformance.js';

// Exact native frames from atomic-native-stage/run-reviewed/{1,2}-resume.
// They carry metadata only; actual native receipt/destination bytes remain native.
const capturedFrames = [
  {
    "source_case": "1-resume",
    "frame_bytes": 515,
    "frame_sha256": "da011b02e2a7533ad307d1ef51ca6d242dff7102c4b3d846a4007cc103e4ee1b",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"5\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"475\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"ee64c43ad6d44e963e2e53a01e22c92117a1f8ac0ed1955278f7534755d59750\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"append\"}\n"
  },
  {
    "source_case": "2-resume",
    "frame_bytes": 515,
    "frame_sha256": "25578f1e328ebf07d10a846cb1bdbff8e65a674836aeb038bd402a20653f15b5",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"5\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"475\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"db5b2096c148bc24dc1bd5178e5374c9f5ac726cf26eac543c78451749197b60\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"append\"}\n"
  }
];
const completion = Object.freeze({ version: 1, outcome: 'completed' });
function freezeFrontier(value) {
  return Object.freeze({ ...value, receipt: Object.freeze({ ...value.receipt }) });
}
const nativeFrontiers = capturedFrames.map(capture => freezeFrontier(JSON.parse(capture.utf8)));
function unavailable(error) {
  assert.ok(error instanceof PrivateAndroidGeneratedResumeScope);
  assert.equal(error.name, 'PrivateAndroidGeneratedResumeScope');
  assert.equal(error.message, 'Private Android generated resume unavailable.');
  assert.equal(Object.hasOwn(error, 'cause'), false);
  return true;
}
function portFor(frontier, finish = () => completion) {
  const calls = { read: 0, resume: 0 };
  const port = Object.freeze({
    readFixedAwaitingGeneratedJob(...args) {
      calls.read += 1;
      assert.equal(this, port);
      assert.deepEqual(args, []);
      return frontier;
    },
    resumeFixedAwaitingGeneratedJob(...args) {
      calls.resume += 1;
      assert.equal(this, port);
      assert.deepEqual(args, []);
      assert.equal(calls.read, 1);
      return finish();
    },
  });
  return { port, calls };
}

test('pins both actual native frames and admits their distinct receipt metadata once', () => {
  assert.notEqual(nativeFrontiers[0].receipt.sha256, nativeFrontiers[1].receipt.sha256);
  for (const [index, capture] of capturedFrames.entries()) {
    assert.equal(Buffer.byteLength(capture.utf8), capture.frame_bytes);
    assert.ok(capture.frame_bytes <= 1024);
    assert.equal(createHash('sha256').update(capture.utf8).digest('hex'), capture.frame_sha256);
    const { port, calls } = portFor(nativeFrontiers[index]);
    const result = resumeFixedAwaitingGeneratedJob(port);
    assert.deepEqual(calls, { read: 1, resume: 1 });
    assert.deepEqual(result, completion);
    assert.notEqual(result, completion);
    assert.deepEqual(Reflect.ownKeys(result), ['version', 'outcome']);
    assert.ok(Object.isFrozen(result));
    assert.equal(Object.hasOwn(result, 'receipt'), false);
  }
});

test('accepts frozen null-prototype native port, frontier, receipt and completion', () => {
  const frontier = Object.freeze(Object.assign(Object.create(null), nativeFrontiers[0], {
    receipt: Object.freeze(Object.assign(Object.create(null), nativeFrontiers[0].receipt)),
  }));
  let reads = 0;
  let resumes = 0;
  const nativeResult = Object.freeze(Object.assign(Object.create(null), completion));
  const port = Object.freeze(Object.assign(Object.create(null), {
    readFixedAwaitingGeneratedJob(...args) { reads += 1; assert.equal(this, port); assert.deepEqual(args, []); return frontier; },
    resumeFixedAwaitingGeneratedJob(...args) { resumes += 1; assert.equal(this, port); assert.deepEqual(args, []); return nativeResult; },
  }));
  assert.deepEqual(resumeFixedAwaitingGeneratedJob(port), completion);
  assert.equal(reads, 1);
  assert.equal(resumes, 1);
});

test('rejects another job, product, state, mode, version or precise frontier before resume', () => {
  const mutations = [
    { version: 2 }, { version: '1' }, { jobRecordVersion: 1 }, { jobRecordVersion: '2' },
    { jobId: '01234567-89ab-4cde-8012-3456789abcdf' },
    { jobId: '01234567-89AB-4CDE-8012-3456789AC202' },
    { stage: 'paused' }, { stage: 'completed' }, { stage: 'awaiting_peer_acknowledgement\n' },
    { productId: 'android_provider_native_snapshot_v1' },
    { settingsPolicy: 'profile' }, { writeMode: 'overwrite' }, { writeMode: 'merge_markdown' },
    { committedPartitions: 0 }, { committedPartitions: 2 }, { committedPartitions: '1' },
    { committedPartitions: 1n }, { committedPartitions: NaN },
    { committedBytes: 5 }, { committedBytes: 5n }, { committedBytes: '05' },
    { committedBytes: '+5' }, { committedBytes: '5\n' }, { committedBytes: '5\0' },
    { committedBytes: '621' }, { committedBytes: '9007199254740993' },
    { artifactSchema: 'healthmd.raw-snapshot' }, { artifactSchemaMajor: 2 },
  ];
  for (const change of mutations) {
    const { port, calls } = portFor(Object.freeze({ ...nativeFrontiers[0], ...change }));
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 0 });
  }
});

test('validates bounded canonical receipt count and lower hexadecimal metadata without numeric parsing', () => {
  for (const byteCount of ['1', '475', '65535', '65536']) {
    const frontier = freezeFrontier({ ...nativeFrontiers[0], receipt: { ...nativeFrontiers[0].receipt, byteCount } });
    const { port, calls } = portFor(frontier);
    assert.deepEqual(resumeFixedAwaitingGeneratedJob(port), completion);
    assert.deepEqual(calls, { read: 1, resume: 1 });
  }
  const badCounts = [undefined, null, 475, 475n, '', '0', '00', '0475', '+475', '-1',
    '475 ', ' 475', '475\n', '475\0', '4.75', '4e2', '６', '\ud800',
    '65537', '99999', '100000', '9007199254740993', '18446744073709551615'];
  const badDigests = [undefined, null, 1, '', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64),
    'g'.repeat(64), 'a'.repeat(64) + '\n', 'a'.repeat(63) + '\n', 'a'.repeat(63) + '\0', '\ud800'.repeat(64)];
  for (const change of [
    ...badCounts.map(byteCount => ({ byteCount })),
    ...badDigests.map(sha256 => ({ sha256 })),
    { schema: 'healthmd.raw-snapshot' }, { version: 2 }, { version: '1' }, { status: 'partial_success' },
  ]) {
    const frontier = freezeFrontier({ ...nativeFrontiers[0], receipt: { ...nativeFrontiers[0].receipt, ...change } });
    const { port, calls } = portFor(frontier);
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 0 });
  }
});

test('refuses extra or absent top-level and nested fields including native authority values', () => {
  for (const key of ['version', 'stage', 'jobRecordVersion', 'jobId', 'productId', 'settingsPolicy',
    'writeMode', 'committedPartitions', 'committedBytes', 'artifactSchema', 'artifactSchemaMajor', 'receipt']) {
    const changed = { ...nativeFrontiers[0] };
    delete changed[key];
    const { port, calls } = portFor(Object.freeze(changed));
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.equal(calls.resume, 0);
  }
  for (const key of ['schema', 'version', 'status', 'byteCount', 'sha256']) {
    const receipt = { ...nativeFrontiers[0].receipt };
    delete receipt[key];
    const { port, calls } = portFor(freezeFrontier({ ...nativeFrontiers[0], receipt }));
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.equal(calls.resume, 0);
  }
  for (const key of ['path', 'body', 'credential', 'root', 'destination', 'handle',
    'constructor', 'toString', '__proto__', Symbol('extra')]) {
    for (const value of [
      Object.freeze({ ...nativeFrontiers[0], [key]: 'synthetic private value' }),
      freezeFrontier({ ...nativeFrontiers[0], receipt: { ...nativeFrontiers[0].receipt, [key]: 'synthetic private value' } }),
    ]) {
      const { port, calls } = portFor(value);
      assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
      assert.equal(calls.resume, 0);
    }
  }
});

test('rejects mutable, inherited, accessor and hidden-field DTOs without evaluating getters', () => {
  let getters = 0;
  const topGetter = Object.freeze(Object.defineProperty({ ...nativeFrontiers[0] }, 'stage', {
    get() { getters += 1; return 'awaiting_peer_acknowledgement'; },
  }));
  const nestedGetter = Object.freeze({ ...nativeFrontiers[0], receipt: Object.freeze(
    Object.defineProperty({ ...nativeFrontiers[0].receipt }, 'sha256', {
      get() { getters += 1; return nativeFrontiers[0].receipt.sha256; },
    }),
  ) });
  const variants = [undefined, null, [], 'awaiting', { ...nativeFrontiers[0] },
    Object.freeze({ ...nativeFrontiers[0], receipt: { ...nativeFrontiers[0].receipt } }),
    Object.freeze(Object.create(nativeFrontiers[0])),
    Object.freeze(Object.assign(Object.create({ inherited: true }), nativeFrontiers[0])),
    Object.freeze({ ...nativeFrontiers[0], receipt: Object.freeze(Object.create(nativeFrontiers[0].receipt)) }),
    Object.freeze(Object.defineProperty({ ...nativeFrontiers[0] }, 'hidden', { value: true })),
    Object.freeze({ ...nativeFrontiers[0], receipt: Object.freeze(Object.defineProperty({ ...nativeFrontiers[0].receipt }, 'hidden', { value: true })) }),
    topGetter, nestedGetter, Promise.resolve(nativeFrontiers[0]),
  ];
  for (const frontier of variants) {
    const { port, calls } = portFor(frontier);
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 0 });
  }
  assert.equal(getters, 0);
});

test('requires exactly two frozen own capabilities before any native dispatch', () => {
  let reads = 0;
  let resumes = 0;
  let getters = 0;
  const methods = {
    readFixedAwaitingGeneratedJob() { reads += 1; return nativeFrontiers[0]; },
    resumeFixedAwaitingGeneratedJob() { resumes += 1; return completion; },
  };
  const variants = [undefined, null, [], methods,
    Object.freeze({ readFixedAwaitingGeneratedJob: methods.readFixedAwaitingGeneratedJob }),
    Object.freeze({ ...methods, resumeFixedAwaitingGeneratedJob: true }),
    Object.freeze({ ...methods, readArtifact: methods.readFixedAwaitingGeneratedJob }),
    Object.freeze({ ...methods, [Symbol('extra')]: true }),
    Object.freeze(Object.create(methods)),
    Object.freeze(Object.assign(Object.create({ outside: true }), methods)),
    Object.freeze(Object.defineProperty({ ...methods }, 'hidden', { value: true })),
    Object.freeze(Object.defineProperty({ ...methods }, 'readFixedAwaitingGeneratedJob', {
      get() { getters += 1; return methods.readFixedAwaitingGeneratedJob; },
    })),
    Object.freeze(Object.defineProperty({ ...methods }, 'resumeFixedAwaitingGeneratedJob', {
      get() { getters += 1; return methods.resumeFixedAwaitingGeneratedJob; },
    })),
    Object.freeze({ readFixedInterruptedAndroidRawJob: methods.readFixedAwaitingGeneratedJob,
      resumeFixedInterruptedAndroidRawJob: methods.resumeFixedAwaitingGeneratedJob }),
    Object.freeze({ resumeFixedAndroidRawJob: methods.resumeFixedAwaitingGeneratedJob }),
  ];
  for (const port of variants) assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
  assert.deepEqual({ reads, resumes, getters }, { reads: 0, resumes: 0, getters: 0 });
});

test('sanitizes read and resume failures and does not retry either native capability', () => {
  for (const phase of ['read', 'resume']) {
    let reads = 0;
    let resumes = 0;
    const port = Object.freeze({
      readFixedAwaitingGeneratedJob() {
        reads += 1;
        if (phase === 'read') throw new Error('synthetic native owner diagnostic');
        return nativeFrontiers[0];
      },
      resumeFixedAwaitingGeneratedJob() {
        resumes += 1;
        throw new Error('synthetic native receipt path');
      },
    });
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.equal(reads, 1);
    assert.equal(resumes, phase === 'resume' ? 1 : 0);
  }
});

test('accepts only exact frozen synchronous completion without getters or private result fields', () => {
  let getters = 0;
  const bad = [undefined, null, [], 'completed', { ...completion },
    Object.freeze({ version: 1 }), Object.freeze({ version: '1', outcome: 'completed' }),
    Object.freeze({ version: 2, outcome: 'completed' }), Object.freeze({ version: 1, outcome: 'paused' }),
    Object.freeze({ ...completion, receipt: 'synthetic private value' }),
    Object.freeze({ ...completion, [Symbol('extra')]: true }),
    Object.freeze(Object.create(completion)),
    Object.freeze(Object.defineProperty({ ...completion }, 'hidden', { value: true })),
    Object.freeze(Object.defineProperty({ ...completion }, 'outcome', { get() { getters += 1; return 'completed'; } })),
    Promise.resolve(completion),
  ];
  for (const value of bad) {
    const { port, calls } = portFor(nativeFrontiers[0], () => value);
    assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 1 });
  }
  assert.equal(getters, 0);
});

test('maps introspection failures to fixed scope errors without a native resume', () => {
  const failingPort = new Proxy(Object.freeze({}), {
    getPrototypeOf() { throw new Error('synthetic introspection diagnostic'); },
  });
  assert.throws(() => resumeFixedAwaitingGeneratedJob(failingPort), unavailable);
  const { port, calls } = portFor(new Proxy(Object.freeze({}), {
    ownKeys() { throw new Error('synthetic owner diagnostic'); },
  }));
  assert.throws(() => resumeFixedAwaitingGeneratedJob(port), unavailable);
  assert.deepEqual(calls, { read: 1, resume: 0 });
});

// Sealed from the two actual retained native overwrite resume captures on a601dce.
const overwriteFrames = [
  {
    "bytes": 518,
    "sha256": "c82bb23039f9892053007849ae15267dbcc5f97aa5a9c8e35ab7ae06a9682ca6",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"5\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"473\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"cddee10f55a286343dc370f7a43abb2b3aa1c39da71154c5fff16a0fc8d140f4\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"overwrite\"}\n"
  },
  {
    "bytes": 518,
    "sha256": "c64d90cdcacc56b8784744ce633c91e44a93372f6dbb57afbba31ed73aa6868d",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"5\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"473\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"98ac6f41495378eb68e155f9b664d5ecfd605a357bbd6756d6041e5b1f331b36\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"overwrite\"}\n"
  }
];

test('admits both exact native overwrite frontiers through the private overwrite entry', () => {
  for (const frame of overwriteFrames) {
    assert.equal(Buffer.byteLength(frame.utf8), frame.bytes);
    assert.equal(createHash('sha256').update(frame.utf8).digest('hex'), frame.sha256);
    const frontier = freezeFrontier(JSON.parse(frame.utf8));
    const { port, calls } = portFor(frontier);
    const result = resumeFixedAwaitingGeneratedOverwriteJob(port);
    assert.deepEqual(calls, { read: 1, resume: 1 });
    assert.deepEqual(result, completion);
    assert.ok(Object.isFrozen(result));
  }
});

test('private entries keep overwrite and append in separate admission scopes', () => {
  const overwrite = freezeFrontier(JSON.parse(overwriteFrames[0].utf8));
  for (const [admit, frontier] of [
    [resumeFixedAwaitingGeneratedJob, overwrite],
    [resumeFixedAwaitingGeneratedOverwriteJob, nativeFrontiers[0]],
    [resumeFixedAwaitingGeneratedOverwriteJob, freezeFrontier({ ...overwrite, writeMode: 'merge_markdown' })],
  ]) {
    const { port, calls } = portFor(frontier);
    assert.throws(() => admit(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 0 });
  }
});

// Sealed from the two actual retained native managed-Markdown captures on 640b035.
const mergeMarkdownFrames = [
  {
    "bytes": 524,
    "sha256": "c941c89e3ec383436b280edd375cdda40649306449fc5c955390455fc612e208",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"97\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"483\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"740b0043889056ed9c76ca18dceda65fe876c5123490bda6889e432576ef2461\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"merge_markdown\"}\n"
  },
  {
    "bytes": 524,
    "sha256": "255aa206d946c13f7dc1016760ba163741ef952b8f7abd6199124ff7edbfb824",
    "utf8": "{\"artifactSchema\":\"healthmd.generated-files\",\"artifactSchemaMajor\":1,\"committedBytes\":\"97\",\"committedPartitions\":1,\"jobId\":\"01234567-89ab-4cde-8012-3456789ac202\",\"jobRecordVersion\":2,\"productId\":\"generated_files_v1\",\"receipt\":{\"byteCount\":\"483\",\"schema\":\"healthmd.android_direct_file_receipt\",\"sha256\":\"3d20324d2ea0222790cdb22db82a8a7c08efdbcfa254909abf5ba0608d36252b\",\"status\":\"success\",\"version\":1},\"settingsPolicy\":\"saved_device_settings\",\"stage\":\"awaiting_peer_acknowledgement\",\"version\":1,\"writeMode\":\"merge_markdown\"}\n"
  }
];

test('admit both exact managed Markdown frontiers with a 97-byte transfer', () => {
  for (const frame of mergeMarkdownFrames) {
    assert.equal(Buffer.byteLength(frame.utf8), frame.bytes);
    assert.equal(createHash('sha256').update(frame.utf8).digest('hex'), frame.sha256);
    const { port, calls } = portFor(freezeFrontier(JSON.parse(frame.utf8)));
    const result = resumeFixedAwaitingGeneratedMergeMarkdownJob(port);
    assert.deepEqual(calls, { read: 1, resume: 1 });
    assert.deepEqual(result, completion);
    assert.ok(Object.isFrozen(result));
  }
});

test('deny cross-mode or wrong transfer length before dispatching any native continuation', () => {
  const merge = freezeFrontier(JSON.parse(mergeMarkdownFrames[0].utf8));
  const overwrite = freezeFrontier(JSON.parse(overwriteFrames[0].utf8));
  for (const [admit, frontier] of [
    [resumeFixedAwaitingGeneratedJob, merge],
    [resumeFixedAwaitingGeneratedOverwriteJob, merge],
    [resumeFixedAwaitingGeneratedMergeMarkdownJob, nativeFrontiers[0]],
    [resumeFixedAwaitingGeneratedMergeMarkdownJob, overwrite],
    [resumeFixedAwaitingGeneratedMergeMarkdownJob, freezeFrontier({ ...merge, committedBytes: '130' })],
    [resumeFixedAwaitingGeneratedMergeMarkdownJob, freezeFrontier({ ...merge, writeMode: 'merge_markdown_preserving_preamble' })],
  ]) {
    const { port, calls } = portFor(frontier);
    assert.throws(() => admit(port), unavailable);
    assert.deepEqual(calls, { read: 1, resume: 0 });
  }
});
