'use strict';

const crypto = require('node:crypto');

const BASE_URLS = Object.freeze({
  sandbox: 'https://sandbox.safaricom.co.ke',
  production: 'https://api.safaricom.co.ke'
});

function readConfig(env = process.env) {
  const environment = (env.MPESA_DARAJA_ENV || 'sandbox').trim().toLowerCase();
  const callbackBaseUrl = (env.MPESA_DARAJA_CALLBACK_BASE_URL || '').trim().replace(/\/+$/, '');
  const callbackToken = (env.MPESA_DARAJA_CALLBACK_TOKEN || '').trim();
  const required = [
    'MPESA_DARAJA_CONSUMER_KEY',
    'MPESA_DARAJA_CONSUMER_SECRET',
    'MPESA_DARAJA_SHORTCODE',
    'MPESA_DARAJA_PASSKEY',
    'MPESA_DARAJA_CALLBACK_BASE_URL',
    'MPESA_DARAJA_CALLBACK_TOKEN'
  ];
  const missing = required.filter((key) => !(env[key] || '').trim());
  let validCallbackUrl = false;
  try {
    const url = new URL(callbackBaseUrl);
    validCallbackUrl = url.protocol === 'https:' && !url.username && !url.password &&
      !url.search && !url.hash;
  } catch {
    validCallbackUrl = false;
  }
  const callbackTokenValid = /^[A-Za-z0-9_-]{32,128}$/.test(callbackToken);
  const configured = missing.length === 0 &&
    Boolean(BASE_URLS[environment]) &&
    /^\d{5,6}$/.test((env.MPESA_DARAJA_SHORTCODE || '').trim()) &&
    validCallbackUrl &&
    callbackTokenValid;

  return {
    configured,
    missing,
    environment,
    baseUrl: BASE_URLS[environment] || '',
    consumerKey: (env.MPESA_DARAJA_CONSUMER_KEY || '').trim(),
    consumerSecret: (env.MPESA_DARAJA_CONSUMER_SECRET || '').trim(),
    shortcode: (env.MPESA_DARAJA_SHORTCODE || '').trim(),
    passkey: (env.MPESA_DARAJA_PASSKEY || '').trim(),
    callbackBaseUrl,
    callbackToken,
    transactionType: (env.MPESA_DARAJA_TRANSACTION_TYPE || 'CustomerPayBillOnline').trim()
  };
}

function normalizeKenyanPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  throw new TypeError('Enter a valid Kenyan M-Pesa phone number.');
}

function timestampInNairobi(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
}

function createDarajaMpesa({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => new Date(),
  timeoutMs = 15000
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('Daraja payment integration requires fetch support.');
  }
  const config = readConfig(env);
  let cachedToken = '';
  let tokenExpiresAt = 0;

  async function fetchJson(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { ...options, signal: controller.signal });
      let payload;
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      if (!response.ok) {
        const error = new Error('Daraja did not accept the payment request.');
        error.definitive = response.status < 500;
        error.providerStatus = response.status;
        throw error;
      }
      return payload;
    } catch (error) {
      if (error.definitive) throw error;
      if (error.name === 'AbortError') {
        const timeoutError = new Error('Daraja payment request timed out; its result is not yet known.');
        timeoutError.definitive = false;
        throw timeoutError;
      }
      error.definitive = false;
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function getAccessToken() {
    if (!config.configured) {
      const error = new Error('M-Pesa checkout is not configured on the server.');
      error.code = 'payment_not_configured';
      throw error;
    }
    if (cachedToken && tokenExpiresAt > Date.now() + 30000) return cachedToken;

    const credentials = Buffer.from(
      `${config.consumerKey}:${config.consumerSecret}`,
      'utf8'
    ).toString('base64');
    const payload = await fetchJson(
      `${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      { method: 'GET', headers: { Authorization: `Basic ${credentials}` } }
    );
    if (typeof payload.access_token !== 'string' || !payload.access_token ||
        !Number.isFinite(Number(payload.expires_in))) {
      throw new Error('Daraja returned an invalid access token response.');
    }
    cachedToken = payload.access_token;
    tokenExpiresAt = Date.now() + Math.max(0, Number(payload.expires_in) - 60) * 1000;
    return cachedToken;
  }

  function callbackUrl() {
    const url = new URL(
      `/api/public/payments/mpesa/callback/${encodeURIComponent(config.callbackToken)}`,
      config.callbackBaseUrl
    );
    return url.toString();
  }

  function password(timestamp) {
    return Buffer.from(
      `${config.shortcode}${config.passkey}${timestamp}`,
      'utf8'
    ).toString('base64');
  }

  async function initiateStkPush({ orderNumber, amountMinor, phone }) {
    if (!config.configured) {
      const error = new Error('M-Pesa checkout is not configured on the server.');
      error.code = 'payment_not_configured';
      throw error;
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor % 100 !== 0) {
      throw new TypeError('The M-Pesa amount must be a positive whole number of Kenyan shillings.');
    }
    const timestamp = timestampInNairobi(clock());
    const amount = amountMinor / 100;
    const token = await getAccessToken();
    const payload = await fetchJson(
      `${config.baseUrl}/mpesa/stkpush/v1/processrequest`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          BusinessShortCode: config.shortcode,
          Password: password(timestamp),
          Timestamp: timestamp,
          TransactionType: config.transactionType,
          Amount: amount,
          PartyA: normalizeKenyanPhone(phone),
          PartyB: config.shortcode,
          PhoneNumber: normalizeKenyanPhone(phone),
          CallBackURL: callbackUrl(),
          AccountReference: orderNumber,
          TransactionDesc: `RAFA apparel ${orderNumber}`.slice(0, 20)
        })
      }
    );
    if (payload.ResponseCode !== '0' ||
        typeof payload.CheckoutRequestID !== 'string' ||
        typeof payload.MerchantRequestID !== 'string') {
      const error = new Error(payload.CustomerMessage || 'Daraja could not start the M-Pesa prompt.');
      error.definitive = typeof payload.ResponseCode === 'string' &&
        payload.ResponseCode !== '0';
      error.providerCode = String(payload.ResponseCode || 'invalid_response');
      throw error;
    }
    return {
      checkoutRequestId: payload.CheckoutRequestID,
      merchantRequestId: payload.MerchantRequestID,
      customerMessage: typeof payload.CustomerMessage === 'string'
        ? payload.CustomerMessage.slice(0, 240)
        : 'Approve the M-Pesa prompt on your phone.'
    };
  }

  async function queryStkPush(checkoutRequestId) {
    if (!config.configured) {
      const error = new Error('M-Pesa checkout is not configured on the server.');
      error.code = 'payment_not_configured';
      throw error;
    }
    if (typeof checkoutRequestId !== 'string' || checkoutRequestId.length > 120) {
      throw new TypeError('A valid Daraja checkout request ID is required.');
    }
    const timestamp = timestampInNairobi(clock());
    const token = await getAccessToken();
    const payload = await fetchJson(
      `${config.baseUrl}/mpesa/stkpushquery/v1/query`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          BusinessShortCode: config.shortcode,
          Password: password(timestamp),
          Timestamp: timestamp,
          CheckoutRequestID: checkoutRequestId
        })
      }
    );
    return {
      resultCode: payload.ResultCode === undefined ? null : String(payload.ResultCode),
      resultDescription: String(payload.ResultDesc || payload.ResponseDescription || '').slice(0, 300)
    };
  }

  function validateCallbackToken(suppliedToken) {
    if (!config.configured || typeof suppliedToken !== 'string') return false;
    const expected = Buffer.from(config.callbackToken);
    const supplied = Buffer.from(suppliedToken);
    return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  }

  return Object.freeze({
    isConfigured: config.configured,
    missingConfiguration: [...config.missing],
    initiateStkPush,
    queryStkPush,
    normalizeKenyanPhone,
    validateCallbackToken
  });
}

module.exports = {
  createDarajaMpesa,
  normalizeKenyanPhone,
  readConfig,
  timestampInNairobi
};
