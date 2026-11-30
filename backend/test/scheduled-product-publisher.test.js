'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createScheduledProductPublisher } = require('../src/services/scheduledProductPublisher');

test('scheduled product publisher logs successful publishes and returns the count', async () => {
  const logs = [];
  const publisher = createScheduledProductPublisher({
    repository: { async publishDueProducts() { return 3; } },
    logger: {
      info(...args) { logs.push(['info', ...args]); },
      error(...args) { logs.push(['error', ...args]); }
    }
  });

  assert.equal(await publisher.runOnce(), 3);
  assert.deepEqual(logs, [
    ['info', 'Scheduled apparel products published.', { count: 3 }]
  ]);
});

test('scheduled product publisher reports repository failures and rethrows them', async () => {
  const logs = [];
  const failure = new Error('RPC unavailable');
  const publisher = createScheduledProductPublisher({
    repository: { async publishDueProducts() { throw failure; } },
    logger: {
      info() {},
      error(...args) { logs.push(args); }
    }
  });

  await assert.rejects(publisher.runOnce(), failure);
  assert.deepEqual(logs, [
    ['Scheduled apparel publishing failed.', { error: 'RPC unavailable' }]
  ]);
});

test('scheduled product publisher rejects invalid timer intervals', () => {
  const publisher = createScheduledProductPublisher({
    repository: { async publishDueProducts() { return 0; } },
    logger: { info() {}, error() {} }
  });

  assert.throws(() => publisher.start(999), /at least one second/);
});
