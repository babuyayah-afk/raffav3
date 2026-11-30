'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createDeliveryRouter } = require('../src/routes/deliveryRoutes');

const requestId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const accessToken = 'a'.repeat(64);
const order = {
  id: 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0',
  orderNumber: 'RFA-0000001',
  status: 'pending_payment',
  totalMinor: 12500,
  paymentExpiresAt: '2026-12-01T10:00:00Z'
};
const calls = [];
let beginError = null;
let latestAttemptStatus = null;
let providerError = null;

const repository = {
  async quoteDelivery() { return {}; },
  async createCheckoutOrder(checkout, id, tokenHash) {
    calls.push(['createCheckoutOrder', checkout, id, tokenHash]);
    return order;
  },
  async beginMpesaAttempt(...args) {
    calls.push(['beginMpesaAttempt', ...args]);
    if (beginError) throw beginError;
  },
  async failMpesaAttempt(...args) {
    calls.push(['failMpesaAttempt', ...args]);
    return true;
  },
  async recordMpesaAttempt(...args) {
    calls.push(['recordMpesaAttempt', ...args]);
  },
  async getCheckoutForPayment() {
    return { ...order, latestPaymentAttemptStatus: latestAttemptStatus };
  }
};

const mpesa = {
  isConfigured: true,
  normalizeKenyanPhone(value) {
    const digits = String(value).replace(/\D/g, '');
    if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
    if (/^254[17]\d{8}$/.test(digits)) return digits;
    throw new TypeError('Enter a valid Kenyan M-Pesa phone number.');
  },
  async initiateStkPush(input) {
    calls.push(['initiateStkPush', input]);
    if (providerError) throw providerError;
    return {
      checkoutRequestId: 'ws_CO_123',
      merchantRequestId: 'merchant_123',
      customerMessage: 'Approve the prompt.'
    };
  }
};

const app = express();
app.use(express.json());
app.use(createDeliveryRouter({
  repository,
  mpesa,
  limiters: {
    checkout: (req, res, next) => next(),
    paymentCallback: (req, res, next) => next(),
    admin: (req, res, next) => next()
  },
  requireAdmin(req, res, next) { return next(); },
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
  if (server) {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
  }
});

function checkoutBody(paymentPhone = '0712345678') {
  return {
    firstName: 'Ada',
    lastName: 'Buyer',
    customerEmail: '',
    customerPhone: '0712345678',
    paymentPhone,
    deliveryAddress: 'Nairobi',
    deliveryArea: 'CBD',
    deliveryCity: 'Nairobi',
    deliveryPostcode: '',
    deliveryNotes: '',
    deliveryZoneId: 'd0d80f1e-1e1f-4d01-a7e9-e146bf507ff0',
    deliveryMethod: 'standard',
    accessToken,
    items: [{ variantId: 'e0d80f1e-1e1f-4d01-a7e9-e146bf507ff0', quantity: 1 }]
  };
}

function postCheckout(body, path = '/api/public/checkout') {
  return fetch(`${apiBase}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-ID': requestId
    },
    body: JSON.stringify(body)
  });
}

test('checkout validates M-Pesa phone before creating an order', async () => {
  calls.length = 0;
  const response = await postCheckout(checkoutBody('1234567'));
  assert.equal(response.status, 422);
  assert.equal(calls.some(([name]) => name === 'createCheckoutOrder'), false);
});

test('checkout reserves an attempt before contacting Daraja', async () => {
  calls.length = 0;
  beginError = null;
  const response = await postCheckout(checkoutBody());
  assert.equal(response.status, 201);
  assert.deepEqual(calls.map(([name]) => name), [
    'createCheckoutOrder',
    'beginMpesaAttempt',
    'initiateStkPush',
    'recordMpesaAttempt'
  ]);
  assert.equal(calls[2][1].phone, '254712345678');
});

test('checkout conflict prevents a second Daraja prompt', async () => {
  calls.length = 0;
  beginError = { code: 'P0001', cause: { message: 'A payment attempt is already pending.' } };
  const response = await postCheckout(checkoutBody());
  assert.equal(response.status, 409);
  assert.equal(calls.some(([name]) => name === 'initiateStkPush'), false);
  beginError = null;
});

test('a definite Daraja rejection releases the attempt for a safe retry', async () => {
  calls.length = 0;
  providerError = Object.assign(new Error('Rejected'), { definitive: true });
  const response = await postCheckout(checkoutBody());
  assert.equal(response.status, 502);
  assert.equal(calls.some(([name]) => name === 'failMpesaAttempt'), true);
  providerError = null;
});

test('an uncertain Daraja response keeps its attempt reserved', async () => {
  calls.length = 0;
  providerError = Object.assign(new Error('Timed out'), { definitive: false });
  const response = await postCheckout(checkoutBody());
  assert.equal(response.status, 503);
  assert.equal(calls.some(([name]) => name === 'failMpesaAttempt'), false);
  providerError = null;
});

test('retry does not create another prompt while a previous attempt is pending', async () => {
  calls.length = 0;
  latestAttemptStatus = 'pending';
  const response = await postCheckout({
    orderNumber: order.orderNumber,
    accessToken,
    paymentPhone: '0712345678'
  }, '/api/public/checkout/payment');
  assert.equal(response.status, 409);
  assert.equal(calls.some(([name]) => name === 'initiateStkPush'), false);
  latestAttemptStatus = null;
});
