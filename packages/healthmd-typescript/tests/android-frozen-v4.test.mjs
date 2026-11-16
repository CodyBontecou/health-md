import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const built = process.env.HEALTHMD_RENDERER_OUT_DIR ? pathToFileURL(process.env.HEALTHMD_RENDERER_OUT_DIR.replace(/\/$/, '') + '/') : new URL('../dist/', import.meta.url);
const {
  createAndroidFrozenV4Renderer,
  RenderFailure
} = await import(new URL('render/android-frozen-v4.js', built));
const {
  losslessJson
} = await import(new URL('encoding/json.js', built));
const {
  exactScalars
} = await import(new URL('encoding/numbers.js', built));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = value => Buffer.from(value);
const notCancelled = {
  isCancelled: () => false
};
const liveSkip = process.env.HEALTHMD_RENDERER_FROZEN_ONLY === '1' ? 'Explicit frozen-only mode: live Rust matrix runs in full qualification' : false;
function fixture(name, expected) {
  const raw = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(sha(raw), expected);
  return JSON.parse(raw);
}
const frozen = fixture('android-frozen-shadow-oracle-v1.json', '85176161470fbb3e571e2d78ed5376f12398da61054b7e85b91704200938dbe2');
const native = fixture('android-frozen-native-capture-v1.json', '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
async function ast(raw) {
  const parsed = await losslessJson.parse(bytes(raw), {
    maximumBytes: 33554432,
    yieldToHost: async () => {}
  });
  assert.equal(parsed.ok, true);
  return parsed.value;
}
async function canonical(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, {
    write: async bytes => {
      chunks.push(Buffer.from(bytes));
    }
  }, async () => {});
  return Buffer.concat(chunks);
}
function ports() {
  let id = 0,
    total = 0,
    maxChunk = 0;
  const stores = new Map(),
    hashes = new Map();
  return {
    stores,
    hashes,
    get total() {
      return total;
    },
    get maxChunk() {
      return maxChunk;
    },
    async yieldToHost() {},
    sha256: {
      async create() {
        const key = 'hash-' + ++id;
        hashes.set(key, createHash('sha256'));
        return key;
      },
      async update(key, chunk) {
        assert.ok(chunk.length <= 65536);
        assert.ok(hashes.has(key));
        hashes.get(key).update(chunk);
      },
      async finish(key) {
        const hash = hashes.get(key);
        assert.ok(hash);
        hashes.delete(key);
        return hash.digest('hex');
      },
      async discard(key) {
        hashes.delete(key);
      }
    },
    spool: {
      async begin(purpose, maximum) {
        assert.equal(purpose, 'artifact');
        const key = 'spool-' + ++id;
        stores.set(key, {
          chunks: [],
          size: 0,
          maximum: Number(maximum),
          sealed: false
        });
        return key;
      },
      async append(key, offset, chunk) {
        const store = stores.get(key);
        assert.ok(store && !store.sealed);
        assert.equal(BigInt(offset), BigInt(store.size));
        assert.ok(chunk.length <= 65536);
        assert.ok(store.size + chunk.length <= store.maximum);
        assert.ok(total + chunk.length <= 67108864);
        maxChunk = Math.max(maxChunk, chunk.length);
        store.chunks.push(Buffer.from(chunk));
        store.size += chunk.length;
        total += chunk.length;
      },
      async seal(key, descriptor) {
        const store = stores.get(key);
        assert.ok(store && !store.sealed);
        assert.equal(descriptor.byteCountDecimal, String(store.size));
        assert.equal(descriptor.sha256, sha(Buffer.concat(store.chunks)));
        store.sealed = true;
      },
      async read(key, offset, maximum) {
        assert.ok(maximum <= 65536);
        const store = stores.get(key);
        assert.ok(store?.sealed);
        return Buffer.concat(store.chunks).subarray(Number(offset), Number(offset) + maximum);
      },
      async drop(key) {
        const store = stores.get(key);
        if (store) {
          total -= store.size;
          stores.delete(key);
        }
      }
    }
  };
}
async function owner(raw, calendarTimeZone = 'UTC') {
  return {
    value: await ast(raw),
    descriptor: {
      byteCountDecimal: String(bytes(raw).length),
      sha256: sha(bytes(raw))
    },
    calendarTimeZone
  };
}
async function comparePlan(plan, expected, p) {
  assert.deepEqual(plan.header, {
    schema: expected.schema,
    artifactPlanVersion: expected.artifact_plan_version,
    requestId: expected.request_id,
    sessionId: expected.session_id,
    profile: expected.profile,
    artifactCount: expected.items.length,
    totalByteCountDecimal: String(expected.total_byte_count)
  });
  for (const [i, item] of expected.items.entries()) {
    const actual = plan.artifacts[i];
    assert.deepEqual(actual.descriptor, {
      artifactId: item.artifact_id,
      relativePath: item.relative_path,
      mediaType: item.media_type,
      writeMode: item.write_mode,
      byteCountDecimal: String(item.byte_count),
      sha256: item.sha256
    });
    assert.deepEqual(Buffer.concat(p.stores.get(actual.storage).chunks), Buffer.from(item.content_base64, 'base64'));
  }
  assert.equal(p.hashes.size, 0);
}
function probe(step) {
  let count = 0;
  return {
    isCancelled: () => {
      count++;
      return (step.cancelled ?? false) || step.cancel_after_probe !== undefined && count >= step.cancel_after_probe;
    }
  };
}
async function trajectory(request, expected) {
  let semantic,
    renderer,
    p,
    zone = 'UTC';
  for (const [index, step] of request.steps.entries()) {
    const reference = expected.results[index];
    if (step.op === 'semantic_open' && reference.ok) zone = JSON.parse(step.json).calendar_time_zone;
    if (step.op === 'semantic_batch' && reference.ok) semantic = Buffer.from(reference.bytes_base64, 'base64').toString();
    if (!step.op.startsWith('render_')) continue;
    try {
      if (step.op === 'render_open') {
        const candidatePorts = ports();
        const candidate = await createAndroidFrozenV4Renderer(bytes(step.json), await owner(semantic, zone), {
          json: losslessJson,
          scalars: exactScalars,
          ports: candidatePorts
        });
        renderer = candidate;
        p = candidatePorts;
      } else if (step.op === 'render_batch') {
        if (!renderer) continue;
        const result = await renderer.processBatch(bytes(step.json), probe(step));
        assert.equal(reference.ok, true);
        assert.deepEqual(Buffer.from(result.bytes), Buffer.from(reference.bytes_base64, 'base64'));
      } else {
        if (!renderer) continue;
        const result = await renderer.finish(probe(step));
        assert.equal(reference.ok, true);
        await comparePlan(result, JSON.parse(Buffer.from(reference.bytes_base64, 'base64')), p);
      }
      assert.equal(reference.ok, true, `step${index}`);
    } catch (error) {
      if (!(error instanceof RenderFailure)) throw error;
      assert.equal(reference.ok, false, `unexpected ${error.code} step${index}`);
      assert.deepEqual({
        code: error.code,
        message: error.message
      }, reference.error);
    }
  }
  if (renderer) {
    await renderer.dispose();
    assert.equal(p.total, 0);
  }
}
test('immutable local-only renderer trajectories match exact receipts, errors and complete plans', async () => {
  for (const c of frozen.cases) {
    if (c.id === 'canonical-five-artifact-reference') continue;
    await trajectory(c.request, c.expected);
  }
});
test('actual capture-once Kotlin fixtures produce all four exact artifact descriptors and bytes', async () => {
  for (const c of native.cases) {
    assert.equal(c.capture_count, 1);
    const p = ports(),
      renderer = await createAndroidFrozenV4Renderer(bytes(c.render_configuration_utf8), await owner(c.semantic_result_utf8), {
        json: losslessJson,
        scalars: exactScalars,
        ports: p
      });
    for (const batch of c.render_batches_utf8) await renderer.processBatch(bytes(batch), notCancelled);
    await comparePlan(await renderer.finish(notCancelled), JSON.parse(c.artifact_plan_utf8), p);
    await renderer.dispose();
    await renderer.dispose();
    assert.equal(p.total, 0);
  }
});
function rust(request) {
  const path = process.env.HEALTHMD_SDK_ORACLE ?? fileURLToPath(new URL('../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
  const run = spawnSync(path, [], {
    input: JSON.stringify(request),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}
const positive = frozen.cases.find(c => c.id === 'native-sdk-pass-through-four-derived').request;
const mutate = (value, fn) => {
  const copy = structuredClone(value);
  fn(copy);
  return copy;
};
function changed(change) {
  const request = structuredClone(positive);
  change(request);
  return request;
}
test('live Rust config, typed shape, presentation, transaction and path boundary matrix', {
  skip: liveSkip
}, async () => {
  const scenarios = [];
  for (const field of ['render_input_version', 'artifact_plan_version', 'render_profile_revision']) scenarios.push(changed(r => {
    const c = JSON.parse(r.steps[2].json);
    c[field] = 99;
    r.steps[2].json = JSON.stringify(c);
  }));
  for (const delta of [{
    locale: 'en-GB'
  }, {
    formats: ['json', 'json']
  }, {
    calendar_time_zone: 'invalid'
  }, {
    schema: 'wrong'
  }]) scenarios.push(changed(r => {
    r.steps[2].json = JSON.stringify({
      ...JSON.parse(r.steps[2].json),
      ...delta
    });
  }));
  const edits = [d => {
    d.metrics[0].public_value = -1;
  }, d => {
    d.metrics[0].category_id = 'wrong';
  }, d => {
    d.metrics.push(d.metrics[0]);
  }, d => {
    d.profile_documents = {
      semantic_output_keys: ['wrong'],
      markdown_body: null,
      csv_rows: null,
      json_root: null
    };
  }, d => {
    d.metrics[0].human_presentation = null;
  }, d => {
    d.metrics[0].unknown = true;
  }];
  for (const edit of edits) scenarios.push(changed(r => {
    const batch = JSON.parse(r.steps[3].json);
    edit(batch.days[0]);
    r.steps.splice(3, 0, {
      op: 'render_batch',
      json: JSON.stringify(batch)
    });
  }));
  for (const representation of ['signed_integer', 'unsigned_integer']) scenarios.push(changed(r => {
    const batch = JSON.parse(r.steps[1].json);
    batch.records[0].value.number = {
      representation,
      decimal: representation === 'signed_integer' ? '9223372036854775808' : '18446744073709551616'
    };
    r.steps[1].json = JSON.stringify(batch);
  }));
  for (const key of ['constructor', 'toString', '__proto__']) {
    for (const stepIndex of [2, 3]) scenarios.push(changed(r => {
      r.steps[stepIndex].json = r.steps[stepIndex].json.replace('{', '{"' + key + '":0,');
    }));
    scenarios.push(changed(r => {
      const input = JSON.parse(r.steps[3].json);
      Object.defineProperty(input.days[0].metrics[0], key, {
        value: 0,
        enumerable: true
      });
      r.steps[3].json = JSON.stringify(input);
    }));
  }
  scenarios.push(changed(r => {
    r.steps[2].json = r.steps[2].json.replace('{', '{"schema":"healthmd.render_session_config",');
  }));
  scenarios.push(changed(r => {
    r.steps[3].json = r.steps[3].json.replace('"output_key":', '"output_key":"steps","output_key":');
  }));
  for (const date of ['bad', '2026-02-30', '2025-02-29', '2024-02-29', '0000-01-01', '9999-01-01', '2026-00-01', '2026-01-00', '2026-1-01', '+10000-01-01', '-262143-1-1', '+262142-12-31', '+262143-1-1', '2026-01-01 ', ' 2026- 1- 1', '2026 -01-01', '1-1-1', '+00001-1-1', '-0000-1-1', '2026-001-01', '2026-01-001', '2026-\u00851-1', '2026-\ufeff1-1', '2026-01-01\n', '2026-01-01\r', '+0000000000000000000000002026-1-1', '262142-1-1', '-262144-1-1', '1900-2-29', '2000-2-29', '2100-2-29', '２０２６-01-01', '2026-٠١-01', '2026-+1-1', '2026-01--1']) scenarios.push(changed(r => {
    const input = JSON.parse(r.steps[3].json);
    input.days[0].owner_date = date;
    r.steps[3].json = JSON.stringify(input);
  }));
  for (const request of scenarios) await trajectory(request, rust(request));
});
test('live Rust authority, date/path tokens, generic formats, Unicode and ordered documents', {
  skip: liveSkip
}, async () => {
  const request = native.cases[1].oracle_request,
    scenarios = [];
  const change = (editConfig, editDay) => {
    const r = structuredClone(request);
    if (editConfig) {
      const c = JSON.parse(r.steps[2].json);
      editConfig(c);
      r.steps[2].json = JSON.stringify(c);
    }
    if (editDay) {
      const batch = JSON.parse(r.steps[3].json);
      editDay(batch.days[0]);
      r.steps[3].json = JSON.stringify(batch);
    }
    return r;
  };
  scenarios.push(change(c => {
    c.paths.filename_template = '{date}-{YR}-{weekday}-{monthName}-{quarter}-{week}-{weekYear}-{profile}';
    c.paths.folder_template = '{year}/{month}/{day}';
    c.paths.base_directory = 'Straße/é/가';
  }));
  scenarios.push(change(c => {
    c.paths.filename_template = '{unknown}';
  }));
  scenarios.push(change(c => {
    c.render_profile_revision = 1;
  }));
  scenarios.push(change(c => {
    c.paths.bases_suffix = '';
  }));
  scenarios.push(change(c => {
    c.include_metadata = false;
    c.markdown.use_emoji = true;
    c.group_by_category = false;
  }, d => {
    delete d.profile_documents;
  }));
  scenarios.push(change(c => {
    c.custom_frontmatter = {
      z: '[]',
      a: '"x"'
    };
    c.placeholder_frontmatter = ['other'];
    c.disabled_frontmatter_keys = ['height_m'];
    c.markdown.custom_template = '{{#body}}B{{/body}} {{date}} {{metrics}} {{body_metrics}}';
  }, d => {
    delete d.profile_documents;
  }));
  scenarios.push(change(null, d => {
    d.bases_frontmatter_fields = [{
      key: 'z',
      value: 'x',
      ordinal: 2
    }, {
      key: 'a',
      value: 'y',
      ordinal: 1
    }];
    d.bases_frontmatter_blocks = [{
      key: 'lines',
      lines: ['  - one', '  - two'],
      ordinal: 1
    }];
  }));
  for (const decimal of ['-0.0', '1e9999', ' 1.0 ', '12345678901234567890.123456789', '1'.repeat(65)]) scenarios.push(change(null, d => {
    d.profile_documents.json_root = {
      value_type: 'number',
      decimal
    };
  }));
  scenarios.push(change(null, d => {
    d.profile_documents.json_root = {
      value_type: 'object',
      entries: [{
        key: 'x',
        value: {
          value_type: 'null'
        }
      }, {
        key: 'x',
        value: {
          value_type: 'null'
        }
      }]
    };
  }));
  scenarios.push(change(null, d => {
    d.profile_documents.csv_rows = [{
      cells: ['a,b', '"quote"', 'line\nbreak', '\r', 'é', '😀']
    }];
    d.profile_documents.json_root = {
      value_type: 'array',
      items: [{
        value_type: 'string',
        value: 'é😀\n\u0001'
      }, {
        value_type: 'boolean',
        value: true
      }, {
        value_type: 'number',
        decimal: '-0.0'
      }]
    };
  }));
  scenarios.push(change(c => {
    c.markdown.custom_template = '{{metrics}} {{activity_metrics}} {{body_metrics}}';
  }, d => {
    delete d.profile_documents;
    d.metrics[0].label = 'literal {{body_metrics}}';
    d.metrics[0].unit = '\ufeff';
  }));
  for (const r of scenarios) await trajectory(r, rust(r));
});
test('streaming bounds and injected port errors preserve identity, retry and resource cleanup', async () => {
  const c = native.cases[0],
    p = ports();
  let reject = false;
  const sentinel = new Error('synthetic unavailable spool');
  const append = p.spool.append;
  p.spool.append = async (...args) => {
    if (reject) throw sentinel;
    return append(...args);
  };
  const renderer = await createAndroidFrozenV4Renderer(bytes(c.render_configuration_utf8), await owner(c.semantic_result_utf8), {
    json: losslessJson,
    scalars: exactScalars,
    ports: p
  });
  await renderer.processBatch(bytes(c.render_batches_utf8[0]), notCancelled);
  reject = true;
  await assert.rejects(() => renderer.finish(notCancelled), e => e === sentinel && !(e instanceof RenderFailure));
  assert.equal(p.total, 0);
  assert.equal(p.hashes.size, 0);
  reject = false;
  await comparePlan(await renderer.finish(notCancelled), JSON.parse(c.artifact_plan_utf8), p);
  await renderer.dispose();
  assert.equal(p.total, 0);
  assert.equal(p.stores.size, 0);
});
test('queued detached oversized bytes, adapter-yield failure and cancellation keep exact frontiers', async () => {
  const c = native.cases[0],
    p = ports();
  let unavailable = false;
  const sentinel = new Error('synthetic native tick unavailable');
  p.yieldToHost = async () => {
    if (unavailable) throw sentinel;
  };
  const renderer = await createAndroidFrozenV4Renderer(bytes(c.render_configuration_utf8), await owner(c.semantic_result_utf8), {
    json: losslessJson,
    scalars: exactScalars,
    ports: p
  });
  unavailable = true;
  const padded = Buffer.concat([Buffer.alloc(70000, 32), bytes(c.render_batches_utf8[0])]);
  await assert.rejects(() => renderer.processBatch(padded, notCancelled), e => e === sentinel);
  unavailable = false;
  const oversized = new Uint8Array(2097153);
  const result = renderer.processBatch(oversized, notCancelled);
  structuredClone(oversized.buffer, {
    transfer: [oversized.buffer]
  });
  await assert.rejects(result, e => e instanceof RenderFailure && e.code === 'render_batch_too_large');
  await renderer.processBatch(bytes(c.render_batches_utf8[0]), notCancelled);
  await comparePlan(await renderer.finish(notCancelled), JSON.parse(c.artifact_plan_utf8), p);
  await renderer.dispose();
  const cancelled = await createAndroidFrozenV4Renderer(bytes(c.render_configuration_utf8), await owner(c.semantic_result_utf8), {
    json: losslessJson,
    scalars: exactScalars,
    ports: ports()
  });
  await assert.rejects(() => cancelled.processBatch(new Uint8Array(2097153), {
    isCancelled: () => true
  }), e => e.code === 'render_cancelled');
  await assert.rejects(() => cancelled.finish(notCancelled), e => e.code === 'render_session_terminal');
  await cancelled.dispose();
});
test('admitted scope binds timezone identity, local overwrite and one owner day', async () => {
  const c = native.cases[0],
    ownerValue = await owner(c.semantic_result_utf8);
  for (const delta of [{
    calendar_time_zone: 'Etc/UTC'
  }, {
    write_mode: 'update'
  }]) await assert.rejects(() => createAndroidFrozenV4Renderer(bytes(JSON.stringify({
    ...JSON.parse(c.render_configuration_utf8),
    ...delta
  })), ownerValue, {
    json: losslessJson,
    scalars: exactScalars,
    ports: ports()
  }), e => e instanceof RenderFailure && e.code === 'host_scope_unsupported');
  const canonicalFive = frozen.cases.find(c => c.id === 'canonical-five-artifact-reference');
  const sem = Buffer.from(canonicalFive.expected.results[1].bytes_base64, 'base64').toString();
  const canonicalOwner = await owner(sem, 'Asia/Kathmandu');
  await assert.rejects(() => createAndroidFrozenV4Renderer(bytes(canonicalFive.request.steps[2].json), canonicalOwner, {
    json: losslessJson,
    scalars: exactScalars,
    ports: ports()
  }), e => e instanceof RenderFailure && e.code === 'host_scope_unsupported');
});
test('live Rust bounded large-document streaming and Unicode collision precedence', {
  skip: liveSkip
}, async () => {
  const collision = structuredClone(native.cases[0].oracle_request),
    config = JSON.parse(collision.steps[2].json);
  config.paths.format_folders.markdown = 'Straße';
  config.paths.format_folders.obsidian_bases = 'STRASSE';
  collision.steps[2].json = JSON.stringify(config);
  await trajectory(collision, rust(collision));
  const large = structuredClone(native.cases[0].oracle_request),
    batch = JSON.parse(large.steps[3].json);
  batch.days[0].profile_documents.markdown_body.lines = Array(3000).fill('é😀'.repeat(30));
  large.steps[3].json = JSON.stringify(batch);
  await trajectory(large, rust(large));
});
test('malformed native digests are host faults and cleanup attempts every resource despite rejection', async () => {
  const c = native.cases[0],
    p = ports();
  let failedHash,
    firstDrop = true;
  const finish = p.sha256.finish,
    discard = p.sha256.discard,
    drop = p.spool.drop;
  const dropCalls = [];
  p.sha256.finish = async key => {
    await finish(key);
    failedHash = key;
    return 'not-a-valid-hash';
  };
  p.sha256.discard = async key => {
    assert.equal(key, failedHash);
    await discard(key);
    throw new Error('synthetic discard failure');
  };
  p.spool.drop = async key => {
    dropCalls.push(key);
    if (firstDrop) {
      firstDrop = false;
      throw new Error('synthetic drop failure');
    }
    await drop(key);
  };
  const renderer = await createAndroidFrozenV4Renderer(bytes(c.render_configuration_utf8), await owner(c.semantic_result_utf8), {
    json: losslessJson,
    scalars: exactScalars,
    ports: p
  });
  await renderer.processBatch(bytes(c.render_batches_utf8[0]), notCancelled);
  await assert.rejects(() => renderer.finish(notCancelled), e => !(e instanceof RenderFailure) && e.message === 'shadow host output is invalid');
  assert.equal(dropCalls.length, 1, 'failed hash cleanup cannot prevent spool cleanup attempt');
  p.sha256.discard = discard;
  await renderer.dispose();
  assert.equal(dropCalls.length, 2, 'dispose retries failed spool capability');
  assert.equal(p.total, 0);
  assert.equal(p.hashes.size, 0);
});
test('live Rust cancellation probe schedules match original batch and finish checkpoints', {
  skip: liveSkip
}, async () => {
  for (const op of ['render_batch', 'render_finish']) for (const threshold of [0, 1, 2, 3, 4]) {
    const request = structuredClone(native.cases[0].oracle_request);
    const step = request.steps.find(step => step.op === op);
    step.cancel_after_probe = threshold;
    await trajectory(request, rust(request));
  }
  const request = structuredClone(native.cases[0].oracle_request);
  const config = JSON.parse(request.steps[2].json);
  config.paths.bases_suffix = '';
  request.steps[2].json = JSON.stringify(config);
  request.steps[4].cancel_after_probe = 3;
  await trajectory(request, rust(request));
});
