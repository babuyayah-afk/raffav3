'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseCheckout, parseDeliveryQuote } = require('../src/validators/deliveryValidator');

const zoneId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const variantId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const accessToken = 'a'.repeat(64);

test('delivery quote rejects duplicate variants and unsupported delivery methods', () => {
  const item = { variantId, quantity: 1 };
  assert.ok(parseDeliveryQuote({
    items: [item, item],
    zoneId,
    method: 'standard'
  }).errors);
  assert.ok(parseDeliveryQuote({
    items: [item],
    zoneId,
    method: 'same_day'
  }).errors);
});

test('checkout accepts a well-formed server-priced variant request', () => {
  const result = parseCheckout({
    firstName: 'Ada',
    lastName: 'Buyer',
    customerEmail: '',
    customerPhone: '0712345678',
    paymentPhone: '0712345678',
    deliveryAddress: 'Nairobi',
    deliveryArea: 'CBD',
    deliveryCity: 'Nairobi',
    deliveryPostcode: '',
    deliveryNotes: '',
    deliveryZoneId: zoneId,
    deliveryMethod: 'standard',
    accessToken,
    items: [{ variantId, quantity: 2 }]
  });
  assert.equal(result.errors, undefined);
  assert.equal(result.value.items[0].quantity, 2);
});
