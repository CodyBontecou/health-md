// The clinic page reads a #token= sign-in link only on a loopback address; elsewhere it removes it unread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../clinic-web/app.js', import.meta.url), 'utf8')
  .replace(/^import .*$/m, 'const toQR = () => [];'); // the QR module is not needed here

function load(hostname) {
  const stored = new Map(), replaced = [];
  const node = () => ({ append() {}, replaceChildren() {}, querySelector: () => null, setAttribute() {}, addEventListener() {}, style: {} });
  const context = {
    location: { hostname, hash: '#token=' + 'k'.repeat(43), pathname: '/clinic/' },
    history: { replaceState: (_s, _t, url) => replaced.push(url) },
    sessionStorage: { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k) },
    document: { getElementById: node, createElement: node, createElementNS: node, querySelectorAll: () => [], querySelector: () => null, title: '' },
    window: { addEventListener() {}, scrollTo() {} }, addEventListener() {},
    fetch: async () => { throw new Error('offline'); }, Intl, URLSearchParams, Node: class {}, console,
  };
  context.window.location = context.location;
  try { vm.runInNewContext(source, context); } catch { /* rendering needs a real DOM; the token handling runs first */ }
  return { stored, replaced };
}

test('a #token= link signs in on loopback only', () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const { stored, replaced } = load(host);
    assert.equal([...stored.values()][0], 'k'.repeat(43), host);
    assert.deepEqual(replaced, ['/clinic/#/patients'], host);
  }
});

test('on the public clinic host a #token= link is removed from the address bar unread', () => {
  for (const host of ['clinics.healthmd.app', 'clinics.healthmd.example', '127.0.0.1.nip.io']) {
    const { stored, replaced } = load(host);
    assert.equal(stored.size, 0, host);
    assert.deepEqual(replaced, ['/clinic/#/patients'], host);
  }
});
