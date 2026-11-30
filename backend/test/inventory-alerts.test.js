'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createInventoryAlerts } = require('../src/services/inventoryAlerts');

const alert = {
  alert_id: 'alert-id',
  product_name: '<script>Jacket</script>',
  sku: 'JKT-BLK-M',
  quantity_available: 1,
  reorder_threshold: 3,
  opened_at: '2026-01-01T00:00:00.000Z',
  attempts: 0
};

test('low-stock email delivery records successful notifications', async () => {
  const calls = [];
  let emailBody;
  const service = createInventoryAlerts({
    repository: {
      async refreshAlerts() { return 1; },
      async listPendingAlertEmails() { return [alert]; },
      async markAlertEmailSent(id) { calls.push(['sent', id]); },
      async retryAlertEmail() { assert.fail('A successful email must not be retried.'); }
    },
    apiKey: 'resend-key',
    from: 'inventory@example.test',
    recipients: 'ops@example.test, owner@example.test',
    fetchImpl: async (url, options) => {
      calls.push(['fetch', url]);
      emailBody = JSON.parse(options.body);
      return { ok: true, status: 200 };
    },
    logger: { info() {}, error() {} }
  });

  assert.deepEqual(await service.runOnce(), { created: 1, sent: 1 });
  assert.deepEqual(calls, [
    ['fetch', 'https://api.resend.com/emails'],
    ['sent', 'alert-id']
  ]);
  assert.deepEqual(emailBody.to, ['ops@example.test', 'owner@example.test']);
  assert.match(emailBody.html, /&lt;script&gt;/);
  assert.doesNotMatch(emailBody.html, /<script>/);
});

test('email failures schedule retry and missing configuration is reported without claiming delivery', async () => {
  const retries = [];
  const logs = [];
  const now = new Date('2026-01-01T00:00:00.000Z');
  const failingService = createInventoryAlerts({
    repository: {
      async refreshAlerts() { return 0; },
      async listPendingAlertEmails() { return [alert]; },
      async markAlertEmailSent() { assert.fail('Failed delivery must not be marked sent.'); },
      async retryAlertEmail(...args) { retries.push(args); }
    },
    apiKey: 'resend-key',
    from: 'inventory@example.test',
    recipients: 'ops@example.test',
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async text() { return 'temporarily unavailable'; }
    }),
    now: () => now,
    logger: { info() {}, error(...args) { logs.push(args); } }
  });
  assert.deepEqual(await failingService.runOnce(), { created: 0, sent: 0 });
  assert.equal(retries.length, 1);
  assert.equal(retries[0][0], 'alert-id');
  assert.equal(retries[0][2], '2026-01-01T00:02:00.000Z');
  assert.match(logs[0][0], /retry scheduled/);

  const missingLogs = [];
  let sentMarkCount = 0;
  const unconfiguredService = createInventoryAlerts({
    repository: {
      async refreshAlerts() { return 0; },
      async listPendingAlertEmails() { return [alert]; },
      async markAlertEmailSent() { sentMarkCount += 1; },
      async retryAlertEmail() { assert.fail('Unconfigured email should wait for configuration.'); }
    },
    apiKey: '',
    from: '',
    recipients: '',
    logger: { info() {}, error(...args) { missingLogs.push(args); } }
  });
  assert.deepEqual(await unconfiguredService.runOnce(), { created: 0, sent: 0 });
  assert.equal(sentMarkCount, 0);
  assert.match(missingLogs[0][0], /not configured/);
});
