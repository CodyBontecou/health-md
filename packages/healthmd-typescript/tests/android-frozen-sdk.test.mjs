import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createAndroidFrozenSdkSemanticSession, SemanticFailure } from '../dist/domain/android-frozen-sdk.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';
import { inventories } from '../dist/generated/registry.js';
const liveSkip = process.env.HEALTHMD_SEMANTIC_FROZEN_ONLY === '1'
  ? 'Explicit frozen-only CI mode: live locked Rust equivalence runs in the full qualification gate' : false;
const oraclePath = process.env.HEALTHMD_SDK_ORACLE ?? fileURLToPath(new URL('../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-shadow-oracle-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'), '85176161470fbb3e571e2d78ed5376f12398da61054b7e85b91704200938dbe2');
const fixture = JSON.parse(fixtureBytes);
const deps = {
  json: losslessJson,
  scalars: exactScalars,
  yieldToHost: async () => {}
};
const encode = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
async function canonical(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, {
    async write(bytes) {
      chunks.push(Buffer.from(bytes));
    }
  }, async () => {});
  return Buffer.concat(chunks);
}
async function semanticTrajectory(request, expected) {
  let session;
  for (const [index, step] of request.steps.entries()) {
    if (!['semantic_open', 'semantic_batch'].includes(step.op)) continue;
    const reference = expected.results[index];
    try {
      let result;
      if (step.op === 'semantic_open') {
        session = await createAndroidFrozenSdkSemanticSession(encode(step.json), deps);
      } else result = await session.processBatch(encode(step.json), {
        isCancelled: () => step.cancelled ?? false
      });
      assert.equal(reference.ok, true, `step ${index} expected incumbent error`);
      if (result) assert.deepEqual(await canonical(result), Buffer.from(reference.bytes_base64, 'base64'), `step ${index} exact semantic bytes`);
    } catch (error) {
      if (!(error instanceof SemanticFailure)) throw error;
      assert.equal(reference.ok, false, `step ${index} unexpected ${error.code}`);
      assert.equal(error.code, reference.error.code, `step ${index} code`);
      assert.equal(error.message, reference.error.message, `step ${index} message`);
    }
  }
}
function oracle(request) {
  const result = spawnSync(oraclePath, [], {
    input: JSON.stringify(request),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  assert.equal(result.error, undefined, 'build the locked migration_daily_shadow_oracle before these tests');
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}
const positive = fixture.cases.find(c => c.id === 'native-sdk-pass-through-four-derived').request;
const config = JSON.parse(positive.steps[0].json),
  batch = JSON.parse(positive.steps[1].json);
function twoSteps(c = config, b = batch) {
  return {
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify(c)
    }, {
      op: 'semantic_batch',
      json: JSON.stringify(b)
    }]
  };
}
function mutate(value, change) {
  const copy = structuredClone(value);
  change(copy);
  return copy;
}
test('frozen incumbent semantic trajectories match exact canonical bytes and errors with real codec', async () => {
  for (const scenario of fixture.cases) await semanticTrajectory(scenario.request, scenario.expected);
});
test('actual Kotlin capture-once producers match exact frozen semantic result bytes', async () => {
  const bytes = readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
  const nativeFixture = JSON.parse(bytes);
  assert.equal(nativeFixture.cases.length, 2);
  for (const scenario of nativeFixture.cases) {
    assert.equal(scenario.capture_count, 1, scenario.id);
    assert.equal(scenario.all_incumbent_artifact_bytes_match, true, scenario.id);
    const session = await createAndroidFrozenSdkSemanticSession(encode(scenario.semantic_configuration_utf8), deps);
    let result;
    for (const batchBytes of scenario.semantic_batches_utf8) {
      result = await session.processBatch(encode(batchBytes), { isCancelled: () => false });
    }
    assert.ok(result, scenario.id);
    assert.deepEqual(await canonical(result), encode(scenario.semantic_result_utf8), `${scenario.id} exact native-produced semantic bytes`);
  }
});
test('SDK native normalization, selection, precision and extension transitions match live Rust', { skip: liveSkip }, async () => {
  const scenarios = [];
  scenarios.push(twoSteps(mutate(config, c => {
    c.registry_sha256 = 'b988fa9a0fea4cf3a0768ee6ad89251a15386c87eb929ce1e46b136fd33b1f4b';
  })));
  scenarios.push(twoSteps(mutate(config, c => {
    c.selected_selection_ids = [];
  })));
  scenarios.push(twoSteps(mutate(config, c => {
    c.disabled_output_keys = ['steps'];
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].value.number = {
      representation: 'unsigned_integer',
      decimal: '340282366920938463463374607431768211455'
    };
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].value.number = {
      representation: 'signed_integer',
      decimal: '-170141183460469231731687303715884105728'
    };
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].value.number = {
      representation: 'unsigned_integer',
      decimal: '340282366920938463463374607431768211456'
    };
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[1].value.number = {
      representation: 'binary64',
      bits: '8000000000000000'
    };
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[1].value.unit.id = 'ratio_0_1';
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].source_ordinal = '18446744073709551615';
    b.records[1].source_ordinal = '18446744073709551615';
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].owner_date = '0000-01-01';
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].owner_date = '9999-01-01';
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[0].start = {
      epoch_seconds: '-9223372036854775808',
      nanoseconds: 999999999,
      source_utc_offset_seconds: null,
      calendar_utc_offset_seconds: -64800
    };
  })));
  const ext = mutate(batch, b => {
    const r = b.records[0];
    r.kind = 'extension_ref';
    r.output_key = null;
    r.value = null;
    r.extensions = [{
      namespace: 'android.detail',
      version: 1,
      retention_token: 'synthetic-token',
      selection_ids: r.selection_ids
    }];
    b.records = [r];
  });
  scenarios.push(twoSteps(config, ext));
  scenarios.push(twoSteps(mutate(config, c => {
    c.retain_platform_extensions = true;
  }), ext));
  scenarios.push(twoSteps(config, mutate(ext, b => {
    b.records[0].extensions[0].selection_ids = ['body_fat'];
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[1].record_id = b.records[0].record_id;
  })));
  scenarios.push(twoSteps(config, mutate(batch, b => {
    b.records[1].output_key = 'steps';
    b.records[1].semantic_id = 'steps';
    b.records[1].selection_ids = ['steps'];
    b.records[1].value = b.records[0].value;
  })));
  for (const request of scenarios) await semanticTrajectory(request, oracle(request));
});
test('typed defaults, generic map duplicates and byte limit use incumbent typed record serialization', { skip: liveSkip }, async () => {
  const noOptionals = mutate(batch, b => {
    delete b.records[0].start;
    delete b.records[0].end;
    delete b.records[0].weight;
    delete b.records[0].attributes;
    delete b.records[0].extensions;
  });
  const wrongHeaderAndShape = mutate(batch, b => {
    b.batch_index = 7;
    b.records[0].source_ordinal = 1;
  });
  const requests = [twoSteps(config, noOptionals), twoSteps(config, wrongHeaderAndShape)];
  for (const request of requests) await semanticTrajectory(request, oracle(request));
  const duplicateConfig = JSON.stringify(config).replace('{', '{"profile":"android_frozen_v4",');
  await semanticTrajectory({
    steps: [{
      op: 'semantic_open',
      json: duplicateConfig
    }]
  }, oracle({
    steps: [{
      op: 'semantic_open',
      json: duplicateConfig
    }]
  }));
  const duplicateAttrs = JSON.stringify(batch).replace('"attributes":{}', '"attributes":{"a":{"value_type":"text","text":"first"},"a":{"value_type":"text","text":"last"}}');
  const req = {
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify(config)
    }, {
      op: 'semantic_batch',
      json: duplicateAttrs
    }]
  };
  await semanticTrajectory(req, oracle(req));
});
test('cancelled partial batches retain exact frontier and session stays terminal', { skip: liveSkip }, async () => {
  const many = mutate(batch, b => {
    b.records = Array.from({
      length: 70
    }, (_, i) => ({
      ...structuredClone(b.records[0]),
      record_id: 'synthetic-' + i,
      source_ordinal: String(i + 1)
    }));
  });
  // Initial cancellation has exact Rust result and takes precedence over oversized/malformed bytes.
  const session = await createAndroidFrozenSdkSemanticSession(encode(config), deps);
  const result = await session.processBatch(new Uint8Array(1_048_577), {
    isCancelled: () => true
  });
  const reference = oracle({
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify(config)
    }, {
      op: 'semantic_batch',
      json: 'invalid',
      cancelled: true
    }]
  }).results[1];
  assert.deepEqual(await canonical(result), Buffer.from(reference.bytes_base64, 'base64'));
  await assert.rejects(() => session.processBatch(encode(many), {
    isCancelled: () => false
  }), e => e instanceof SemanticFailure && e.code === 'semantic_session_terminal');
});
test('all reachable native unit-conversion families and selected BMI dependencies match Rust', { skip: liveSkip }, async () => {
  const registry = inventories;
  const document = registry.find(v => v.sha256 === config.registry_sha256).document;
  const profile = document.profiles.find(v => v.id === 'android_frozen_v4');
  function sdk(key, unit, value, ordinal = 1) {
    const output = profile.outputs.find(v => v.key === key);
    const ids = output.selection_ids ?? [output.selection_id];
    const semantic = document.metrics.find(v => v.android.selection_id === ids[0]).semantic_id;
    return {
      ...structuredClone(batch.records[0]),
      record_id: 'native-synthetic-' + ordinal,
      source_ordinal: String(ordinal),
      semantic_id: semantic,
      selection_ids: ids,
      output_key: key,
      aggregation: 'pass_through',
      value: {
        value_type: 'number',
        number: {
          representation: 'binary64',
          bits: exactScalars.binary64Bits(value)
        },
        unit: {
          id: unit
        }
      }
    };
  }
  const conversions = [['body_fat_percent', 'ratio_0_1', 0.125], ['walking_running_km', 'meter', 1234.5], ['height_m', 'centimeter', 180], ['height_m', 'inch', 70], ['weight_kg', 'pound', 170], ['water_l', 'fluid_ounce', 8], ['walking_speed', 'kilometer_per_hour', 3.6], ['walking_speed', 'mile_per_hour', 3], ['exercise_minutes', 'second', 90], ['sleep_total_hours', 'second', 3600], ['body_temperature', 'degree_fahrenheit', 98.6]];
  for (const [key, unit, value] of conversions) {
    const r = sdk(key, unit, value);
    const c = {
      ...config,
      selected_selection_ids: r.selection_ids
    };
    const b = {
      ...batch,
      records: [r]
    };
    const request = twoSteps(c, b);
    await semanticTrajectory(request, oracle(request));
  }
  const paired = sdk('blood_pressure_systolic', 'millimeter_hg', 120);
  paired.selection_ids = ['bp_systolic', 'bp_diastolic'];
  for (const ids of [['bp_systolic'], ['bp_systolic', 'bp_diastolic']]) {
    const request = twoSteps({
      ...config,
      selected_selection_ids: ids
    }, {
      ...batch,
      records: [paired]
    });
    await semanticTrajectory(request, oracle(request));
  }
  const b = {
    ...batch,
    records: [sdk('weight_kg', 'kilogram', 70, 1), sdk('height_m', 'centimeter', 180, 2)]
  };
  for (const disabled of [[], ['weight_kg'], ['bmi']]) {
    const c = {
      ...config,
      selected_selection_ids: ['bmi'],
      disabled_output_keys: disabled
    };
    const request = twoSteps(c, b);
    await semanticTrajectory(request, oracle(request));
  }
});
test('record size counts escaped typed fields and defaults rather than raw whitespace or overwritten maps', { skip: liveSkip }, async () => {
  const rawWhitespace = JSON.stringify(batch).replace('"records":[', '"records":[' + ' '.repeat(70000));
  const overridden = JSON.stringify(batch).replace('"attributes":{}', '"attributes":{' + Array.from({
    length: 9
  }, () => '"same":{"value_type":"text","text":"' + 'x'.repeat(8000) + '"}').join(',') + ',"same":{"value_type":"text","text":"last"}}');
  const escaped = mutate(batch, b => {
    b.records[0].attributes = Object.fromEntries(Array.from({
      length: 8
    }, (_, i) => ['k' + i, {
      value_type: 'text',
      text: '"'.repeat(4096)
    }]));
  });
  const attributeOrder = mutate(batch, b => {
    b.records[0].attributes = {
      z: {
        value_type: 'number',
        number: {
          representation: 'signed_integer',
          decimal: '1'
        },
        unit: {
          id: 'invalid-unit'
        }
      },
      a: {
        value_type: 'text',
        text: 'x'.repeat(8193)
      }
    };
  });
  const requests = [...[rawWhitespace, overridden].map(json => ({
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify(config)
    }, {
      op: 'semantic_batch',
      json
    }]
  })), twoSteps(config, escaped), twoSteps(config, attributeOrder), twoSteps(config, mutate(batch, b => {
    b.owner_dates = Array(10001).fill(b.owner_dates[0]);
  }))];
  for (const request of requests) await semanticTrajectory(request, oracle(request));
});
test('only well-formed out-of-subset producers use the fixed scope error', { skip: liveSkip }, async () => {
  await assert.rejects(() => createAndroidFrozenSdkSemanticSession(encode({
    ...config,
    profile: 'android_analytical_v5'
  }), deps), e => e instanceof SemanticFailure && e.code === 'host_scope_unsupported');
  const invalidProfile = {
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify({
        ...config,
        profile: 'unknown'
      })
    }]
  };
  await semanticTrajectory(invalidProfile, oracle(invalidProfile));
  const samples = mutate(batch, b => {
    b.records[0].kind = 'observation';
    b.records[0].aggregation = 'sum';
    b.records = b.records.slice(0, 1);
  });
  const reference = oracle(twoSteps(config, samples));
  assert.equal(reference.results[1].ok, true);
  const session = await createAndroidFrozenSdkSemanticSession(encode(config), deps);
  await assert.rejects(() => session.processBatch(encode(samples), {
    isCancelled: () => false
  }), e => e instanceof SemanticFailure && e.code === 'host_scope_unsupported');
});
test('asynchronous owned batches preserve exclusive session frontier and bytes across yields', { skip: liveSkip }, async () => {
  const first = mutate(batch, b => {
    b.final_batch = false;
    b.records = b.records.slice(0, 1);
  });
  const second = mutate(batch, b => {
    b.batch_index = 1;
    b.records = b.records.slice(1);
  });
  const request = {
    steps: [{
      op: 'semantic_open',
      json: JSON.stringify(config)
    }, {
      op: 'semantic_batch',
      json: JSON.stringify(first)
    }, {
      op: 'semantic_batch',
      json: JSON.stringify(second)
    }]
  };
  const reference = oracle(request);
  const cfg = encode(config);
  const creation = createAndroidFrozenSdkSemanticSession(cfg, deps);
  cfg.fill(0);
  const session = await creation;
  const original = encode(first);
  const p1 = session.processBatch(original, {
    isCancelled: () => false
  });
  original.fill(0);
  const p2 = session.processBatch(encode(second), {
    isCancelled: () => false
  });
  assert.deepEqual(await canonical(await p1), Buffer.from(reference.results[1].bytes_base64, 'base64'));
  assert.deepEqual(await canonical(await p2), Buffer.from(reference.results[2].bytes_base64, 'base64'));
});
test('real codec yield failure propagates unchanged and preserves the semantic frontier for retry', { skip: liveSkip }, async () => {
  const sentinel = new Error('synthetic host yield unavailable');
  let unavailable = false;
  const session = await createAndroidFrozenSdkSemanticSession(encode(config), {
    ...deps,
    yieldToHost: async () => { if (unavailable) throw sentinel; }
  });
  unavailable = true;
  // Force a real parser work-quantum yield before typed batch processing.
  const padded = Buffer.concat([Buffer.alloc(70000, 32), encode(batch)]);
  await assert.rejects(() => session.processBatch(padded, { isCancelled: () => false }), error => error === sentinel && !(error instanceof SemanticFailure));
  unavailable = false;
  const result = await session.processBatch(padded, { isCancelled: () => false });
  const expected = oracle(twoSteps()).results[1];
  assert.deepEqual(await canonical(result), Buffer.from(expected.bytes_base64, 'base64'));
});
test('queued oversized detached input retains original size and does not advance the frontier', { skip: liveSkip }, async () => {
  const first = mutate(batch, b => {
    b.final_batch = false;
    b.records = b.records.slice(0, 1);
  });
  const second = mutate(batch, b => {
    b.batch_index = 1;
    b.records = b.records.slice(1);
  });
  const session = await createAndroidFrozenSdkSemanticSession(encode(config), deps);
  const initial = session.processBatch(encode(first), { isCancelled: () => false });
  const oversized = new Uint8Array(1048577);
  const rejected = session.processBatch(oversized, { isCancelled: () => false });
  structuredClone(oversized.buffer, { transfer: [oversized.buffer] });
  assert.equal(oversized.byteLength, 0);
  await initial;
  await assert.rejects(rejected, e => e instanceof SemanticFailure && e.code === 'semantic_batch_too_large');
  const result = await session.processBatch(encode(second), { isCancelled: () => false });
  const expected = oracle({ steps: [
    { op: 'semantic_open', json: JSON.stringify(config) },
    { op: 'semantic_batch', json: JSON.stringify(first) },
    { op: 'semantic_batch', json: JSON.stringify(second) }
  ] }).results[2];
  assert.deepEqual(await canonical(result), Buffer.from(expected.bytes_base64, 'base64'));
});
