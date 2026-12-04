'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createAnalyticsRepository } = require('../src/repositories/analyticsRepository');

test('calls the permission-filtering analytics RPC with actor and period', async () => {
  const calls = [];
  const repository = createAnalyticsRepository({
    async rpc(name, args) {
      calls.push([name, args]);
      return { data: { overview: {} }, error: null };
    }
  });

  const data = await repository.getAnalytics('admin-1', 90);
  assert.deepEqual(data, { overview: {} });
  assert.deepEqual(calls, [[
    'get_admin_analytics',
    { p_actor_user_id: 'admin-1', p_period_days: 90 }
  ]]);
});

test('surfaces database errors and rejects malformed aggregate responses', async () => {
  const failed = createAnalyticsRepository({
    async rpc() { return { data: null, error: { code: '42501', message: 'forbidden' } }; }
  });
  await assert.rejects(() => failed.getAnalytics('admin-1', 30), /Supabase read admin analytics failed/);

  const malformed = createAnalyticsRepository({
    async rpc() { return { data: [], error: null }; }
  });
  await assert.rejects(() => malformed.getAnalytics('admin-1', 30), /invalid result/);
});

test('records only the allow-listed page path through the database RPC', async () => {
  let call;
  const repository = createAnalyticsRepository({
    async rpc(name, args) {
      call = [name, args];
      return { data: null, error: null };
    }
  });
  await repository.recordWebsitePageView('/contact.html');
  assert.deepEqual(call, [
    'record_public_website_page_view',
    { p_page_path: '/contact.html' }
  ]);
});
