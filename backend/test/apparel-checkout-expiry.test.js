'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createApparelCheckoutExpiry } = require('../src/services/apparelCheckoutExpiry');

test('checkout expiry coalesces overlapping runs', async () => {
  let resolveExpiry;
  let calls = 0;
  const worker = createApparelCheckoutExpiry({
    repository: {
      expirePendingCheckouts() {
        calls += 1;
        return new Promise((resolve) => { resolveExpiry = resolve; });
      }
    },
    logger: { info() {}, error() {} }
  });

  const first = worker.runOnce();
  const second = worker.runOnce();
  assert.equal(first, second);
  assert.equal(calls, 1);
  resolveExpiry(2);
  assert.equal(await first, 2);
});

test('checkout expiry propagates repository failures and validates intervals', async () => {
  const failure = new Error('RPC unavailable');
  const worker = createApparelCheckoutExpiry({
    repository: { async expirePendingCheckouts() { throw failure; } },
    logger: { info() {}, error() {} }
  });

  await assert.rejects(worker.runOnce(), failure);
  assert.throws(() => worker.start(999), /at least one second/);
});
