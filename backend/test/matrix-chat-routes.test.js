'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createMatrixChatRouter } = require('../src/routes/matrixChatRoutes');
const { MatrixChatError } = require('../src/services/matrixChat');

const adminId = 'a0a80123-01ab-4cde-8f01-123456789abc';
const contactId = 'b0a80123-01ab-4cde-8f01-123456789abc';
let nextError = null;
let lastAdmin = null;
let lastDeviceId = null;
const service = {
  isConfigured() { return true; },
  async issueUserSession(admin, deviceId) {
    lastAdmin = admin;
    lastDeviceId = deviceId;
    if (nextError) {
      const error = nextError;
      nextError = null;
      throw error;
    }
    return {
      homeserverUrl: 'https://matrix.example.test',
      userId: '@rafa_example:matrix.example.test',
      deviceId: deviceId || 'RAFA_DEVICE_01',
      displayName: admin.displayName,
      accessToken: 'scoped-user-token'
    };
  },
  async provisionProfile(profile) {
    return { userId: `@rafa_${profile.id}:matrix.example.test`, displayName: profile.displayName };
  }
};

const app = express();
app.use(express.json());
app.use(createMatrixChatRouter({
  service,
  limiter: (req, res, next) => next(),
  requireAllowedOrigin(req, res, next) {
    if (req.get('x-origin-ok') !== 'yes') return res.status(403).json({ error: 'forbidden' });
    return next();
  },
  requireAdmin(req, res, next) {
    if (req.get('x-admin') !== 'yes') return res.status(401).json({ error: 'unauthorized' });
    req.adminUser = { id: adminId, displayName: 'Alex Admin' };
    return next();
  },
  async listActiveProfiles() {
    return [
      { id: adminId, displayName: 'Alex Admin', role: 'owner', isActive: true },
      { id: contactId, displayName: 'Blair Manager', role: 'manager', isActive: true },
      { id: 'd0a80123-01ab-4cde-8f01-123456789abc', displayName: 'Inactive', isActive: false }
    ];
  },
  async findActiveProfile(id) {
    if (id !== contactId) return null;
    return { id: contactId, displayName: 'Blair Manager', role: 'manager', isActive: true };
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

function headers(extra = {}) {
  return { 'content-type': 'application/json', 'x-origin-ok': 'yes', 'x-admin': 'yes', ...extra };
}

test('Matrix session endpoint requires origin validation and an authenticated admin', async () => {
  const invalidOrigin = await fetch(`${apiBase}/api/admin/chat/session`, {
    method: 'POST',
    headers: headers({ 'x-origin-ok': 'no' }),
    body: '{}'
  });
  assert.equal(invalidOrigin.status, 403);

  const unauthorized = await fetch(`${apiBase}/api/admin/chat/session`, {
    method: 'POST',
    headers: headers({ 'x-admin': 'no' }),
    body: '{}'
  });
  assert.equal(unauthorized.status, 401);
});

test('Matrix session endpoint validates device IDs and disables caching', async () => {
  const invalid = await fetch(`${apiBase}/api/admin/chat/session`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ deviceId: 'invalid device id' })
  });
  assert.equal(invalid.status, 422);
  assert.equal(lastAdmin, null);

  const response = await fetch(`${apiBase}/api/admin/chat/session`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ deviceId: 'RAFA_DEVICE_01' })
  });
  const session = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(session.accessToken, 'scoped-user-token');
  assert.equal(session.adminAccessToken, undefined);
  assert.equal(lastAdmin.id, adminId);
  assert.equal(lastDeviceId, 'RAFA_DEVICE_01');
});

test('contact directory returns active colleagues only and excludes the signed-in employee', async () => {
  const response = await fetch(`${apiBase}/api/admin/chat/contacts?q=Blair`, {
    headers: { 'x-admin': 'yes' }
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(result.items, [{
    id: contactId,
    displayName: 'Blair Manager',
    role: 'manager'
  }]);

  const invalidQuery = await fetch(`${apiBase}/api/admin/chat/contacts?q=%25`, {
    headers: { 'x-admin': 'yes' }
  });
  assert.equal(invalidQuery.status, 422);
});

test('contact preparation only provisions another currently active employee', async () => {
  const invalidSelf = await fetch(`${apiBase}/api/admin/chat/contacts/${adminId}/prepare`, {
    method: 'POST',
    headers: headers(),
    body: '{}'
  });
  assert.equal(invalidSelf.status, 422);

  const unavailable = await fetch(
    `${apiBase}/api/admin/chat/contacts/d0a80123-01ab-4cde-8f01-123456789abc/prepare`,
    { method: 'POST', headers: headers(), body: '{}' }
  );
  assert.equal(unavailable.status, 404);

  const response = await fetch(`${apiBase}/api/admin/chat/contacts/${contactId}/prepare`, {
    method: 'POST',
    headers: headers(),
    body: '{}'
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.displayName, 'Blair Manager');
  assert.ok(result.userId.includes(contactId));
});

test('Matrix session endpoint returns only the service error code', async () => {
  nextError = new MatrixChatError('matrix_homeserver_unavailable', 503);
  const response = await fetch(`${apiBase}/api/admin/chat/session`, {
    method: 'POST',
    headers: headers(),
    body: '{}'
  });
  const result = await response.json();
  assert.equal(response.status, 503);
  assert.deepEqual(result, { error: 'matrix_homeserver_unavailable' });
  assert.equal(JSON.stringify(result).includes('server-admin-secret'), false);
});
