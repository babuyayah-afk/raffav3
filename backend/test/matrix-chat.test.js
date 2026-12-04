'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { createMatrixChatService, MatrixChatError } = require('../src/services/matrixChat');

const profileId = 'c0a80123-01ab-4cde-8f01-123456789abc';
const config = {
  NODE_ENV: 'test',
  MATRIX_HOMESERVER_URL: 'https://matrix.example.test',
  MATRIX_SERVER_NAME: 'matrix.example.test',
  MATRIX_ADMIN_ACCESS_TOKEN: 'server-admin-secret',
  MATRIX_ACCOUNT_PASSWORD_KEY: crypto.randomBytes(32).toString('base64')
};

function response(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); }
  };
}

test('Matrix chat remains explicitly disabled when no service configuration is present', async () => {
  const service = createMatrixChatService({
    env: {},
    logger: { error() {} },
    fetchImpl: async () => {
      throw new Error('must not call Matrix when disabled');
    }
  });

  assert.equal(service.isConfigured(), false);
  await assert.rejects(
    service.issueUserSession({ id: profileId }),
    (error) => error instanceof MatrixChatError &&
      error.code === 'chat_not_configured' &&
      error.status === 503
  );
});

test('Matrix configuration rejects incomplete, insecure, and weak-key settings', () => {
  assert.throws(() => createMatrixChatService({
    env: { MATRIX_HOMESERVER_URL: 'https://matrix.example.test' },
    logger: { error() {} }
  }), /configuration is incomplete/);

  assert.throws(() => createMatrixChatService({
    env: { ...config, MATRIX_HOMESERVER_URL: 'http://matrix.example.test' },
    logger: { error() {} }
  }), /secure origin/);

  assert.throws(() => createMatrixChatService({
    env: { ...config, MATRIX_ACCOUNT_PASSWORD_KEY: 'short' },
    logger: { error() {} }
  }), /random 32-byte key/);
});

test('Matrix session provisioning keeps the admin credential and account password server-side', async () => {
  const calls = [];
  const service = createMatrixChatService({
    env: config,
    logger: { error() {} },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'GET') return response(404);
      if (url.includes('/_synapse/admin/v2/users/')) return response(201);
      return response(200, {
        user_id: `@rafa_${crypto.createHash('sha256').update(profileId).digest('hex').slice(0, 32)}:matrix.example.test`,
        device_id: 'RAFA_DEVICE_01',
        access_token: 'employee-scoped-access-token'
      });
    }
  });

  const session = await service.issueUserSession({
    id: profileId,
    displayName: 'Alex Admin'
  }, 'RAFA_DEVICE_01');

  assert.equal(service.isConfigured(), true);
  assert.equal(session.homeserverUrl, 'https://matrix.example.test');
  assert.equal(session.userId, `@rafa_${crypto.createHash('sha256')
    .update(profileId).digest('hex').slice(0, 32)}:matrix.example.test`);
  assert.equal(session.deviceId, 'RAFA_DEVICE_01');
  assert.equal(session.displayName, 'Alex Admin');
  assert.equal(session.accessToken, 'employee-scoped-access-token');
  assert.equal(Object.hasOwn(session, 'password'), false);
  assert.equal(Object.hasOwn(session, 'adminAccessToken'), false);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer server-admin-secret');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer server-admin-secret');

  const createBody = JSON.parse(calls[1].options.body);
  assert.equal(createBody.admin, false);
  assert.equal(createBody.deactivated, false);
  assert.equal(createBody.external_ids[0].auth_provider, 'rafa-admin');
  assert.equal(createBody.external_ids[0].external_id, profileId);
  assert.ok(createBody.password);
  assert.equal(JSON.stringify(session).includes(createBody.password), false);
  assert.equal(calls[2].options.headers.Authorization, undefined);
  assert.equal(JSON.parse(calls[2].options.body).device_id, 'RAFA_DEVICE_01');
});

test('Matrix session refuses identity collisions and privileged accounts', async (context) => {
  await context.test('identity collision does not receive a login token', async () => {
    let loginAttempted = false;
    const service = createMatrixChatService({
      env: config,
      logger: { error() {} },
      fetchImpl: async (url) => {
        if (url.includes('/_synapse/admin/v2/users/')) {
          return response(200, { external_ids: [] });
        }
        loginAttempted = true;
        return response(200);
      }
    });

    await assert.rejects(
      service.issueUserSession({ id: profileId }),
      (error) => error.code === 'matrix_account_identity_conflict' && error.status === 409
    );
    assert.equal(loginAttempted, false);
  });

  await context.test('privileged account is not silently demoted or used', async () => {
    let updateAttempted = false;
    const service = createMatrixChatService({
      env: config,
      logger: { error() {} },
      fetchImpl: async (url, options) => {
        if (url.includes('/_synapse/admin/v2/users/')) {
          if (options.method === 'PUT') updateAttempted = true;
          return response(200, {
            admin: true,
            external_ids: [{
              auth_provider: 'rafa-admin',
              external_id: profileId
            }]
          });
        }
        return response(200);
      }
    });

    await assert.rejects(
      service.issueUserSession({ id: profileId }),
      (error) => error.code === 'matrix_account_unavailable' && error.status === 403
    );
    assert.equal(updateAttempted, false);
  });
});

test('Matrix session validates device IDs and rejects an unexpected login identity', async (context) => {
  await context.test('invalid device IDs never reach Synapse', async () => {
    let requestCount = 0;
    const service = createMatrixChatService({
      env: config,
      logger: { error() {} },
      fetchImpl: async () => {
        requestCount += 1;
        return response(200);
      }
    });

    await assert.rejects(
      service.issueUserSession({ id: profileId }, 'bad device id'),
      (error) => error.code === 'invalid_device_id' && error.status === 422
    );
    assert.equal(requestCount, 0);
  });

  await context.test('incorrect user ID from Synapse does not escape to the client', async () => {
    const service = createMatrixChatService({
      env: config,
      logger: { error() {} },
      fetchImpl: async (url, options) => {
        if (options.method === 'GET') return response(404);
        if (url.includes('/_synapse/admin/v2/users/')) return response(201);
        return response(200, {
          user_id: '@someone-else:matrix.example.test',
          device_id: 'RAFA_DEVICE_01',
          access_token: 'unexpected-token'
        });
      }
    });

    await assert.rejects(
      service.issueUserSession({ id: profileId }, 'RAFA_DEVICE_01'),
      (error) => error.code === 'matrix_login_response_invalid' && error.status === 502
    );
  });
});
