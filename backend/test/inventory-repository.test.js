'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createInventoryRepository } = require('../src/repositories/inventoryRepository');

function rpcRepository(handler) {
  const calls = [];
  const repository = createInventoryRepository({
    from() {
      throw new Error('A table query was not expected.');
    },
    async rpc(name, args) {
      calls.push([name, args]);
      return handler(name, args);
    }
  });
  return { repository, calls };
}

test('inventory list passes actor and bounded filter inputs to the permission-checked RPC', async () => {
  const data = {
    items: [],
    meta: { page: 1, limit: 50, total: 0, pages: 0 },
    summary: { variants: 0, lowStock: 0, outOfStock: 0 }
  };
  const { repository, calls } = rpcRepository(async () => ({ data, error: null }));
  assert.deepEqual(await repository.listInventory('actor-id', {
    q: 'jacket',
    availability: 'low_stock',
    page: 2,
    limit: 25
  }), data);
  assert.deepEqual(calls[0], [
    'list_admin_apparel_inventory',
    {
      p_actor_user_id: 'actor-id',
      p_search: 'jacket',
      p_availability: 'low_stock',
      p_page: 2,
      p_limit: 25
    }
  ]);
});

test('inventory writes pass permission actor and request IDs to audited RPCs', async () => {
  const { repository, calls } = rpcRepository(async () => ({
    data: { quantityOnHand: 4 },
    error: null
  }));
  const movement = {
    variantId: 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0',
    movementType: 'received',
    quantityDelta: 4,
    note: 'Supplier delivery'
  };
  await repository.recordMovement('actor-id', movement, 'request-id');
  await repository.setReorderThreshold('actor-id', movement.variantId, 3, 'request-id');
  await repository.reconcile('actor-id', movement.variantId, 4, 'Cycle count', 'request-id');

  assert.deepEqual(calls.map(([name]) => name), [
    'record_admin_apparel_inventory_movement',
    'set_admin_apparel_reorder_threshold',
    'reconcile_admin_apparel_inventory'
  ]);
  assert.equal(calls[0][1].p_quantity_delta, 4);
  assert.equal(calls[1][1].p_reorder_threshold, 3);
  assert.equal(calls[2][1].p_counted_quantity, 4);
  assert.equal(calls.every(([, args]) => args.p_actor_user_id === 'actor-id'), true);
  assert.equal(calls.every(([, args]) => args.p_request_id === 'request-id'), true);
});

test('inventory repository surfaces RPC errors and rejects malformed list responses', async () => {
  const malformed = rpcRepository(async () => ({ data: [], error: null }));
  await assert.rejects(
    malformed.repository.listInventory('actor-id', {
      q: '', availability: 'all', page: 1, limit: 50
    }),
    /invalid result/
  );

  const failed = rpcRepository(async () => ({
    data: null,
    error: { code: '42883', message: 'function not found' }
  }));
  await assert.rejects(
    failed.repository.recordMovement('actor-id', {}, null),
    /record apparel inventory movement failed/
  );
});

test('bulk inventory and alert methods call their database RPCs and reject invalid alert data', async () => {
  const { repository, calls } = rpcRepository(async (name) => {
    if (name === 'list_admin_apparel_inventory_alerts') {
      return { data: { items: [{ id: 'alert-id' }] }, error: null };
    }
    if (name === 'list_pending_apparel_inventory_alert_emails') {
      return { data: [], error: null };
    }
    return { data: { valid: true, applied: 1 }, error: null };
  });
  const rows = [{ line: 2, sku: 'JKT-BLK-M', quantityDelta: 1, note: 'Count' }];
  const preview = await repository.previewBulkAdjustments('actor-id', rows);
  const applied = await repository.applyBulkAdjustments('actor-id', rows, 'request-id');
  const alerts = await repository.listActiveAlerts('actor-id');
  await repository.refreshAlerts();
  const pending = await repository.listPendingAlertEmails();
  await repository.markAlertEmailSent('alert-id');
  await repository.retryAlertEmail('alert-id', 'temporary failure', '2026-01-01T00:00:00Z');

  assert.equal(preview.valid, true);
  assert.equal(applied.applied, 1);
  assert.deepEqual(alerts, [{ id: 'alert-id' }]);
  assert.deepEqual(pending, []);
  assert.deepEqual(calls.map(([name]) => name), [
    'preview_admin_apparel_inventory_adjustments',
    'record_admin_apparel_inventory_bulk_adjustments',
    'list_admin_apparel_inventory_alerts',
    'refresh_admin_apparel_inventory_alerts',
    'list_pending_apparel_inventory_alert_emails',
    'mark_apparel_inventory_alert_email_sent',
    'retry_apparel_inventory_alert_email'
  ]);
  assert.equal(calls[1][1].p_request_id, 'request-id');

  const malformed = rpcRepository(async () => ({ data: null, error: null }));
  await assert.rejects(malformed.repository.listPendingAlertEmails(), /invalid result/);
});
