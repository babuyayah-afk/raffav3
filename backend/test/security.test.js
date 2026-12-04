'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const { configureSecurity } = require('../src/security');

async function getContentSecurityPolicy(supabaseUrl) {
  const app = express();
  configureSecurity(app, [], supabaseUrl);
  app.get('/health', (req, res) => res.sendStatus(204));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address();
    return await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/health`, (response) => {
        response.resume();
        response.on('end', () => resolve(response.headers['content-security-policy']));
      }).on('error', reject);
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('Content Security Policy permits media from the configured Supabase project only', async () => {
  const policy = await getContentSecurityPolicy('https://project-ref.supabase.co');

  assert.match(policy, /img-src 'self' data: https:\/\/project-ref\.supabase\.co/);
  assert.match(policy, /media-src 'self' https:\/\/project-ref\.supabase\.co/);
  assert.match(policy, /frame-src 'self' https:\/\/project-ref\.supabase\.co/);
  assert.doesNotMatch(policy, /evil\.example/);
});

test('Content Security Policy ignores untrusted storage URLs', async () => {
  const policy = await getContentSecurityPolicy('https://evil.example');

  assert.match(policy, /img-src 'self' data:/);
  assert.doesNotMatch(policy, /evil\.example/);
});

