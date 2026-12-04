'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { configureSecurity } = require('../src/security');

const app = express();
configureSecurity(
  app,
  ['https://admin.example.test'],
  'https://rafa-project.supabase.co',
  'https://MATRIX.example.test/'
);
app.get('/public', (req, res) => res.sendStatus(204));
app.get('/admin/index.html', (req, res) => res.sendStatus(204));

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

test('Matrix WASM and homeserver CSP allowances are limited to admin paths', async () => {
  const publicResponse = await fetch(`${apiBase}/public`);
  const publicPolicy = publicResponse.headers.get('content-security-policy');
  assert.equal(publicResponse.status, 204);
  assert.equal(publicPolicy.includes('wasm-unsafe-eval'), false);
  assert.equal(publicPolicy.includes('matrix.example.test'), false);

  const adminResponse = await fetch(`${apiBase}/admin/index.html`);
  const adminPolicy = adminResponse.headers.get('content-security-policy');
  assert.equal(adminResponse.status, 204);
  assert.equal(adminPolicy.includes(','), false);
  assert.match(adminPolicy, /script-src[^;]*'wasm-unsafe-eval'/);
  assert.match(adminPolicy, /connect-src 'self' https:\/\/matrix\.example\.test/);
  assert.match(adminPolicy, /img-src[^;]*rafa-project\.supabase\.co/);
  assert.match(adminPolicy, /media-src[^;]*rafa-project\.supabase\.co/);
  assert.doesNotMatch(adminPolicy, /storage\.googleapis\.com/);
});
