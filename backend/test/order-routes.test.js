'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createOrderRouter } = require('../src/routes/orderRoutes');

const actorId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const orderId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const returnId = 'a0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const variantId = 'd0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const calls = [];
let repositoryError = null;
const orderResult = { order: { id: orderId }, items: [], events: [], returns: [] };
const repository = {
  async listOptions(actor) {
    calls.push(['listOptions', actor]);
    return { items: [] };
  },
  async listOrders(actor, query) {
    calls.push(['listOrders', actor, query]);
    return { items: [], meta: { page: query.page, total: 0, pages: 0 } };
  },
  async getOrder(actor, id) {
    calls.push(['getOrder', actor, id]);
    if (repositoryError) throw repositoryError;
    return orderResult;
  },
  async createOrder(actor, order, requestId) {
    calls.push(['createOrder', actor, order, requestId]);
    if (repositoryError) throw repositoryError;
    return orderResult;
  },
  async transitionOrder(actor, id, action, requestId) {
    calls.push(['transitionOrder', actor, id, action, requestId]);
    if (repositoryError) throw repositoryError;
    return orderResult;
  },
  async createReturn(actor, id, body, requestId) {
    calls.push(['createReturn', actor, id, body, requestId]);
    if (repositoryError) throw repositoryError;
    return orderResult;
  },
  async reviewReturn(actor, id, decision, requestId) {
    calls.push(['reviewReturn', actor, id, decision, requestId]);
    if (repositoryError) throw repositoryError;
    return orderResult;
  }
};

const app = express();
app.use(express.json());
app.use(createOrderRouter({
  repository,
  limiters: { admin: (req, res, next) => next() },
  requireAdmin(req, res, next) {
    if (req.get('x-admin') !== 'yes') return res.status(401).json({ error: 'unauthorized' });
    req.adminUser = {
      id: actorId,
      permissions: (req.get('x-permissions') || '').split(',').filter(Boolean)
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

test('order reads require authentication and order-read permission', async () => {
  calls.length = 0;
  assert.equal((await fetch(`${apiBase}/api/admin/orders`)).status, 401);
  assert.equal((await fetch(`${apiBase}/api/admin/orders`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.inventory.read' }
  })).status, 403);
  const allowed = await fetch(`${apiBase}/api/admin/orders?q=RFA&page=2`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.orders.read' }
  });
  assert.equal(allowed.status, 200);
  assert.equal(calls.at(-1)[0], 'listOrders');
  assert.equal(calls.at(-1)[2].page, 2);
});

test('order creation requires write permission and rejects duplicate variants', async () => {
  calls.length = 0;
  const body = {
    customerName: 'Ada Buyer',
    customerPhone: '+254 700 123 456',
    deliveryAddress: 'Nairobi',
    items: [{ variantId, quantity: 1 }]
  };
  const denied = await fetch(`${apiBase}/api/admin/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.read' },
    body: JSON.stringify(body)
  });
  assert.equal(denied.status, 403);

  const invalid = await fetch(`${apiBase}/api/admin/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.write' },
    body: JSON.stringify({ ...body, items: [body.items[0], body.items[0]] })
  });
  assert.equal(invalid.status, 422);
  assert.equal(calls.filter(([name]) => name === 'createOrder').length, 0);

  const created = await fetch(`${apiBase}/api/admin/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-admin': 'yes',
      'x-permissions': 'apparel.orders.write',
      'x-request-id': 'e0d80f1e-1e1f-4d01-a7e9-e146bf507ff0'
    },
    body: JSON.stringify(body)
  });
  assert.equal(created.status, 201);
  assert.equal(calls.at(-1)[1], actorId);
  assert.equal(calls.at(-1)[3], 'e0d80f1e-1e1f-4d01-a7e9-e146bf507ff0');
});

test('order actions and returns validate permissions and preserve conflict responses', async () => {
  calls.length = 0;
  const denied = await fetch(`${apiBase}/api/admin/orders/${orderId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.read' },
    body: JSON.stringify({ action: 'confirm_payment' })
  });
  assert.equal(denied.status, 403);

  const missingEvidence = await fetch(`${apiBase}/api/admin/orders/${orderId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.write' },
    body: JSON.stringify({ action: 'confirm_payment' })
  });
  assert.equal(missingEvidence.status, 422);

  const returnDenied = await fetch(`${apiBase}/api/admin/orders/${orderId}/returns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.write' },
    body: JSON.stringify({ reason: 'Wrong size', items: [{ orderItemId: returnId, quantity: 1 }] })
  });
  assert.equal(returnDenied.status, 403);

  repositoryError = { code: 'P0001', cause: { message: 'Insufficient available stock.' } };
  const conflict = await fetch(`${apiBase}/api/admin/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin': 'yes', 'x-permissions': 'apparel.orders.write' },
    body: JSON.stringify({
      customerName: 'Ada Buyer',
      customerPhone: '+254 700 123 456',
      deliveryAddress: 'Nairobi',
      items: [{ variantId, quantity: 1 }]
    })
  });
  repositoryError = null;
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).message, 'Insufficient available stock.');

  const malformedId = await fetch(`${apiBase}/api/admin/orders/not-a-uuid`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.orders.read' }
  });
  assert.equal(malformedId.status, 422);
});

test('authorized staff can confirm payments and manage return decisions', async () => {
  calls.length = 0;
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.orders.write,apparel.returns.manage'
  };
  const payment = await fetch(`${apiBase}/api/admin/orders/${orderId}/status`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      action: 'confirm_payment',
      reference: 'MPESA-TEST-1',
      note: 'Verified against statement'
    })
  });
  assert.equal(payment.status, 200);
  assert.equal(calls.at(-1)[0], 'transitionOrder');
  assert.equal(calls.at(-1)[3].action, 'confirm_payment');

  const createdReturn = await fetch(`${apiBase}/api/admin/orders/${orderId}/returns`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      reason: 'Wrong size',
      items: [{ orderItemId: returnId, quantity: 1 }]
    })
  });
  assert.equal(createdReturn.status, 201);
  assert.equal(calls.at(-1)[0], 'createReturn');

  const reviewed = await fetch(`${apiBase}/api/admin/returns/${returnId}/review`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ decision: 'approve', decisionNote: 'Received and inspected' })
  });
  assert.equal(reviewed.status, 200);
  assert.equal(calls.at(-1)[0], 'reviewReturn');
  assert.equal(calls.at(-1)[3].decision, 'approve');
});
