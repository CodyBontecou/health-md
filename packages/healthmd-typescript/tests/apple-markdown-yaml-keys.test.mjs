import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseAppleYamlPropertyHeader } from '../dist/render/internal/apple-markdown-yaml-keys.js';
import {
  appleYamlBlockScalarEnd, appleYamlContinuationScalar, appleYamlNode, parseAppleYamlBlockScalar,
} from '../dist/render/internal/apple-markdown-yaml-scalars.js';

const fixture = readFileSync(new URL('fixtures/apple-markdown-yaml-keys-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'cacc986ac8c88045c98f54637fc46170e1f4fdcf49e58e87b58ddebb0a03cea2');
const witnesses = JSON.parse(fixture);
const scalarFixture = readFileSync(new URL('fixtures/apple-markdown-yaml-scalars-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(scalarFixture).digest('hex'), '6831a78c3c24aaa09bfd9d3acb4f5645983709dc9c8a8e2803151afeb0ef1d2d');
const scalars = JSON.parse(scalarFixture);

test('Apple YAML keys match Swift for each domain, raw value and refusal', () => {
  assert.equal(witnesses.length, 89);
  assert.equal(witnesses.filter(witness => witness.header === null).length, 22);
  for (const [index, witness] of witnesses.entries()) {
    assert.deepEqual(parseAppleYamlPropertyHeader(witness.line) ?? null, witness.header, String(index));
  }
});

test('Apple YAML scalar headers and node properties match Swift', () => {
  assert.equal(scalars.headers.length, 30);
  for (const [index, witness] of scalars.headers.entries()) {
    assert.deepEqual(parseAppleYamlBlockScalar(witness.value), witness.scalar, String(index));
    assert.equal(appleYamlNode(witness.value) ?? null, witness.node, String(index));
  }
  assert.equal(scalars.continuations.length, 16);
  for (const [index, witness] of scalars.continuations.entries()) {
    assert.deepEqual(appleYamlContinuationScalar(witness.value) ?? null, witness.result, String(index));
  }
});

test('Apple YAML scalar blocks retain Swift indentation and trailing-blank rules', () => {
  assert.equal(scalars.bodies.length, 16);
  for (const [index, witness] of scalars.bodies.entries()) {
    const scalar = parseAppleYamlBlockScalar(witness.value);
    assert.equal(scalar.kind, 'header', String(index));
    const lines = witness.lines.map(content => ({ content, ending: '\n' }));
    const end = appleYamlBlockScalarEnd(lines, witness.start, scalar.header, witness.base);
    assert.equal(end ?? null, witness.end, String(index));
  }
});
