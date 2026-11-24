import assert from 'node:assert/strict';
import test from 'node:test';
import { privateAgentDataHttpOwner } from '../dist/desktop/internal/private-agent-data-serve-cli.mjs';

test('HTTP sessions share the backing cursor key while closing each handle independently', async () => {
  let closures = 0;
  const owner = privateAgentDataHttpOwner({ close: () => { closures++; } });
  const first = await owner.cursorMac.create();
  const second = await owner.cursorMac.create();
  const payload = Buffer.from('synthetic cursor');
  const signed = await owner.cursorMac.sign(first, payload);
  await owner.cursorMac.close(first);
  await assert.rejects(owner.cursorMac.sign(first, payload));
  assert.equal(await owner.cursorMac.verify(second, payload, signed), true);
  await owner.close();
  await owner.close();
  await assert.rejects(owner.cursorMac.sign(second, payload));
  await assert.rejects(owner.cursorMac.create());
  assert.equal(closures, 1);
});
