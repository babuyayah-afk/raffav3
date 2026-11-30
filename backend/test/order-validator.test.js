'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  parseOrderListQuery,
  parseManualOrder,
  parseOrderAction,
  parseReturn,
  parseReturnDecision
} = require('../src/validators/orderValidator');

const variantId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const itemId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';

test('order filters apply bounded defaults and reject unsupported statuses', () => {
  assert.deepEqual(parseOrderListQuery({ status: 'paid', page: '2' }).value, {
    status: 'paid',
    q: '',
    page: 2,
    limit: 50
  });
  assert.ok(parseOrderListQuery({ status: 'unpaid' }).errors);
  assert.ok(parseOrderListQuery({ limit: '1000' }).errors);
});

test('manual order validation accepts variant quantities but never client prices', () => {
  const order = {
    customerName: 'Ada Buyer',
    customerPhone: '+254 700 123 456',
    customerEmail: '',
    deliveryAddress: 'Nairobi',
    items: [{ variantId, quantity: 2 }]
  };
  assert.equal(parseManualOrder(order).value.items[0].quantity, 2);
  assert.ok(parseManualOrder({ ...order, price: 1 }).errors);
  assert.ok(parseManualOrder({
    ...order,
    items: [{ variantId, quantity: 1 }, { variantId, quantity: 2 }]
  }).errors);
  assert.ok(parseManualOrder({ ...order, customerPhone: 'invalid' }).errors);
});

test('order actions require evidence for manual payment, shipment, and cancellation', () => {
  assert.ok(parseOrderAction({ action: 'confirm_payment' }).errors);
  assert.ok(parseOrderAction({
    action: 'confirm_payment',
    reference: 'MPESA-1',
    note: 'Verified in statement'
  }).value);
  assert.ok(parseOrderAction({ action: 'ship' }).errors);
  assert.ok(parseOrderAction({ action: 'cancel' }).errors);
});

test('return requests and decisions require bounded reasons and unique valid items', () => {
  const result = parseReturn({
    reason: 'Wrong size',
    items: [{ orderItemId: itemId, quantity: 1 }]
  });
  assert.equal(result.value.items[0].orderItemId, itemId);
  assert.ok(parseReturn({
    reason: 'Wrong size',
    items: [
      { orderItemId: itemId, quantity: 1 },
      { orderItemId: itemId, quantity: 1 }
    ]
  }).errors);
  assert.ok(parseReturnDecision({ decision: 'approve', decisionNote: 'Inspected' }).value);
  assert.ok(parseReturnDecision({ decision: 'reject', decisionNote: '' }).errors);
});
