import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { AgentDataQueryWaiters } from "../dist/desktop/internal/mcp-query-waiters.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

async function turn() {
  await setImmediate();
}

test("unknown cancellation is not remembered for later registration", async () => {
  const waiters = new AgentDataQueryWaiters();
  assert.equal(waiters.cancel("future"), false);
  const gate = deferred();
  let signal;
  assert.equal(waiters.start("future", (cancel) => {
    signal = cancel;
    return gate.promise;
  }), "started");
  assert.equal(signal.requested, false);
  assert.equal(waiters.occupied, 1);
  gate.resolve();
  await turn();
  assert.equal(waiters.occupied, 0);
  await waiters.close();
});

test("finished cancellation does not affect a new owner of an opaque key", async () => {
  const waiters = new AgentDataQueryWaiters();
  assert.equal(waiters.start("completed", async (signal) => {
    assert.equal(signal.requested, false);
  }), "started");
  await turn();
  assert.equal(waiters.cancel("completed"), false);
  const gate = deferred();
  assert.equal(waiters.start("completed", (signal) => {
    assert.equal(signal.requested, false);
    return gate.promise;
  }), "started");
  gate.resolve();
  await waiters.close();
});

test("active cancellation resolves once and retains the underlying owner until settled", async () => {
  const waiters = new AgentDataQueryWaiters();
  const gate = deferred();
  let signal;
  let notifications = 0;
  waiters.start("active", (cancel) => {
    signal = cancel;
    void cancel.whenRequested.then(() => { notifications += 1; });
    return gate.promise;
  });
  assert.equal(Object.isFrozen(signal), true);
  assert.throws(() => { signal.requested = true; }, TypeError);
  assert.equal(waiters.cancel("active"), true);
  assert.equal(waiters.cancel("active"), true);
  await signal.whenRequested;
  assert.equal(signal.requested, true);
  assert.equal(notifications, 1);
  assert.equal(waiters.occupied, 1);
  let closed = false;
  const closing = waiters.close().then(() => { closed = true; });
  await turn();
  assert.equal(closed, false);
  assert.equal(waiters.occupied, 1);
  gate.resolve();
  await closing;
  assert.equal(waiters.occupied, 0);
});

test("registration precedes synchronously reentrant cancellation", async () => {
  const waiters = new AgentDataQueryWaiters();
  let signal;
  assert.equal(waiters.start("entered", (cancel) => {
    signal = cancel;
    assert.equal(waiters.occupied, 1);
    assert.equal(waiters.cancel("entered"), true);
    assert.equal(cancel.requested, true);
    return cancel.whenRequested;
  }), "started");
  await signal.whenRequested;
  await turn();
  assert.equal(waiters.occupied, 0);
  await waiters.close();
});

test("all 64 slots include cancelled waiters until their actual work drains", async () => {
  const waiters = new AgentDataQueryWaiters();
  const gates = Array.from({ length: 64 }, deferred);
  const signals = [];
  let unwanted = 0;
  for (let i = 0; i < 64; i += 1) {
    assert.equal(waiters.start(String(i), (signal) => {
      signals.push(signal);
      return gates[i].promise;
    }), "started");
    assert.equal(waiters.occupied, i + 1);
  }
  assert.equal(waiters.start("overflow", async () => { unwanted += 1; }), "full");
  for (let i = 0; i < 64; i += 1) assert.equal(waiters.cancel(String(i)), true);
  await turn();
  assert.equal(waiters.occupied, 64);
  assert.ok(signals.every((signal) => signal.requested));
  assert.equal(waiters.start("overflow", async () => { unwanted += 1; }), "full");
  gates[0].resolve();
  await turn();
  assert.equal(waiters.occupied, 63);
  const replacement = deferred();
  assert.equal(waiters.start("replacement", () => replacement.promise), "started");
  assert.equal(waiters.occupied, 64);
  assert.equal(unwanted, 0);
  const closing = waiters.close();
  for (const gate of gates) gate.resolve();
  replacement.resolve();
  await closing;
});

test("duplicate admission never calls work and opaque keys are not interpreted", async () => {
  const waiters = new AgentDataQueryWaiters();
  const gate = deferred();
  let unwanted = 0;
  for (const key of ["constructor", "__proto__", "0", "0\n", "\0"]) {
    assert.equal(waiters.start(key, () => gate.promise), "started");
    assert.equal(waiters.start(key, async () => { unwanted += 1; }), "duplicate");
  }
  assert.equal(waiters.occupied, 5);
  assert.equal(unwanted, 0);
  gate.resolve();
  await waiters.close();
});

test("close is cached, cancels all, rejects admission and drains before original error", async () => {
  const waiters = new AgentDataQueryWaiters();
  const failed = deferred();
  const slow = deferred();
  const signals = [];
  waiters.start("failure", (signal) => { signals.push(signal); return failed.promise; });
  waiters.start("slow", (signal) => { signals.push(signal); return slow.promise; });
  const closing = waiters.close();
  assert.equal(waiters.close(), closing);
  assert.ok(signals.every((signal) => signal.requested));
  let finished = false;
  const outcome = closing.then(
    () => ({ success: true }),
    (error) => { finished = true; return { error }; },
  );
  assert.equal(waiters.start("later", async () => assert.fail("closed work invoked")), "closed");
  const original = new Error("fixed synthetic output failure");
  failed.reject(original);
  await turn();
  assert.equal(finished, false);
  assert.equal(waiters.occupied, 1);
  slow.resolve();
  assert.equal((await outcome).error, original);
  assert.equal(waiters.occupied, 0);
  assert.equal(waiters.close(), closing);
});

test("worker rejection is observed before close without an unhandled late promise", async () => {
  const waiters = new AgentDataQueryWaiters();
  const original = Object.freeze({ synthetic: "worker failure" });
  assert.equal(waiters.start("fails", () => Promise.reject(original)), "started");
  await turn();
  assert.equal(waiters.occupied, 0);
  const caught = await waiters.close().then(
    () => assert.fail("lost original rejection"),
    (error) => ({ error }),
  );
  assert.equal(caught.error, original);
});

test("synchronous throw and undefined rejection retain original error identity", async () => {
  const first = new AgentDataQueryWaiters();
  const original = new Error("fixed synthetic synchronous failure");
  assert.equal(first.start("throws", () => { throw original; }), "started");
  assert.equal(first.occupied, 0);
  const thrown = await first.close().then(() => assert.fail("lost throw"), (error) => ({ error }));
  assert.equal(thrown.error, original);

  const second = new AgentDataQueryWaiters();
  second.start("undefined", () => Promise.reject(undefined));
  await turn();
  const rejected = await second.close().then(() => assert.fail("lost undefined rejection"), (error) => ({ error }));
  assert.ok(Object.hasOwn(rejected, "error"));
  assert.equal(rejected.error, undefined);
});

test("late cancelled-worker rejection is observed and first failure wins after full drain", async () => {
  const waiters = new AgentDataQueryWaiters();
  const native = deferred();
  const other = deferred();
  let waiterResponded = false;
  waiters.start("active", async (signal) => {
    void signal.whenRequested.then(() => { waiterResponded = true; });
    await native.promise;
  });
  waiters.start("other", () => other.promise);
  waiters.cancel("active");
  await turn();
  assert.equal(waiterResponded, true);
  assert.equal(waiters.occupied, 2);
  const original = new Error("fixed synthetic late native failure");
  const later = new Error("fixed synthetic secondary failure");
  native.reject(original);
  await turn();
  assert.equal(waiters.occupied, 1);
  const outcome = waiters.close().then(() => assert.fail("lost late rejection"), (error) => ({ error }));
  other.reject(later);
  assert.equal((await outcome).error, original);
  assert.equal(waiters.occupied, 0);
  await turn();
});
