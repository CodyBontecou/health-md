import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from '../dist/operations/internal/automation-composer-draft.js';

test('composer draft matches Swift and Kotlin when saved choices change during editing', () => {
  const emptyDraft = { fields: new Map() };
  let draft = emptyDraft;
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
