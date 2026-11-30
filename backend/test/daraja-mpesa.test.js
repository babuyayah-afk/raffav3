'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDarajaMpesa } = require('../src/services/darajaMpesa');

const env = {
  MPESA_DARAJA_ENV: 'sandbox',
  MPESA_DARAJA_CONSUMER_KEY: 'test-key',
  MPESA_DARAJA_CONSUMER_SECRET: 'test-secret',
  MPESA_DARAJA_SHORTCODE: '123456',
  MPESA_DARAJA_PASSKEY: 'test-passkey',
  MPESA_DARAJA_CALLBACK_BASE_URL: 'https://example.test',
  MPESA_DARAJA_CALLBACK_TOKEN: 'a'.repeat(40)
};

function response(status, payload = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return payload; }
  };
}

test('Daraja distinguishes definite rejection from an uncertain server failure', async () => {
  for (const [status, definitive] of [[400, true], [503, false]]) {
    const mpesa = createDarajaMpesa({
      env,
      fetchImpl: async () => response(status)
    });
    await assert.rejects(
      mpesa.initiateStkPush({
        orderNumber: 'RFA-0000001',
        amountMinor: 10000,
        phone: '254712345678'
      }),
      (error) => error.definitive === definitive
    );
  }
});

test('Daraja leaves malformed success responses uncertain', async () => {
  const mpesa = createDarajaMpesa({
    env,
    fetchImpl: async (url) => url.includes('/oauth/')
      ? response(200, { access_token: 'token', expires_in: 3600 })
      : response(200, { ResponseCode: '0' })
  });
  await assert.rejects(
    mpesa.initiateStkPush({
      orderNumber: 'RFA-0000001',
      amountMinor: 10000,
      phone: '254712345678'
    }),
    (error) => error.definitive === false
  );
});
