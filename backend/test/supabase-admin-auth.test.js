'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const express = require('express');
const { after, before, test } = require('node:test');

process.env.RAFA_AUTH_ENCRYPTION_KEY = Buffer.alloc(32, 29).toString('base64');

const { createTotpCode } = require('../src/adminAuth');
const { createSupabaseAdminAuth } = require('../src/services/supabaseAdminAuth');

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE supabase_admin_sessions (
    session_hash TEXT PRIMARY KEY,
    session_ref TEXT UNIQUE,
    user_id TEXT NOT NULL,
    auth_state TEXT NOT NULL,
    tokens_enc TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_activity_at TEXT,
    expires_at TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT 'Unknown',
    browser TEXT NOT NULL DEFAULT 'Unknown',
    operating_system TEXT NOT NULL DEFAULT 'Unknown',
    persistent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE supabase_admin_session_history (
    session_ref TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_activity_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    status TEXT NOT NULL,
    ended_by_user_id TEXT,
    device TEXT NOT NULL,
    browser TEXT NOT NULL,
    operating_system TEXT NOT NULL,
    persistent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE admin_security_policies (
    policy_id INTEGER PRIMARY KEY,
    inactivity_timeout_minutes INTEGER NOT NULL,
    maximum_session_lifetime_hours INTEGER NOT NULL,
    session_history_retention_days INTEGER NOT NULL,
    persistent_login_enabled INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by_user_id TEXT
  );
  INSERT INTO admin_security_policies
    (policy_id, inactivity_timeout_minutes, maximum_session_lifetime_hours,
     session_history_retention_days, persistent_login_enabled, updated_at)
  VALUES (1, 30, 12, 365, 1, '2026-11-19T00:00:00.000Z');
  CREATE TABLE supabase_admin_security (
    user_id TEXT PRIMARY KEY,
    totp_secret_enc TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    totp_last_step INTEGER NOT NULL DEFAULT -1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE supabase_admin_recovery_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE TABLE admin_step_up_sessions (
    session_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
`);

const authUser = { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.test' };
const managerAuthUser = { id: '00000000-0000-4000-8000-000000000002', email: 'manager@example.test' };
const invitedAuthUser = { id: '00000000-0000-4000-8000-000000000003', email: 'newadmin@example.test' };
const authSession = { access_token: 'test-access-token', refresh_token: 'test-refresh-token' };
const rpcCalls = [];
const inviteCalls = [];
let failAuditWrites = false;
const adminTables = {
  admin_profiles: [
    {
      id: authUser.id,
      display_name: 'RAFA Owner',
      role_key: 'admin',
      is_active: true,
      created_at: '2026-11-19T00:00:00.000Z'
    },
    {
      id: managerAuthUser.id,
      display_name: 'RAFA Manager',
      role_key: 'manager',
      is_active: true,
      created_at: '2026-11-18T00:00:00.000Z'
    }
  ],
  role_permissions: [
    { role_key: 'admin', permission_key: 'content.read' },
    { role_key: 'admin', permission_key: 'content.write' },
    { role_key: 'admin', permission_key: 'users.manage' },
    { role_key: 'admin', permission_key: 'security.sessions.read' },
    { role_key: 'admin', permission_key: 'security.sessions.revoke' },
    { role_key: 'admin', permission_key: 'security.sessions.manage_all' },
    { role_key: 'admin', permission_key: 'security.policy.manage' },
    { role_key: 'admin', permission_key: 'audit.read' }
  ],
  audit_logs: [],
  roles: [
    { role_key: 'admin', name: 'Admin', description: 'Full access', is_system: true },
    { role_key: 'manager', name: 'Manager', description: 'Operational access', is_system: true },
    { role_key: 'inquiry_staff', name: 'Inquiry staff', description: 'Works inquiries', is_system: true },
    { role_key: 'catalogue_staff', name: 'Catalogue staff', description: 'Manages products', is_system: true },
    { role_key: 'viewer', name: 'Viewer', description: 'Read only', is_system: true }
  ]
};
const authUsers = new Map([
  [authUser.id, authUser],
  [managerAuthUser.id, managerAuthUser]
]);

class AdminQuery {
  constructor(table) {
    this.table = table;
    this.filters = [];
    this.maxRows = Infinity;
    this.rangeStart = 0;
    this.rangeEnd = Infinity;
    this.orderBy = null;
    this.countRequested = false;
  }

  select(_fields, options = {}) { this.countRequested = options.count === 'exact'; return this; }
  insert(value) {
    const records = Array.isArray(value) ? value : [value];
    if (this.table === 'audit_logs' && failAuditWrites) {
      return Promise.resolve({ data: null, error: { message: 'audit unavailable' } });
    }
    adminTables[this.table] = adminTables[this.table] || [];
    const inserted = records.map((record, index) => ({
      id: adminTables[this.table].length + index + 1,
      created_at: new Date().toISOString(),
      ...record
    }));
    adminTables[this.table].push(...inserted);
    return Promise.resolve({ data: inserted, error: null });
  }
  eq(column, value) { this.filters.push([column, value]); return this; }
  limit(count) { this.maxRows = count; return this; }
  order(column, options = {}) {
    this.orderBy = { column, ascending: options.ascending !== false };
    return this;
  }
  range(from, to) { this.rangeStart = from; this.rangeEnd = to; return this; }

  result() {
    let rows = (adminTables[this.table] || []).filter((row) =>
      this.filters.every(([column, value]) => row[column] === value)
    );
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows.sort((left, right) => {
        const order = String(left[column]).localeCompare(String(right[column]));
        return ascending ? order : -order;
      });
    }
    const count = rows.length;
    rows = rows.slice(this.rangeStart, this.rangeEnd + 1).slice(0, this.maxRows);
    return { data: rows, count: this.countRequested ? count : null, error: null };
  }

  maybeSingle() {
    const result = this.result();
    return Promise.resolve({ ...result, data: result.data[0] || null });
  }
  then(resolve, reject) { return Promise.resolve(this.result()).then(resolve, reject); }
}

function createAuthClient() {
  return {
    auth: {
      async signInWithPassword({ email, password }) {
        return email === authUser.email && password === 'Valid-password-2026!'
          ? { data: { user: authUser, session: authSession }, error: null }
          : {
              data: { user: null, session: null },
              error: { status: 400, message: 'Invalid login credentials' }
            };
      },
      async setSession() {
        return { data: { session: authSession }, error: null };
      },
      async getUser() {
        return { data: { user: authUser }, error: null };
      },
      async signOut() {
        return { error: null };
      }
    }
  };
}

let authService;
const app = express();
app.use(express.json());
app.use('/api/admin/auth', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, (req, res, next) => authService.router(req, res, next));

authService = createSupabaseAdminAuth({
  db,
  createAuthClient,
  adminClient: {
    from(table) {
      return new AdminQuery(table);
    },
    async rpc(name, parameters) {
      rpcCalls.push({ name, parameters });
      if (name === 'create_admin_profile_with_audit') {
        const profile = {
          id: parameters.p_user_id,
          display_name: parameters.p_display_name,
          role_key: parameters.p_role_key,
          is_active: true,
          created_at: '2026-11-19T00:00:00.000Z',
          updated_at: '2026-11-19T00:00:00.000Z'
        };
        adminTables.admin_profiles.push(profile);
        return { data: profile, error: null };
      }
      if (name === 'update_admin_profile_with_audit') {
        const profile = adminTables.admin_profiles.find((item) => item.id === parameters.p_user_id);
        if (!profile) return { data: null, error: { code: 'P0002' } };
        if (parameters.p_display_name !== null) profile.display_name = parameters.p_display_name;
        if (parameters.p_role_key !== null) profile.role_key = parameters.p_role_key;
        if (parameters.p_is_active !== null) profile.is_active = parameters.p_is_active;
        profile.updated_at = '2026-11-19T00:01:00.000Z';
        return { data: profile, error: null };
      }
      return { data: null, error: { code: 'PGRST202' } };
    },
    auth: {
      admin: {
        async getUserById(id) {
          return { data: { user: authUsers.get(id) || null }, error: null };
        },
        async inviteUserByEmail(email, options) {
          inviteCalls.push({ email, options });
          if (Array.from(authUsers.values()).some((user) => user.email === email)) {
            return { data: { user: null }, error: { code: 'email_exists' } };
          }
          authUsers.set(invitedAuthUser.id, { ...invitedAuthUser, email });
          return { data: { user: { ...invitedAuthUser, email } }, error: null };
        },
        async deleteUser(id) {
          authUsers.delete(id);
          adminTables.admin_profiles = adminTables.admin_profiles.filter((profile) => profile.id !== id);
          return { data: { user: { id } }, error: null };
        }
      }
    }
  },
  requireAllowedOrigin: (req, res, next) => next(),
  requireAdmin(req, res, next) {
    authService.getSession(req).then((session) => {
      if (!session) return res.status(401).json({ error: 'unauthorized' });
      req.adminUser = session.user;
      req.adminSession = session;
      return next();
    }).catch(next);
  },
  requireAdminStepUp(req, res, next) {
    const grant = db.prepare(`
      SELECT user_id, expires_at
      FROM admin_step_up_sessions
      WHERE session_hash = ?
    `).get(req.adminSession.sessionHash);
    if (!grant || grant.user_id !== req.adminSession.userId ||
        Date.parse(grant.expires_at) <= Date.now()) {
      return res.status(403).json({ error: 'reauthentication_required' });
    }
    return next();
  },
  requireRoles(...roles) {
    return (req, res, next) => roles.includes(req.adminUser?.role)
      ? next()
      : res.status(403).json({ error: 'forbidden' });
  },
  limiters: Object.fromEntries(['login', 'admin', 'challenge', 'enrollment', 'users', 'stepUp']
    .map((key) => [key, (req, res, next) => next()])),
  logger: { error() {} }
});

let server;
let apiBase;
let sessionCookie = '';
let recoveryCodes = [];

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  apiBase = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
  db.close();
});

async function callApi(route, options = {}) {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();
  if (options.body) headers.set('Content-Type', 'application/json');
  if (sessionCookie) headers.set('Cookie', sessionCookie);
  const response = await fetch(`${apiBase}${route}`, { ...options, headers });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    const matches = Array.from(setCookie.matchAll(/rafa_admin_session=([^;,]*)/g));
    if (matches.length) {
      const activeCookie = matches.map((match) => match[1]).filter(Boolean).pop();
      sessionCookie = activeCookie ? `rafa_admin_session=${activeCookie}` : '';
    }
  }
  const body = response.status === 204 ? null : await response.json().catch(() => ({}));
  return { response, body };
}

async function callApiWithCookie(route, options = {}, cookie = '') {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();
  if (options.body) headers.set('Content-Type', 'application/json');
  if (cookie) headers.set('Cookie', cookie);
  const response = await fetch(`${apiBase}${route}`, { ...options, headers });
  const setCookie = response.headers.get('set-cookie') || '';
  const sessionValue = setCookie.match(/rafa_admin_session=([^;,]*)/)?.[1] || '';
  const body = response.status === 204 ? null : await response.json().catch(() => ({}));
  return {
    response,
    body,
    cookie: sessionValue ? `rafa_admin_session=${sessionValue}` : ''
  };
}

test('Supabase Auth login requires an active admin profile and declares email login', async () => {
  const config = await callApi('/api/admin/auth/config');
  assert.equal(config.response.status, 200);
  assert.deepEqual(config.body, { provider: 'supabase', loginField: 'email' });

  const invalid = await callApi('/api/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: authUser.email, password: 'wrong-password' })
  });
  assert.equal(invalid.response.status, 401);
  assert.deepEqual(invalid.body, { error: 'invalid_credentials' });

  failAuditWrites = true;
  const unauditedLogin = await callApi('/api/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: authUser.email, password: 'Valid-password-2026!' })
  });
  failAuditWrites = false;
  assert.equal(unauditedLogin.response.status, 500);
  assert.equal(db.prepare(
    'SELECT session_hash FROM supabase_admin_sessions'
  ).all().length, 0);

  const login = await callApi('/api/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: authUser.email, password: 'Valid-password-2026!' })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.mfaState, 'mfa_setup');
  assert.match(login.body.user.username, /owner@example\.test/);
  assert.match(login.response.headers.get('set-cookie'), /HttpOnly/);
});

test('Supabase-linked accounts must enroll TOTP and verify before protected session access', async () => {
  const pendingSessionCookie = sessionCookie;
  const setup = await callApi('/api/admin/auth/mfa/setup', { method: 'POST' });
  assert.equal(setup.response.status, 200);
  assert.match(setup.body.qrCode, /^data:image\/png;base64,/);

  const wrongCode = await callApi('/api/admin/auth/mfa/confirm', {
    method: 'POST',
    body: JSON.stringify({ code: '000000' })
  });
  assert.equal(wrongCode.response.status, 422);

  const confirmed = await callApi('/api/admin/auth/mfa/confirm', {
    method: 'POST',
    body: JSON.stringify({ code: createTotpCode(setup.body.secret) })
  });
  assert.equal(confirmed.response.status, 200);
  assert.equal(confirmed.body.recoveryCodes.length, 10);
  assert.notEqual(sessionCookie, pendingSessionCookie);
  recoveryCodes = confirmed.body.recoveryCodes;

  const session = await callApi('/api/admin/auth/session');
  assert.equal(session.response.status, 200);
  assert.equal(session.body.authenticated, true);
  assert.equal(session.body.user.role, 'owner');
  assert.ok(session.body.user.permissions.includes('content.write'));

  const sessionList = await callApi('/api/admin/auth/sessions');
  assert.equal(sessionList.response.status, 200);
  assert.equal(sessionList.body.items.length, 1);
  assert.equal(sessionList.body.items[0].current, true);
  assert.equal(sessionList.body.items[0].status, 'active');
  assert.equal(JSON.stringify(sessionList.body).includes('tokens_enc'), false);
  assert.equal(JSON.stringify(sessionList.body).includes('session_hash'), false);

  const activityUpdate = await callApi('/api/admin/auth/activity', { method: 'POST' });
  assert.equal(activityUpdate.response.status, 204);
  const activeSessionRow = db.prepare(`
    SELECT last_activity_at FROM supabase_admin_sessions WHERE session_ref = ?
  `).get(sessionList.body.items[0].sessionRef);
  assert.ok(Number.isFinite(Date.parse(activeSessionRow.last_activity_at)));

  const lastStep = db.prepare(
    'SELECT totp_last_step FROM supabase_admin_security WHERE user_id = ?'
  ).get(authUser.id).totp_last_step;
  const stepUpTimestamp = Math.max(Date.now(), (lastStep + 1) * 30000);
  const stepUpCode = createTotpCode(setup.body.secret, stepUpTimestamp);
  const stepUp = await callApi('/api/admin/auth/step-up', {
    method: 'POST',
    body: JSON.stringify({ password: 'Valid-password-2026!', code: stepUpCode })
  });
  assert.equal(stepUp.response.status, 200);
  assert.equal(stepUp.body.verified, true);
  assert.ok(db.prepare('SELECT session_hash FROM admin_step_up_sessions').get());

  const replayedStepUp = await callApi('/api/admin/auth/step-up', {
    method: 'POST',
    body: JSON.stringify({ password: 'Valid-password-2026!', code: stepUpCode })
  });
  assert.equal(replayedStepUp.response.status, 401);

  const originalPolicy = await callApi('/api/admin/auth/security/policy');
  assert.equal(originalPolicy.response.status, 200);
  failAuditWrites = true;
  const unauditedPolicy = await callApi('/api/admin/auth/security/policy', {
    method: 'PUT',
    body: JSON.stringify({
      inactivityTimeoutMinutes: 45,
      maximumSessionLifetimeHours: 24,
      sessionHistoryRetentionDays: 180,
      persistentLoginEnabled: false
    })
  });
  failAuditWrites = false;
  assert.equal(unauditedPolicy.response.status, 503);
  assert.equal(db.prepare(
    'SELECT inactivity_timeout_minutes FROM admin_security_policies WHERE policy_id = 1'
  ).get().inactivity_timeout_minutes, 30);
  const updatedPolicy = await callApi('/api/admin/auth/security/policy', {
    method: 'PUT',
    body: JSON.stringify({
      inactivityTimeoutMinutes: 45,
      maximumSessionLifetimeHours: 24,
      sessionHistoryRetentionDays: 180,
      persistentLoginEnabled: false
    })
  });
  assert.equal(updatedPolicy.response.status, 200);
  assert.equal(updatedPolicy.body.data.inactivityTimeoutMinutes, 45);
  assert.equal(updatedPolicy.body.data.maximumSessionLifetimeHours, 24);
  assert.equal(updatedPolicy.body.data.sessionHistoryRetentionDays, 180);
  const invalidPolicy = await callApi('/api/admin/auth/security/policy', {
    method: 'PUT',
    body: JSON.stringify({
      inactivityTimeoutMinutes: 1,
      maximumSessionLifetimeHours: 24,
      sessionHistoryRetentionDays: 180,
      persistentLoginEnabled: false
    })
  });
  assert.equal(invalidPolicy.response.status, 422);
  await callApi('/api/admin/auth/security/policy', {
    method: 'PUT',
    body: JSON.stringify({
      inactivityTimeoutMinutes: 30,
      maximumSessionLifetimeHours: 12,
      sessionHistoryRetentionDays: 365,
      persistentLoginEnabled: true
    })
  });

  const securityEvents = await callApi('/api/admin/auth/security/events');
  assert.equal(securityEvents.response.status, 200);
  assert.ok(securityEvents.body.items.some((event) => event.action === 'admin.session.created'));

  const users = await callApi('/api/admin/auth/users?page=1&limit=1');
  assert.equal(users.response.status, 200);
  assert.deepEqual(users.body, {
    data: [{
      id: authUser.id,
      email: authUser.email,
      displayName: 'RAFA Owner',
      roleKey: 'admin',
      role: 'owner',
      roleName: 'Admin',
      active: true,
      createdAt: '2026-11-19T00:00:00.000Z'
    }],
    error: null,
    meta: { page: 1, limit: 1, total: 2 }
  });

  const nextPage = await callApi('/api/admin/auth/users?page=2&limit=1');
  assert.equal(nextPage.response.status, 200);
  assert.deepEqual(nextPage.body.data.map((user) => user.id), [managerAuthUser.id]);
  assert.deepEqual(nextPage.body.meta, { page: 2, limit: 1, total: 2 });

  const invalidQuery = await callApi('/api/admin/auth/users?page=0');
  assert.equal(invalidQuery.response.status, 400);
  assert.equal(invalidQuery.body.error.code, 'invalid_query');

  const originalRole = adminTables.admin_profiles[0].role_key;
  adminTables.admin_profiles[0].role_key = 'viewer';
  const forbidden = await callApi('/api/admin/auth/users');
  adminTables.admin_profiles[0].role_key = originalRole;
  assert.equal(forbidden.response.status, 403);
});

test('Owner can invite an admin and update the audited profile through the Supabase API', async () => {
  const invalidInvite = await callApi('/api/admin/auth/users', {
    method: 'POST',
    body: JSON.stringify({ email: 'bad-email', displayName: '', roleKey: 'unknown' })
  });
  assert.equal(invalidInvite.response.status, 400);
  assert.equal(inviteCalls.length, 0);

  const invited = await callApi('/api/admin/auth/users', {
    method: 'POST',
    body: JSON.stringify({
      email: ' NewAdmin@Example.test ',
      displayName: 'New Admin',
      roleKey: 'inquiry_staff'
    })
  });
  assert.equal(invited.response.status, 201);
  assert.deepEqual(invited.body.data, {
    id: invitedAuthUser.id,
    email: 'newadmin@example.test',
    displayName: 'New Admin',
    roleKey: 'inquiry_staff',
    role: 'support',
    active: true,
    createdAt: '2026-11-19T00:00:00.000Z'
  });
  assert.equal(inviteCalls[0].email, 'newadmin@example.test');
  assert.deepEqual(rpcCalls.at(-1), {
    name: 'create_admin_profile_with_audit',
    parameters: {
      p_actor_user_id: authUser.id,
      p_user_id: invitedAuthUser.id,
      p_display_name: 'New Admin',
      p_role_key: 'inquiry_staff',
      p_request_id: null
    }
  });

  const updated = await callApi(`/api/admin/auth/users/${invitedAuthUser.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ roleKey: 'viewer', active: false })
  });
  assert.equal(updated.response.status, 200);
  assert.deepEqual(updated.body.data, {
    id: invitedAuthUser.id,
    displayName: 'New Admin',
    roleKey: 'viewer',
    role: 'viewer',
    active: false,
    updatedAt: '2026-11-19T00:01:00.000Z'
  });
  assert.equal(rpcCalls.at(-1).name, 'update_admin_profile_with_audit');

  const emptyUpdate = await callApi(`/api/admin/auth/users/${invitedAuthUser.id}`, {
    method: 'PATCH',
    body: JSON.stringify({})
  });
  assert.equal(emptyUpdate.response.status, 400);
});

test('Session administration archives revoked and idle sessions without exposing credentials', async () => {
  const active = db.prepare(`
    SELECT * FROM supabase_admin_sessions WHERE user_id = ? AND auth_state = 'verified'
  `).get(authUser.id);
  assert.ok(active);

  const revokedRawToken = crypto.randomBytes(32).toString('base64url');
  const revokedHash = crypto.createHash('sha256').update(revokedRawToken).digest('hex');
  const revokedRef = crypto.randomUUID();
  db.prepare(`
    INSERT INTO supabase_admin_sessions
      (session_hash, session_ref, user_id, auth_state, tokens_enc, created_at, last_seen_at,
       last_activity_at, expires_at, device, browser, operating_system, persistent)
    VALUES (?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    revokedHash,
    revokedRef,
    active.user_id,
    active.tokens_enc,
    active.created_at,
    active.last_seen_at,
    active.last_activity_at,
    active.expires_at,
    'Desktop',
    'Chrome 122',
    'Windows 10/11'
  );
  failAuditWrites = true;
  const unauditedRevoke = await callApi(`/api/admin/auth/sessions/${revokedRef}/revoke`, {
    method: 'POST'
  });
  failAuditWrites = false;
  assert.equal(unauditedRevoke.response.status, 503);
  assert.ok(db.prepare(
    'SELECT session_hash FROM supabase_admin_sessions WHERE session_ref = ?'
  ).get(revokedRef));

  const revoke = await callApi(`/api/admin/auth/sessions/${revokedRef}/revoke`, {
    method: 'POST'
  });
  assert.equal(revoke.response.status, 200);
  assert.equal(revoke.body.revoked, true);
  assert.equal(revoke.body.current, false);
  assert.equal(revoke.body.supabaseTokenRevoked, true);
  assert.equal(db.prepare(
    'SELECT session_hash FROM supabase_admin_sessions WHERE session_ref = ?'
  ).get(revokedRef), undefined);
  assert.equal(db.prepare(
    'SELECT status FROM supabase_admin_session_history WHERE session_ref = ?'
  ).get(revokedRef).status, 'revoked');
  const allSessions = await callApi('/api/admin/auth/sessions?scope=all');
  assert.equal(allSessions.response.status, 200);
  assert.ok(allSessions.body.items.some((session) =>
    session.sessionRef === revokedRef && session.status === 'revoked'
  ));
  const revokedAccess = await callApiWithCookie(
    '/api/admin/auth/sessions',
    {},
    `rafa_admin_session=${revokedRawToken}`
  );
  assert.equal(revokedAccess.response.status, 401);
  const currentAccess = await callApi('/api/admin/auth/session');
  assert.equal(currentAccess.body.authenticated, true);

  const staleRawToken = crypto.randomBytes(32).toString('base64url');
  const staleHash = crypto.createHash('sha256').update(staleRawToken).digest('hex');
  const staleRef = crypto.randomUUID();
  const now = Date.now();
  const staleCreatedAt = new Date(now - 60 * 60 * 1000).toISOString();
  const staleLastActivity = new Date(now - 31 * 60 * 1000).toISOString();
  const staleExpiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO supabase_admin_sessions
      (session_hash, session_ref, user_id, auth_state, tokens_enc, created_at, last_seen_at,
       last_activity_at, expires_at, device, browser, operating_system, persistent)
    VALUES (?, ?, ?, 'verified', ?, ?, ?, ?, ?, 'Mobile', 'Safari 17', 'iOS 17', 0)
  `).run(
    staleHash,
    staleRef,
    active.user_id,
    active.tokens_enc,
    staleCreatedAt,
    new Date(now).toISOString(),
    staleLastActivity,
    staleExpiresAt
  );
  const staleCheck = await callApiWithCookie(
    '/api/admin/auth/session',
    {},
    `rafa_admin_session=${staleRawToken}`
  );
  assert.equal(staleCheck.response.status, 200);
  assert.equal(staleCheck.body.authenticated, false);
  assert.equal(db.prepare(
    'SELECT status FROM supabase_admin_session_history WHERE session_ref = ?'
  ).get(staleRef).status, 'expired');
});

test('Supabase Auth MFA challenges consume one-time recovery codes', async () => {
  await callApi('/api/admin/auth/logout', { method: 'POST' });
  const login = await callApi('/api/admin/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: authUser.email, password: 'Valid-password-2026!' })
  });
  assert.equal(login.body.mfaState, 'mfa_pending');

  const verified = await callApi('/api/admin/auth/mfa/verify', {
    method: 'POST',
    body: JSON.stringify({ code: recoveryCodes[0] })
  });
  assert.equal(verified.response.status, 200);
  assert.equal(verified.body.authenticated, true);
  assert.ok(db.prepare(`
    SELECT used_at FROM supabase_admin_recovery_codes
    WHERE user_id = ? AND used_at IS NOT NULL
  `).get(authUser.id));

  adminTables.admin_profiles[0].is_active = false;
  const disabled = await callApi('/api/admin/auth/session');
  assert.equal(disabled.response.status, 200);
  assert.equal(disabled.body.authenticated, false);
  assert.equal(db.prepare('SELECT session_hash FROM supabase_admin_sessions').all().length, 0);
  assert.ok(db.prepare(`
    SELECT session_ref FROM supabase_admin_session_history
    WHERE user_id = ? AND status = 'account_disabled'
  `).get(authUser.id));
});
