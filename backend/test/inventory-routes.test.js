'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createInventoryRouter } = require('../src/routes/inventoryRoutes');

const actorId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const variantId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const requestId = 'd0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const calls = [];
const inventory = {
  items: [{ variant_id: variantId, sku: 'JKT-BLK-M', quantity_on_hand: 8 }],
  meta: { page: 1, limit: 50, total: 1, pages: 1 },
  summary: { variants: 1, lowStock: 0, outOfStock: 0 }
};
const repository = {
  async listInventory(id, query) {
    calls.push(['listInventory', id, query]);
    return inventory;
  },
  async listMovements(id) {
    calls.push(['listMovements', id]);
    return [{ id: requestId, quantity_delta: 8 }];
  },
  async recordMovement(id, movement, request) {
    calls.push(['recordMovement', id, movement, request]);
    return { quantityOnHand: 10, movement: { quantity_delta: 2 } };
  },
  async setReorderThreshold(id, variant, threshold, request) {
    calls.push(['setReorderThreshold', id, variant, threshold, request]);
    return { variantId: variant, reorderThreshold: threshold };
  },
  async reconcile(id, variant, counted, note, request) {
    calls.push(['reconcile', id, variant, counted, note, request]);
    return { variantId: variant, quantityOnHand: counted, difference: 0 };
  },
  async previewBulkAdjustments(id, rows) {
    calls.push(['previewBulkAdjustments', id, rows]);
    return {
      items: rows.map((row) => ({ ...row, valid: true })),
      valid: true,
      validCount: rows.length,
      errorCount: 0,
      total: rows.length
    };
  },
  async applyBulkAdjustments(id, rows, request) {
    calls.push(['applyBulkAdjustments', id, rows, request]);
    return { requestId: request, applied: rows.length, replayed: false };
  },
  async listActiveAlerts(id) {
    calls.push(['listActiveAlerts', id]);
    return [{ id: requestId, sku: 'JKT-BLK-M' }];
  }
};

const app = express();
app.use(express.json());
app.use(createInventoryRouter({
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

test('inventory reads require inventory-read permission and validate filters', async () => {
  calls.length = 0;
  assert.equal((await fetch(`${apiBase}/api/admin/inventory`)).status, 401);
  assert.equal((await fetch(`${apiBase}/api/admin/inventory`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.products.read' }
  })).status, 403);
  assert.equal(calls.length, 0);

  const allowed = await fetch(`${apiBase}/api/admin/inventory?availability=low_stock`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.inventory.read' }
  });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).items[0].quantity_on_hand, 8);
  assert.deepEqual(calls.at(-1), [
    'listInventory',
    actorId,
    { q: '', availability: 'low_stock', page: 1, limit: 50 }
  ]);
  assert.equal((await fetch(`${apiBase}/api/admin/inventory?availability=unknown`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.inventory.read' }
  })).status, 422);
});

test('movement creation requires inventory-write permission and validates signed deltas', async () => {
  calls.length = 0;
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.inventory.write',
    'x-request-id': requestId
  };
  const body = {
    variantId,
    movementType: 'received',
    quantityDelta: 2,
    note: 'Supplier delivery'
  };
  const denied = await fetch(`${apiBase}/api/admin/inventory/movements`, {
    method: 'POST',
    headers: { ...headers, 'x-permissions': 'apparel.inventory.read' },
    body: JSON.stringify(body)
  });
  assert.equal(denied.status, 403);

  const invalid = await fetch(`${apiBase}/api/admin/inventory/movements`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, quantityDelta: -2 })
  });
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 0);

  const created = await fetch(`${apiBase}/api/admin/inventory/movements`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  assert.equal(created.status, 201);
  assert.deepEqual(calls.at(-1), ['recordMovement', actorId, body, requestId]);
});

test('threshold, reconciliation, and movement-history routes validate variant IDs', async () => {
  calls.length = 0;
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.inventory.read,apparel.inventory.write'
  };
  assert.equal((await fetch(`${apiBase}/api/admin/inventory/variants/not-a-uuid/movements`, {
    headers
  })).status, 422);

  const threshold = await fetch(
    `${apiBase}/api/admin/inventory/variants/${variantId}/reorder-threshold`,
    { method: 'PUT', headers, body: JSON.stringify({ reorderThreshold: 4 }) }
  );
  assert.equal(threshold.status, 200);
  assert.deepEqual(calls.at(-1), ['setReorderThreshold', actorId, variantId, 4, null]);

  const reconciliation = await fetch(
    `${apiBase}/api/admin/inventory/variants/${variantId}/reconcile`,
    { method: 'POST', headers, body: JSON.stringify({ countedQuantity: 8, note: 'Cycle count' }) }
  );
  assert.equal(reconciliation.status, 200);
  assert.deepEqual(calls.at(-1), [
    'reconcile', actorId, variantId, 8, 'Cycle count', null
  ]);

  const movements = await fetch(
    `${apiBase}/api/admin/inventory/variants/${variantId}/movements`,
    { headers }
  );
  assert.equal(movements.status, 200);
  assert.equal((await movements.json()).items.length, 1);
});

test('insufficient stock conflicts are surfaced without success-shaped fallbacks', async () => {
  repository.recordMovement = async () => {
    const error = new Error('RPC failed');
    error.code = 'P0001';
    error.cause = { message: 'The movement would reduce stock below zero.' };
    throw error;
  };
  const response = await fetch(`${apiBase}/api/admin/inventory/movements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-admin': 'yes',
      'x-permissions': 'apparel.inventory.write'
    },
    body: JSON.stringify({
      variantId,
      movementType: 'sold',
      quantityDelta: -30,
      note: 'Manual sale'
    })
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).message, 'The movement would reduce stock below zero.');
});

test('bulk adjustment preview and apply require write access, valid CSV, and an idempotency key', async () => {
  calls.length = 0;
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.inventory.write'
  };
  const csv = 'sku,quantity_delta,note\nJKT-BLK-M,3,Stock count\n';
  const denied = await fetch(`${apiBase}/api/admin/inventory/bulk-adjustments/preview`, {
    method: 'POST',
    headers: { ...headers, 'x-permissions': 'apparel.inventory.read' },
    body: JSON.stringify({ csv })
  });
  assert.equal(denied.status, 403);

  const malformed = await fetch(`${apiBase}/api/admin/inventory/bulk-adjustments/preview`, {
    method: 'POST', headers, body: JSON.stringify({ csv: 'bad header\n' })
  });
  assert.equal(malformed.status, 422);
  assert.equal(calls.length, 0);

  const preview = await fetch(`${apiBase}/api/admin/inventory/bulk-adjustments/preview`, {
    method: 'POST', headers, body: JSON.stringify({ csv })
  });
  assert.equal(preview.status, 200);
  assert.deepEqual(calls.at(-1), [
    'previewBulkAdjustments',
    actorId,
    [{ line: 2, sku: 'JKT-BLK-M', quantityDelta: 3, note: 'Stock count' }]
  ]);

  const missingRequestId = await fetch(`${apiBase}/api/admin/inventory/bulk-adjustments`, {
    method: 'POST', headers, body: JSON.stringify({ csv })
  });
  assert.equal(missingRequestId.status, 422);

  const applied = await fetch(`${apiBase}/api/admin/inventory/bulk-adjustments`, {
    method: 'POST',
    headers: { ...headers, 'x-request-id': requestId },
    body: JSON.stringify({ csv })
  });
  assert.equal(applied.status, 201);
  assert.equal((await applied.json()).applied, 1);
  assert.deepEqual(calls.at(-1), [
    'applyBulkAdjustments',
    actorId,
    [{ line: 2, sku: 'JKT-BLK-M', quantityDelta: 3, note: 'Stock count' }],
    requestId
  ]);
});

test('active inventory alerts require inventory-read permission', async () => {
  calls.length = 0;
  const denied = await fetch(`${apiBase}/api/admin/inventory/alerts`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.inventory.write' }
  });
  assert.equal(denied.status, 403);

  const allowed = await fetch(`${apiBase}/api/admin/inventory/alerts`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.inventory.read' }
  });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).items[0].sku, 'JKT-BLK-M');
});
