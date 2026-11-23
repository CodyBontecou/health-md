import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from '../dist/operations/internal/automation-composer-draft.js';

const steps = [
  { metric: 'alpha', saved: true, fields: [['alpha', false]] },
  { metric: 'beta', saved: false, fields: [['alpha', false], ['beta', true]] },
  { saved: false, fields: [['alpha', false], ['beta', true]], note: true },
  { saved: false, fields: [['alpha', false], ['beta', true]] },
  { metric: 'alpha', saved: true, fields: [['beta', true]] },
  { metric: 'beta', saved: true, fields: [['beta', false]] },
  { saved: true, fields: [['beta', false]], note: false },
  { metric: 'beta', saved: true, fields: [], note: false },
  { saved: false, fields: [], note: true },
  { saved: false, fields: [] },
];

test('composer draft matches Swift and Kotlin when saved choices change during editing', () => {
  const emptyDraft = { fields: new Map() };
  let draft = emptyDraft;
  assert.equal(isAutomationComposerDraftEmpty(draft), true);
  for (const { metric, saved, fields, note } of steps) {
    const prior = draft;
    const priorFields = [...prior.fields];
    const priorNote = prior.note;
    draft = metric === undefined
      ? toggleAutomationComposerNote(prior, saved)
      : toggleAutomationComposerField(prior, metric, saved);
    assert.deepEqual([...draft.fields], fields);
    assert.equal(draft.note, note);
    assert.equal(isAutomationComposerDraftEmpty(draft), fields.length === 0 && note === undefined);
    assert.deepEqual([...prior.fields], priorFields);
    assert.equal(prior.note, priorNote);
  }
  assert.deepEqual(draft, emptyDraft);
});

test('closed composer host uses bounded snapshot keys and accepts the next choice after a refusal', () => {
  const source = readFileSync(new URL(
    '../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js', import.meta.url,
  ), 'utf8');
  const sandbox = {};
  runInNewContext(source, sandbox);
  const host = sandbox.HealthMdAutomationComposerDraftHost;
  assert.deepEqual(Object.keys(host), ['execute']);
  const keys = new Map([['alpha', 0], ['beta', 1]]);
  let priorFields = [];
  let priorNote = null;
  for (const { metric, saved, fields, note } of steps) {
    const expected = [fields.map(([id, value]) => [keys.get(id), value]), note ?? null,
      fields.length === 0 && note === undefined];
    assert.equal(host.execute(JSON.stringify([priorFields, priorNote, keys.get(metric) ?? null, saved])),
      JSON.stringify(expected));
    [priorFields, priorNote] = expected;
  }

  const fullFields = Array.from({ length: 512 }, (_, index) => [index, true]);
  for (const invalid of [
    null, 'not json', '{}', ' '.repeat(32 * 1024 + 1),
    '[[[0,true],[0,false]],null,1,false]', '[[],null,"synthetic metric",false]',
    '[[],null,-1,false]', '[[],null,9007199254740992,false]', '[[],0,1,false]',
    '[[],null,1,0]', '[[[0,true,0]],null,1,false]',
    JSON.stringify([fullFields, null, 512, false]),
    JSON.stringify([[...fullFields, [512, true]], null, 1, false]),
  ]) {
    assert.throws(() => host.execute(invalid), /automation_composer_draft_request_rejected/);
  }
  assert.equal(host.execute('[[[1,false],[0,true]],null,null,true]'), '[[[0,true],[1,false]],false,false]');
});
