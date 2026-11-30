'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createOrderRepository } = require('../src/repositories/orderRepository');

test('order repository sends permission actor and server-validated values to RPCs', async () => {
  const calls = [];
  const client = {
    async rpc(name, parameters) {
      calls.push([name, parameters]);
      if (name === 'list_admin_apparel_order_options') return { data: { items: [] }, error: null };
      if (name === 'list_admin_apparel_orders') return { data: { items: [], meta: {} }, error: null };
      if (name === 'get_admin_apparel_order') return { data: { order: { id: parameters.p_order_id } }, error: null };
      return { data: { order: { id: parameters.p_order_id || 'created' } }, error: null };
    }
  };
  const repository = createOrderRepository(client);
  const actorId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
  const orderId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
  await repository.listOptions(actorId);
  await repository.listOrders(actorId, { status: 'paid', q: 'RFA', page: 2, limit: 20 });
  await repository.getOrder(actorId, orderId);
  await repository.createOrder(actorId, { items: [] }, 'request');
  await repository.transitionOrder(actorId, orderId, {
    action: 'ship',
    note: '',
    reference: 'TRACK-1'
  }, 'ship-request');
  await repository.createReturn(actorId, orderId, { reason: 'Size', items: [] }, 'return-request');
  await repository.reviewReturn(actorId, orderId, {
    decision: 'approve',
    decisionNote: 'Inspected'
  }, 'review-request');

  assert.deepEqual(calls.map(([name]) => name), [
    'list_admin_apparel_order_options',
    'list_admin_apparel_orders',
    'get_admin_apparel_order',
    'create_admin_apparel_order',
    'transition_admin_apparel_order',
    'create_admin_apparel_return',
    'review_admin_apparel_return'
  ]);
  assert.equal(calls[3][1].p_actor_user_id, actorId);
  assert.equal(calls[3][1].p_request_id, 'request');
  assert.equal(calls[4][1].p_action, 'ship');
  assert.equal(calls[5][1].p_return.reason, 'Size');
  assert.equal(calls[6][1].p_decision, 'approve');
});

test('order repository propagates database failures and rejects malformed list results', async () => {
  const repository = createOrderRepository({
    async rpc(name) {
      if (name === 'list_admin_apparel_orders') {
        return { data: { items: [] }, error: null };
      }
      return { data: null, error: { code: 'P0001', message: 'Stock unavailable.' } };
    }
  });
  await assert.rejects(() => repository.listOptions('actor'), /P0001|Stock unavailable/);
  await assert.rejects(() => repository.listOrders('actor', {
    status: 'all', q: '', page: 1, limit: 50
  }), /invalid result/);
});
