'use strict';

const crypto = require('node:crypto');

const ACCOUNT_AUTH_PROVIDER = 'rafa-admin';
const DEVICE_ID_PATTERN = /^[A-Za-z0-9._=-]{1,32}$/;
const REQUEST_TIMEOUT_MS = 10000;

class MatrixChatError extends Error {
  constructor(code, status = 502) {
    super(code);
    this.name = 'MatrixChatError';
    this.code = code;
    this.status = status;
  }
}

function readConfig(env = process.env) {
  const keys = [
    'MATRIX_HOMESERVER_URL',
    'MATRIX_SERVER_NAME',
    'MATRIX_ADMIN_ACCESS_TOKEN',
    'MATRIX_ACCOUNT_PASSWORD_KEY'
  ];
  const configuredValues = keys.map((key) => env[key] || '');
  if (configuredValues.every((value) => !value)) return null;
  if (configuredValues.some((value) => !value)) {
    throw new Error('Matrix chat configuration is incomplete.');
  }

  let homeserverUrl;
  try {
    homeserverUrl = new URL(env.MATRIX_HOMESERVER_URL);
  } catch {
    throw new Error('MATRIX_HOMESERVER_URL must be an absolute HTTPS URL.');
  }
  const allowLocalHttp = env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(homeserverUrl.hostname);
  if ((!allowLocalHttp && homeserverUrl.protocol !== 'https:') ||
      (allowLocalHttp && !['http:', 'https:'].includes(homeserverUrl.protocol)) ||
      homeserverUrl.username || homeserverUrl.password ||
      homeserverUrl.search || homeserverUrl.hash ||
      homeserverUrl.pathname !== '/') {
    throw new Error('MATRIX_HOMESERVER_URL must be a secure origin without credentials or a path.');
  }

  if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(env.MATRIX_SERVER_NAME)) {
    throw new Error('MATRIX_SERVER_NAME must be a Matrix server name.');
  }

  const passwordKey = Buffer.from(env.MATRIX_ACCOUNT_PASSWORD_KEY, 'base64');
  if (passwordKey.length !== 32 ||
      passwordKey.toString('base64') !== env.MATRIX_ACCOUNT_PASSWORD_KEY) {
    throw new Error('MATRIX_ACCOUNT_PASSWORD_KEY must be a base64-encoded random 32-byte key.');
  }

  return Object.freeze({
    homeserverUrl: homeserverUrl.origin,
    serverName: env.MATRIX_SERVER_NAME,
    adminAccessToken: env.MATRIX_ADMIN_ACCESS_TOKEN,
    passwordKey
  });
}

function createMatrixChatService({
  env = process.env,
  fetchImpl = globalThis.fetch,
  logger = console
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('Matrix chat requires fetch.');

  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    logger.error('Matrix chat configuration is invalid.', { message: error.message });
    throw error;
  }

  function isConfigured() {
    return Boolean(config);
  }

  function getIdentity(profileId) {
    if (!config) throw new MatrixChatError('chat_not_configured', 503);
    if (typeof profileId !== 'string' || !profileId.trim()) {
      throw new MatrixChatError('invalid_admin_identity', 401);
    }
    const localpart = `rafa_${crypto.createHash('sha256')
      .update(profileId)
      .digest('hex')
      .slice(0, 32)}`;
    return `@${localpart}:${config.serverName}`;
  }

  function deriveAccountPassword(profileId) {
    return crypto.createHmac('sha256', config.passwordKey)
      .update(`rafa-matrix-account:v1:${profileId}`)
      .digest('base64url');
  }

  async function request(path, {
    method = 'GET',
    token,
    body,
    allowedStatuses = []
  } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(`${config.homeserverUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal
      });
    } catch {
      throw new MatrixChatError('matrix_homeserver_unavailable', 503);
    } finally {
      clearTimeout(timeout);
    }

    let responseBody = {};
    const responseText = await response.text();
    if (responseText) {
      try {
        responseBody = JSON.parse(responseText);
      } catch {
        throw new MatrixChatError('matrix_invalid_response', 502);
      }
    }
    if (!response.ok && !allowedStatuses.includes(response.status)) {
      if (response.status === 401 || response.status === 403) {
        throw new MatrixChatError('matrix_service_credentials_rejected', 503);
      }
      throw new MatrixChatError('matrix_request_failed', 502);
    }
    return { status: response.status, body: responseBody };
  }

  function accountPath(userId) {
    return `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`;
  }

  function isOwnedAccount(account, profileId) {
    return Array.isArray(account?.external_ids) &&
      account.external_ids.some((item) =>
        item.auth_provider === ACCOUNT_AUTH_PROVIDER && item.external_id === profileId);
  }

  async function ensureAccount({ profileId, userId, displayName, password }) {
    const existing = await request(accountPath(userId), {
      token: config.adminAccessToken,
      allowedStatuses: [404]
    });

    if (existing.status === 404) {
      const created = await request(accountPath(userId), {
        method: 'PUT',
        token: config.adminAccessToken,
        body: {
          password,
          logout_devices: false,
          displayname: displayName,
          external_ids: [{
            auth_provider: ACCOUNT_AUTH_PROVIDER,
            external_id: profileId
          }],
          admin: false,
          deactivated: false
        },
        allowedStatuses: [200, 201]
      });
      if (created.status !== 200 && created.status !== 201) {
        throw new MatrixChatError('matrix_account_provision_failed', 502);
      }
      return;
    }

    if (!isOwnedAccount(existing.body, profileId)) {
      throw new MatrixChatError('matrix_account_identity_conflict', 409);
    }
    if (existing.body.admin || existing.body.deactivated ||
        existing.body.suspended || existing.body.locked) {
      throw new MatrixChatError('matrix_account_unavailable', 403);
    }

    await request(accountPath(userId), {
      method: 'PUT',
      token: config.adminAccessToken,
      body: {
        password,
        logout_devices: false,
        displayname: displayName
      },
      allowedStatuses: [200]
    });
  }

  async function provisionProfile(profile) {
    if (!config) throw new MatrixChatError('chat_not_configured', 503);
    if (!profile || profile.isActive !== true || typeof profile.id !== 'string') {
      throw new MatrixChatError('chat_contact_unavailable', 404);
    }

    const userId = getIdentity(profile.id);
    const displayName = typeof profile.displayName === 'string' &&
      profile.displayName.trim()
      ? profile.displayName.trim().slice(0, 80)
      : 'RAFA team member';
    await ensureAccount({
      profileId: profile.id,
      userId,
      displayName,
      password: deriveAccountPassword(profile.id)
    });
    return { userId, displayName };
  }

  async function issueUserSession(adminUser, requestedDeviceId) {
    if (!config) throw new MatrixChatError('chat_not_configured', 503);
    if (requestedDeviceId !== undefined &&
        (typeof requestedDeviceId !== 'string' ||
         !DEVICE_ID_PATTERN.test(requestedDeviceId))) {
      throw new MatrixChatError('invalid_device_id', 422);
    }

    const profileId = adminUser?.id;
    const userId = getIdentity(profileId);
    const deviceId = requestedDeviceId ||
      `RAFA_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const displayName = typeof adminUser.displayName === 'string' &&
      adminUser.displayName.trim()
      ? adminUser.displayName.trim().slice(0, 80)
      : 'RAFA team member';
    const password = deriveAccountPassword(profileId);

    await ensureAccount({ profileId, userId, displayName, password });

    const login = await request('/_matrix/client/v3/login', {
      method: 'POST',
      body: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: userId },
        password,
        device_id: deviceId,
        initial_device_display_name: 'RAFA Admin web'
      }
    });
    if (login.body.user_id !== userId ||
        typeof login.body.access_token !== 'string' ||
        !login.body.access_token ||
        typeof login.body.device_id !== 'string' ||
        !login.body.device_id) {
      throw new MatrixChatError('matrix_login_response_invalid', 502);
    }

    return {
      homeserverUrl: config.homeserverUrl,
      userId,
      deviceId: login.body.device_id,
      displayName,
      accessToken: login.body.access_token
    };
  }

  return Object.freeze({
    isConfigured,
    getUserId: getIdentity,
    issueUserSession,
    provisionProfile
  });
}

module.exports = { createMatrixChatService, MatrixChatError };
