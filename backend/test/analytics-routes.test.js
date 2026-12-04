'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createAnalyticsRouter } = require('../src/routes/analyticsRoutes');

const actorId = '5f1c0c47-319e-4e51-8ea4-16a6e455aeb9';
const calls = [];
let failAnalytics = false;
const repository = {
  async getAnalytics(actor, days) {
    calls.push(['getAnalytics', actor, days]);
    if (failAnalytics) throw new Error('database unavailable');
    return { range: { days }, overview: {} };
  },
  async recordWebsitePageView(pagePath) {
    calls.push(['recordWebsitePageView', pagePath]);
  }
};

const app = express();
app.use(express.json());
app.use(createAnalyticsRouter({
  repository,
  adminLimiter: (req, res, next) => next(),
  publicLimiter: (req, res, next) => next(),
  requireAllowedOrigin(req, res, next) {
    return req.get('origin') === 'https://rafa.example'
      ? next()
      : res.status(403).json({ error: 'forbidden' });
  },
  requireAdmin(req, res, next) {
    if (req.get('x-admin') !== 'yes') return res.status(401).json({ error: 'unauthorized' });
    req.adminUser = {
      id: actorId,
      permissions: req.get('x-dashboard') === 'no' ? [] : ['dashboard.read']
    };
    return next();
  },
  requirePermission(permission) {
    return (req, res, next) => req.adminUser.permissions.includes(permission)
      ? next()
      : res.status(403).json({ error: 'forbidden' });
  },
  logger: { error() {} }
}));

let server;
let apiBase;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  apiBase = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
});

test('requires a verified admin with dashboard permission and validates the period', async () => {
  const unauthenticated = await fetch(`${apiBase}/api/admin/analytics`);
  assert.equal(unauthenticated.status, 401);

  const forbidden = await fetch(`${apiBase}/api/admin/analytics`, {
    headers: { 'x-admin': 'yes', 'x-dashboard': 'no' }
  });
  assert.equal(forbidden.status, 403);

  const invalid = await fetch(`${apiBase}/api/admin/analytics?days=14`, {
    headers: { 'x-admin': 'yes' }
  });
  assert.equal(invalid.status, 422);

  const response = await fetch(`${apiBase}/api/admin/analytics`, {
    headers: { 'x-admin': 'yes' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls.at(-1), ['getAnalytics', actorId, 30]);

  for (const days of [7, 90, 365]) {
    const periodResponse = await fetch(`${apiBase}/api/admin/analytics?days=${days}`, {
      headers: { 'x-admin': 'yes' }
    });
    assert.equal(periodResponse.status, 200);
    assert.deepEqual(calls.at(-1), ['getAnalytics', actorId, days]);
  }
});

test('allows only allow-listed, consented public page paths and stores no visitor data', async () => {
  const rejectedOrigin = await fetch(`${apiBase}/api/public/analytics/page-view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://other.example' },
    body: JSON.stringify({ pagePath: '/' })
  });
  assert.equal(rejectedOrigin.status, 403);

  const invalidPage = await fetch(`${apiBase}/api/public/analytics/page-view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://rafa.example' },
    body: JSON.stringify({ pagePath: '/private?customer=1' })
  });
  assert.equal(invalidPage.status, 422);

  const extraData = await fetch(`${apiBase}/api/public/analytics/page-view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://rafa.example' },
    body: JSON.stringify({ pagePath: '/', visitorId: 'not-accepted' })
  });
  assert.equal(extraData.status, 422);

  const accepted = await fetch(`${apiBase}/api/public/analytics/page-view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://rafa.example' },
    body: JSON.stringify({ pagePath: '/apparels.html' })
  });
  assert.equal(accepted.status, 204);
  assert.deepEqual(calls.at(-1), ['recordWebsitePageView', '/apparels.html']);
});

test('returns an explicit temporary failure when the analytics store is unavailable', async () => {
  failAnalytics = true;
  const response = await fetch(`${apiBase}/api/admin/analytics?days=7`, {
    headers: { 'x-admin': 'yes' }
  });
  failAnalytics = false;
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'analytics_unavailable');
});
