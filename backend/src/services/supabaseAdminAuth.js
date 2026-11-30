'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const {
  createRecoveryCodes,
  createTotpQrCode,
  createTotpSecret,
  createTotpUri,
  decryptTotpSecret,
  encryptTotpSecret,
  findTotpStep,
  hashRecoveryCode
} = require('../adminAuth');

const SESSION_COOKIE = 'rafa_admin_session';
const STEP_UP_TTL_MS = 5 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_KEYS = Object.freeze({
  admin: 'owner',
  manager: 'manager',
  inquiry_staff: 'support',
  catalogue_staff: 'catalogue_staff',
  viewer: 'viewer'
});
const adminRoleKeySchema = z.enum(Object.keys(ROLE_KEYS));
const userListQuerySchema = z.object({
  page: z.preprocess(
    (value) => value === undefined ? 1 :
      typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value,
    z.number().int().min(1).max(10000)
  ),
  limit: z.preprocess(
    (value) => value === undefined ? 25 :
      typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value,
    z.number().int().min(1).max(50)
  )
}).strict();
const stepUpSchema = z.object({
  password: z.string().min(12).max(128),
  code: z.string().trim().regex(
    /^(?:\d{6}|[A-Z0-9]{5}-[A-Z0-9]{5})$/,
    'Enter a 6-digit authenticator code or a recovery code in XXXXX-XXXXX format.'
  )
}).strict();
const inviteAdminUserSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  displayName: z.string().trim().min(1).max(120).regex(
    /^[^<>{}\u0000-\u001F\u007F]+$/,
    'Display name cannot contain HTML, braces, or control characters.'
  ),
  roleKey: adminRoleKeySchema
}).strict();
const updateAdminUserParamsSchema = z.object({ id: z.string().uuid() }).strict();
const updateAdminUserBodySchema = z.object({
  displayName: z.string().trim().min(1).max(120).regex(
    /^[^<>{}\u0000-\u001F\u007F]+$/,
    'Display name cannot contain HTML, braces, or control characters.'
  ).optional(),
  roleKey: adminRoleKeySchema.optional(),
  active: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0);
const mfaConfirmSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Authenticator code must contain exactly 6 digits.')
}).strict();
const mfaVerifySchema = z.object({
  code: z.string().trim().regex(
    /^(?:\d{6}|[A-Z0-9]{5}-[A-Z0-9]{5})$/,
    'Enter a 6-digit authenticator code or a recovery code in XXXXX-XXXXX format.'
  ).max(11)
}).strict();
const loginOptionsSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(128),
  rememberMe: z.boolean().optional().default(true)
}).strict();
const securityPolicySchema = z.object({
  inactivityTimeoutMinutes: z.number().int().min(5).max(240),
  maximumSessionLifetimeHours: z.number().int().min(1).max(720),
  sessionHistoryRetentionDays: z.number().int().min(30).max(3650),
  persistentLoginEnabled: z.boolean()
}).strict();
const sessionRefParamsSchema = z.object({ sessionRef: z.string().uuid() }).strict();

function parseUserAgent(userAgent = '') {
  const browserMatch = [
    [/Edg\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/CriOS\/([\d.]+)/, 'Chrome'],
    [/FxiOS\/([\d.]+)/, 'Firefox'],
    [/Chromium\/([\d.]+)/, 'Chromium'],
    [/Chrome\/([\d.]+)/, 'Chrome'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/Version\/([\d.]+).*Safari/, 'Safari']
  ].map(([pattern, name]) => {
    const match = userAgent.match(pattern);
    return match ? `${name} ${match[1]}` : null;
  }).find(Boolean);
  const browser = browserMatch || 'Unknown browser';
  const osMatch = userAgent.match(/Windows NT ([\d.]+)|Android ([\d.]+)|(?:iPhone OS|CPU OS) ([\d_]+)|Mac OS X ([\d_]+)|Linux/);
  let operatingSystem = 'Unknown OS';
  if (osMatch) {
    if (/Windows NT/.test(osMatch[0])) {
      operatingSystem = ({ '10.0': 'Windows 10/11', '6.3': 'Windows 8.1', '6.1': 'Windows 7' })[osMatch[1]] || 'Windows';
    } else if (/Android/.test(osMatch[0])) {
      operatingSystem = `Android ${osMatch[2]}`;
    } else if (/iPhone OS|CPU OS/.test(osMatch[0])) {
      operatingSystem = `iOS ${osMatch[3].replace(/_/g, '.')}`;
    } else if (/Mac OS X/.test(osMatch[0])) {
      operatingSystem = `macOS ${osMatch[4].replace(/_/g, '.')}`;
    } else if (/Linux/.test(osMatch[0])) {
      operatingSystem = 'Linux';
    }
  }
  const device = /iPad|Tablet/i.test(userAgent)
    ? 'Tablet'
    : /Android|iPhone|Mobile/i.test(userAgent)
      ? 'Mobile'
      : 'Desktop';
  return { device, browser, operatingSystem };
}

function getUserManagementError(error) {
  if (['email_exists', 'user_already_exists', '23505'].includes(error?.code)) {
    return {
      status: 409,
      code: 'user_already_exists',
      message: 'An account with this email already exists.'
    };
  }
  if (error?.code === '42501') {
    return { status: 403, code: 'forbidden', message: 'This account change is not allowed.' };
  }
  if (error?.code === 'P0002') {
    return { status: 404, code: 'user_not_found', message: 'The administrator account was not found.' };
  }
  if (error?.code === '23514') {
    return {
      status: 409,
      code: 'last_active_admin',
      message: 'The last active admin cannot be demoted or deactivated.'
    };
  }
  if (['22023', '23503'].includes(error?.code)) {
    return { status: 400, code: 'invalid_profile', message: 'The administrator profile is invalid.' };
  }
  if (error?.status === 429) {
    return { status: 429, code: 'invite_rate_limited', message: 'Too many invitations; try again later.' };
  }
  return {
    status: 503,
    code: 'user_management_unavailable',
    message: 'Administrator management is temporarily unavailable.'
  };
}

async function verifyStepUp(req, res, { db, createAuthClient, now, logger }) {
  const parsed = stepUpSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({
      error: 'invalid_step_up',
      message: 'Enter your current password and a valid authenticator or recovery code.'
    });
  }

  const session = req.adminSession;
  const authClient = createAuthClient();
  const passwordResult = await authClient.auth.signInWithPassword({
    email: session.user.email,
    password: parsed.data.password
  });
  let security;
  let recoveryCodeId = null;
  let step = null;
  let valid = Boolean(!passwordResult.error &&
    passwordResult.data?.user?.id === session.userId &&
    passwordResult.data?.session);
  try {
    if (valid) {
      security = db.prepare(`
        SELECT totp_secret_enc, totp_enabled, totp_last_step
        FROM supabase_admin_security
        WHERE user_id = ?
      `).get(session.userId);
      if (!security?.totp_enabled || !security.totp_secret_enc) {
        valid = false;
      } else {
        step = findTotpStep(
          decryptTotpSecret(security.totp_secret_enc),
          parsed.data.code,
          now().getTime(),
          security.totp_last_step
        );
        if (step === null) {
          const codeHash = hashRecoveryCode(parsed.data.code);
          recoveryCodeId = db.prepare(`
            SELECT id FROM supabase_admin_recovery_codes
            WHERE user_id = ? AND code_hash = ? AND used_at IS NULL
          `).get(session.userId, codeHash)?.id || null;
          valid = Boolean(recoveryCodeId);
        }
      }
    }
  } finally {
    if (passwordResult.data?.session) {
      const signOutResult = await authClient.auth.signOut({ scope: 'local' });
      if (signOutResult.error) {
        logger.error('Failed to clear temporary step-up Supabase session:', signOutResult.error);
        throw new Error('Temporary step-up session could not be cleared.');
      }
    }
  }
  if (!valid) return res.status(401).json({ error: 'invalid_step_up_credentials' });

  const verifiedAt = now();
  const expiresAt = new Date(verifiedAt.getTime() + STEP_UP_TTL_MS).toISOString();
  db.transaction(() => {
    if (step !== null) {
      const updated = db.prepare(`
        UPDATE supabase_admin_security
        SET totp_last_step = ?, updated_at = ?
        WHERE user_id = ? AND totp_last_step < ?
      `).run(step, verifiedAt.toISOString(), session.userId, step);
      if (updated.changes !== 1) throw new Error('Authenticator code was already used.');
    } else {
      const consumed = db.prepare(`
        UPDATE supabase_admin_recovery_codes
        SET used_at = ?
        WHERE id = ? AND used_at IS NULL
      `).run(verifiedAt.toISOString(), recoveryCodeId);
      if (consumed.changes !== 1) throw new Error('Recovery code was already used.');
    }
    db.prepare(`
      INSERT INTO admin_step_up_sessions (session_hash, user_id, verified_at, expires_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(session_hash) DO UPDATE SET
        user_id = excluded.user_id,
        verified_at = excluded.verified_at,
        expires_at = excluded.expires_at
    `).run(session.sessionHash, session.userId, verifiedAt.toISOString(), expiresAt);
  })();

  return res.json({ verified: true, expiresAt });
}

function hashValue(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function isExpiredAuthError(error) {
  return error && [400, 401, 403].includes(error.status);
}

function createSupabaseAdminAuth({
  db,
  createAuthClient,
  adminClient,
  requireAllowedOrigin,
  requireAdmin,
  requireRoles,
  requireAdminStepUp,
  limiters,
  logger = console,
  now = () => new Date(),
  nodeEnv = process.env.NODE_ENV
}) {
  if (!db || typeof createAuthClient !== 'function' ||
      typeof adminClient?.from !== 'function' ||
      typeof requireAllowedOrigin !== 'function' ||
      typeof requireAdmin !== 'function' ||
      typeof requireAdminStepUp !== 'function' ||
      typeof requireRoles !== 'function' ||
      !limiters) {
    throw new TypeError('Supabase admin auth requires database, Supabase clients, and API middleware.');
  }

  function setPersistentSessionCookie(res, sessionToken, expiresAt, persistent) {
    const attributes = [
      `${SESSION_COOKIE}=${sessionToken}`,
      'HttpOnly',
      'Path=/',
      'SameSite=Strict'
    ];
    if (persistent) {
      const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - now().getTime()) / 1000));
      attributes.push(`Max-Age=${maxAge}`);
    }
    if (nodeEnv === 'production') attributes.push('Secure');
    res.append('Set-Cookie', attributes.join('; '));
  }

  function clearSessionCookie(res) {
    const attributes = [
      `${SESSION_COOKIE}=`,
      'HttpOnly',
      'Path=/',
      'SameSite=Strict',
      'Max-Age=0',
      'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
    ];
    if (nodeEnv === 'production') attributes.push('Secure');
    res.append('Set-Cookie', attributes.join('; '));
  }

  async function loadProfile(userId) {
    const profileResult = await adminClient.from('admin_profiles')
      .select('id,display_name,role_key,is_active')
      .eq('id', userId)
      .maybeSingle();
    if (profileResult.error) {
      const error = new Error(`Supabase admin profile lookup failed: ${profileResult.error.message}`);
      error.cause = profileResult.error;
      throw error;
    }

    const profile = profileResult.data;
    if (!profile || !profile.is_active || !ROLE_KEYS[profile.role_key]) return null;

    const permissionResult = await adminClient.from('role_permissions')
      .select('permission_key')
      .eq('role_key', profile.role_key);
    if (permissionResult.error) {
      const error = new Error(`Supabase admin permissions lookup failed: ${permissionResult.error.message}`);
      error.cause = permissionResult.error;
      throw error;
    }
    return {
      ...profile,
      role: ROLE_KEYS[profile.role_key],
      permissions: (permissionResult.data || []).map((row) => row.permission_key)
    };
  }

  async function checkConnection() {
    const result = await adminClient.from('roles')
      .select('role_key')
      .limit(1);
    if (result.error) {
      const error = new Error(`Supabase auth readiness check failed: ${result.error.message}`);
      error.cause = result.error;
      throw error;
    }
  }

  function readSessionToken(req) {
    const cookieHeader = req.get('cookie') || '';
    for (const part of cookieHeader.split(';')) {
      const separator = part.indexOf('=');
      if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
      return part.slice(separator + 1).trim();
    }
    return '';
  }

  function getSecurityPolicy() {
    const policy = db.prepare(`
      SELECT inactivity_timeout_minutes, maximum_session_lifetime_hours,
        session_history_retention_days, persistent_login_enabled, updated_at,
        updated_by_user_id
      FROM admin_security_policies
      WHERE policy_id = 1
    `).get();
    if (!policy) throw new Error('Administrator security policy is not initialized.');
    return {
      inactivityTimeoutMinutes: policy.inactivity_timeout_minutes,
      maximumSessionLifetimeHours: policy.maximum_session_lifetime_hours,
      sessionHistoryRetentionDays: policy.session_history_retention_days,
      persistentLoginEnabled: Boolean(policy.persistent_login_enabled),
      updatedAt: policy.updated_at,
      updatedByUserId: policy.updated_by_user_id
    };
  }

  async function writeSecurityAudit({
    actorUserId = null,
    action,
    entityType = 'admin_session',
    entityId = null,
    beforeData = null,
    afterData = null,
    requestId = null
  }) {
    const result = await adminClient.from('audit_logs').insert({
      actor_user_id: actorUserId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before_data: beforeData,
      after_data: afterData,
      request_id: requestId
    });
    if (result.error) {
      const error = new Error(`Security audit write failed: ${result.error.message}`);
      error.cause = result.error;
      throw error;
    }
  }

  function archiveSession(row, status, endedByUserId = null) {
    const endedAt = now().toISOString();
    const archive = db.transaction(() => {
      db.prepare(`
        INSERT OR IGNORE INTO supabase_admin_session_history
          (session_ref, user_id, created_at, last_activity_at, expires_at, ended_at, status,
           ended_by_user_id, device, browser, operating_system, persistent)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.session_ref,
        row.user_id,
        row.created_at,
        row.last_activity_at || row.last_seen_at,
        row.expires_at,
        endedAt,
        status,
        endedByUserId,
        row.device || 'Unknown',
        row.browser || 'Unknown',
        row.operating_system || 'Unknown',
        row.persistent ? 1 : 0
      );
      db.prepare('DELETE FROM supabase_admin_sessions WHERE session_hash = ?')
        .run(row.session_hash);
      db.prepare('DELETE FROM admin_step_up_sessions WHERE session_hash = ?')
        .run(row.session_hash);
    });
    archive();
    return endedAt;
  }

  function archiveUserSessions(userId, status, endedByUserId = null) {
    const rows = db.prepare(`
      SELECT session_hash, session_ref, user_id, created_at, last_seen_at, last_activity_at,
        expires_at, device, browser, operating_system, persistent
      FROM supabase_admin_sessions
      WHERE user_id = ?
    `).all(userId);
    const archive = db.transaction(() => {
      rows.forEach((row) => {
        db.prepare(`
          INSERT OR IGNORE INTO supabase_admin_session_history
            (session_ref, user_id, created_at, last_activity_at, expires_at, ended_at, status,
             ended_by_user_id, device, browser, operating_system, persistent)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          row.session_ref,
          row.user_id,
          row.created_at,
          row.last_activity_at || row.last_seen_at,
          row.expires_at,
          now().toISOString(),
          status,
          endedByUserId,
          row.device || 'Unknown',
          row.browser || 'Unknown',
          row.operating_system || 'Unknown',
          row.persistent ? 1 : 0
        );
        db.prepare('DELETE FROM supabase_admin_sessions WHERE session_hash = ?')
          .run(row.session_hash);
        db.prepare('DELETE FROM admin_step_up_sessions WHERE session_hash = ?')
          .run(row.session_hash);
      });
    });
    archive();
    return rows;
  }

  async function getSession(req) {
    const rawSessionToken = readSessionToken(req);
    if (!rawSessionToken) return null;
    const sessionHash = hashValue(rawSessionToken);
    const row = db.prepare(`
      SELECT session_hash, session_ref, user_id, auth_state, tokens_enc, created_at,
        last_seen_at, last_activity_at, expires_at, device, browser, operating_system,
        persistent
      FROM supabase_admin_sessions
      WHERE session_hash = ?
    `).get(sessionHash);
    if (!row) return null;

    const currentTime = now().getTime();
    const expiresAt = Date.parse(row.expires_at);
    const createdAt = Date.parse(row.created_at);
    const lastActivityAt = Date.parse(row.last_activity_at || row.last_seen_at);
    const policy = getSecurityPolicy();
    const maximumExpiry = createdAt +
      policy.maximumSessionLifetimeHours * 60 * 60 * 1000;
    const sessionExpired = !Number.isFinite(expiresAt) || expiresAt <= currentTime ||
      !Number.isFinite(createdAt) || maximumExpiry <= currentTime;
    const idleExpired = !Number.isFinite(lastActivityAt) ||
      lastActivityAt + policy.inactivityTimeoutMinutes * 60 * 1000 <= currentTime;
    if (sessionExpired || idleExpired) {
      archiveSession(row, 'expired');
      await writeSecurityAudit({
        action: 'admin.session.expired',
        entityId: row.session_ref,
        afterData: {
          reason: sessionExpired ? 'maximum_lifetime' : 'inactivity',
          user_id: row.user_id
        }
      });
      return null;
    }

    let tokens;
    try {
      tokens = JSON.parse(decryptTotpSecret(row.tokens_enc));
    } catch (error) {
      logger.error('Stored Supabase admin session could not be decrypted:', error);
      archiveSession(row, 'invalidated');
      await writeSecurityAudit({
        action: 'admin.session.invalidated',
        entityId: row.session_ref,
        afterData: { reason: 'token_decryption_failed', user_id: row.user_id }
      });
      return null;
    }

    const authClient = createAuthClient();
    const sessionResult = await authClient.auth.setSession(tokens);
    if (sessionResult.error && !isExpiredAuthError(sessionResult.error)) {
      throw sessionResult.error;
    }
    if (sessionResult.error || !sessionResult.data.session) {
      archiveSession(row, 'invalidated');
      await writeSecurityAudit({
        action: 'admin.session.invalidated',
        entityId: row.session_ref,
        afterData: { reason: 'supabase_session_invalid', user_id: row.user_id }
      });
      return null;
    }
    const userResult = await authClient.auth.getUser();
    if (userResult.error && !isExpiredAuthError(userResult.error)) {
      throw userResult.error;
    }
    if (userResult.error || !userResult.data.user || userResult.data.user.id !== row.user_id) {
      archiveSession(row, 'invalidated');
      await writeSecurityAudit({
        action: 'admin.session.invalidated',
        entityId: row.session_ref,
        afterData: { reason: 'supabase_identity_invalid', user_id: row.user_id }
      });
      return null;
    }

    const profile = await loadProfile(row.user_id);
    if (!profile) {
      const archived = archiveUserSessions(row.user_id, 'account_disabled');
      await writeSecurityAudit({
        action: 'admin.session.account_disabled',
        afterData: { user_id: row.user_id, revoked_session_count: archived.length }
      });
      return null;
    }
    const security = db.prepare(`
      SELECT totp_enabled
      FROM supabase_admin_security
      WHERE user_id = ?
    `).get(row.user_id);

    const updatedAt = now().toISOString();
    const activeSession = sessionResult.data.session;
    db.prepare(`
      UPDATE supabase_admin_sessions
      SET tokens_enc = ?, last_seen_at = ?
      WHERE session_hash = ? AND session_ref = ?
    `).run(encryptTotpSecret(JSON.stringify({
      access_token: activeSession.access_token,
      refresh_token: activeSession.refresh_token
    })), updatedAt, sessionHash, row.session_ref);

    const user = {
      id: userResult.data.user.id,
      email: userResult.data.user.email || '',
      username: userResult.data.user.email || '',
      displayName: profile.display_name,
      role: profile.role,
      permissions: profile.permissions,
      mfaEnabled: Boolean(security?.totp_enabled)
    };
    return {
      sessionHash,
      sessionRef: row.session_ref,
      userId: row.user_id,
      authState: row.auth_state,
      createdAt: row.created_at,
      lastActivityAt: row.last_activity_at || row.last_seen_at,
      expiresAt: row.expires_at,
      idleTimeoutMinutes: policy.inactivityTimeoutMinutes,
      device: row.device,
      browser: row.browser,
      operatingSystem: row.operating_system,
      persistent: Boolean(row.persistent),
      user,
      authClient,
      authSession: activeSession
    };
  }

  async function startSession(user, authSession, mfaEnabled, res, req, rememberMe) {
    const rawSessionToken = crypto.randomBytes(32).toString('base64url');
    const createdAt = now();
    const policy = getSecurityPolicy();
    const expiresAt = new Date(
      createdAt.getTime() + policy.maximumSessionLifetimeHours * 60 * 60 * 1000
    ).toISOString();
    const authState = mfaEnabled ? 'mfa_pending' : 'mfa_setup';
    const device = parseUserAgent(req.get('user-agent') || '');
    const sessionRef = crypto.randomUUID();
    const persistent = Boolean(rememberMe && policy.persistentLoginEnabled);
    db.prepare(`
      INSERT INTO supabase_admin_sessions
        (session_hash, session_ref, user_id, auth_state, tokens_enc, created_at, last_seen_at,
         last_activity_at, expires_at, device, browser, operating_system, persistent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      hashValue(rawSessionToken),
      sessionRef,
      user.id,
      authState,
      encryptTotpSecret(JSON.stringify({
        access_token: authSession.access_token,
        refresh_token: authSession.refresh_token
      })),
      createdAt.toISOString(),
      createdAt.toISOString(),
      createdAt.toISOString(),
      expiresAt,
      device.device,
      device.browser,
      device.operatingSystem,
      persistent ? 1 : 0
    );
    try {
      await writeSecurityAudit({
        actorUserId: user.id,
        action: 'admin.session.created',
        entityId: sessionRef,
        afterData: {
          device: device.device,
          browser: device.browser,
          operating_system: device.operatingSystem,
          persistent
        },
        requestId: req.id || null
      });
    } catch (error) {
      db.prepare('DELETE FROM supabase_admin_sessions WHERE session_ref = ?').run(sessionRef);
      throw error;
    }
    setPersistentSessionCookie(res, rawSessionToken, expiresAt, persistent);
    return { authState, expiresAt, sessionRef };
  }

  function prepareVerifiedSession(session) {
    const rawSessionToken = crypto.randomBytes(32).toString('base64url');
    return {
      rawSessionToken,
      sessionHash: hashValue(rawSessionToken),
      tokensEnc: encryptTotpSecret(JSON.stringify({
        access_token: session.authSession.access_token,
        refresh_token: session.authSession.refresh_token
      })),
      sessionRef: session.sessionRef,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt,
      expiresAt: session.expiresAt,
      device: session.device,
      browser: session.browser,
      operatingSystem: session.operatingSystem,
      persistent: session.persistent
    };
  }

  function persistVerifiedSession(session, rotation) {
    db.prepare('DELETE FROM supabase_admin_sessions WHERE session_hash = ?')
      .run(session.sessionHash);
    db.prepare('DELETE FROM admin_step_up_sessions WHERE session_hash = ?')
      .run(session.sessionHash);
    db.prepare(`
      INSERT INTO supabase_admin_sessions
        (session_hash, session_ref, user_id, auth_state, tokens_enc, created_at, last_seen_at,
         last_activity_at, expires_at, device, browser, operating_system, persistent)
      VALUES (?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      rotation.sessionHash,
      rotation.sessionRef,
      session.userId,
      rotation.tokensEnc,
      rotation.createdAt,
      now().toISOString(),
      rotation.lastActivityAt,
      rotation.expiresAt,
      rotation.device,
      rotation.browser,
      rotation.operatingSystem,
      rotation.persistent ? 1 : 0
    );
  }

  async function requireMfaState(req, res, expectedState) {
    const session = await getSession(req);
    if (!session) {
      res.status(401).json({ error: 'unauthorized' });
      return null;
    }
    if (session.authState !== expectedState) {
      res.status(401).json({ error: 'unauthorized' });
      return null;
    }
    return session;
  }

  async function login(req, res) {
    const parsed = loginOptionsSchema.safeParse(req.body);
    if (!parsed.success) {
      await writeSecurityAudit({
        action: 'admin.session.login_failed',
        afterData: { reason: 'invalid_request' },
        requestId: req.id || null
      });
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    const { email, password, rememberMe } = parsed.data;

    const authClient = createAuthClient();
    const result = await authClient.auth.signInWithPassword({ email, password });
    if (result.error && !isExpiredAuthError(result.error)) throw result.error;
    if (result.error || !result.data.user || !result.data.session) {
      await writeSecurityAudit({
        action: 'admin.session.login_failed',
        afterData: { reason: 'invalid_credentials' },
        requestId: req.id || null
      });
      return res.status(401).json({ error: 'invalid_credentials' });
    }

    const profile = await loadProfile(result.data.user.id);
    if (!profile) {
      const signOutResult = await authClient.auth.signOut({ scope: 'local' });
      if (signOutResult.error) logger.error('Failed to clear non-admin Supabase login:', signOutResult.error);
      await writeSecurityAudit({
        actorUserId: result.data.user.id,
        action: 'admin.session.login_failed',
        afterData: { reason: 'inactive_or_unprovisioned_account' },
        requestId: req.id || null
      });
      return res.status(401).json({ error: 'invalid_credentials' });
    }

    const security = db.prepare(`
      SELECT totp_enabled
      FROM supabase_admin_security
      WHERE user_id = ?
    `).get(result.data.user.id);
    const session = await startSession(
      result.data.user,
      result.data.session,
      Boolean(security?.totp_enabled),
      res,
      req,
      rememberMe
    );
    return res.json({
      authenticated: false,
      mfaState: session.authState,
      expiresAt: session.expiresAt,
      user: {
        id: result.data.user.id,
        username: result.data.user.email || email,
        email: result.data.user.email || email,
        role: profile.role,
        mfaEnabled: Boolean(security?.totp_enabled)
      }
    });
  }

  async function setupMfa(req, res) {
    const session = await requireMfaState(req, res, 'mfa_setup');
    if (!session) return;
    const security = db.prepare(`
      SELECT totp_secret_enc, totp_enabled
      FROM supabase_admin_security
      WHERE user_id = ?
    `).get(session.userId);
    if (security?.totp_enabled) return res.status(409).json({ error: 'mfa_already_enabled' });

    const secret = security?.totp_secret_enc
      ? decryptTotpSecret(security.totp_secret_enc)
      : createTotpSecret();
    const updatedAt = now().toISOString();
    db.prepare(`
      INSERT INTO supabase_admin_security
        (user_id, totp_secret_enc, totp_enabled, totp_last_step, created_at, updated_at)
      VALUES (?, ?, 0, -1, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        totp_secret_enc = excluded.totp_secret_enc,
        updated_at = excluded.updated_at
    `).run(session.userId, encryptTotpSecret(secret), updatedAt, updatedAt);
    const uri = createTotpUri(session.user.email || session.user.username, secret);
    return res.json({
      secret,
      otpauthUrl: uri,
      qrCode: await createTotpQrCode(uri)
    });
  }

  async function confirmMfa(req, res) {
    const session = await requireMfaState(req, res, 'mfa_setup');
    if (!session) return;
    const parsed = mfaConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      await writeSecurityAudit({
        actorUserId: session.userId,
        action: 'admin.session.mfa_failed',
        entityId: session.sessionRef,
        afterData: { reason: 'invalid_request' },
        requestId: req.id || null
      });
      return res.status(422).json({
        error: 'invalid_mfa_code',
        message: 'Authenticator code must contain exactly 6 digits.'
      });
    }
    const security = db.prepare(`
      SELECT totp_secret_enc, totp_enabled, totp_last_step
      FROM supabase_admin_security
      WHERE user_id = ?
    `).get(session.userId);
    if (!security || security.totp_enabled || !security.totp_secret_enc) {
      return res.status(409).json({ error: 'mfa_setup_unavailable' });
    }

    try {
      const secret = decryptTotpSecret(security.totp_secret_enc);
      const step = findTotpStep(secret, parsed.data.code, now().getTime(), security.totp_last_step);
      if (step === null) {
        await writeSecurityAudit({
          actorUserId: session.userId,
          action: 'admin.session.mfa_failed',
          entityId: session.sessionRef,
          afterData: { reason: 'invalid_code' },
          requestId: req.id || null
        });
        return res.status(422).json({ error: 'invalid_mfa_code' });
      }

      const recoveryCodes = createRecoveryCodes();
      const createdAt = now().toISOString();
      const rotation = prepareVerifiedSession(session);
      db.transaction(() => {
        db.prepare(`
          UPDATE supabase_admin_security
          SET totp_enabled = 1, totp_last_step = ?, updated_at = ?
          WHERE user_id = ?
        `).run(step, createdAt, session.userId);
        db.prepare('DELETE FROM supabase_admin_recovery_codes WHERE user_id = ?')
          .run(session.userId);
        const insert = db.prepare(`
          INSERT INTO supabase_admin_recovery_codes (id, user_id, code_hash, created_at)
          VALUES (?, ?, ?, ?)
        `);
        recoveryCodes.forEach((code) =>
          insert.run(crypto.randomUUID(), session.userId, hashRecoveryCode(code), createdAt)
        );
        persistVerifiedSession(session, rotation);
      })();
      setPersistentSessionCookie(
        res,
        rotation.rawSessionToken,
        rotation.expiresAt,
        rotation.persistent
      );
      await writeSecurityAudit({
        actorUserId: session.userId,
        action: 'admin.session.mfa_verified',
        entityId: session.sessionRef,
        requestId: req.id || null
      });
      return res.json({ mfaEnabled: true, recoveryCodes, expiresAt: rotation.expiresAt });
    } catch (error) {
      logger.error('Failed to enable Supabase admin MFA:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  }

  async function verifyMfa(req, res) {
    const session = await requireMfaState(req, res, 'mfa_pending');
    if (!session) return;
    const parsed = mfaVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      await writeSecurityAudit({
        actorUserId: session.userId,
        action: 'admin.session.mfa_failed',
        entityId: session.sessionRef,
        afterData: { reason: 'invalid_request' },
        requestId: req.id || null
      });
      return res.status(422).json({
        error: 'invalid_mfa_code',
        message: 'Enter a 6-digit authenticator code or a recovery code in XXXXX-XXXXX format.'
      });
    }
    const security = db.prepare(`
      SELECT totp_secret_enc, totp_enabled, totp_last_step
      FROM supabase_admin_security
      WHERE user_id = ?
    `).get(session.userId);
    if (!security?.totp_enabled || !security.totp_secret_enc) {
      return res.status(401).json({ error: 'invalid_mfa_code' });
    }

    try {
      const secret = decryptTotpSecret(security.totp_secret_enc);
      const step = findTotpStep(secret, parsed.data.code, now().getTime(), security.totp_last_step);
      let valid = step !== null;
      if (step === null) {
        const codeHash = hashRecoveryCode(parsed.data.code);
        const recoveryCode = db.prepare(`
          SELECT id FROM supabase_admin_recovery_codes
          WHERE user_id = ? AND code_hash = ? AND used_at IS NULL
        `).get(session.userId, codeHash);
        if (recoveryCode) {
          valid = db.prepare(`
            UPDATE supabase_admin_recovery_codes
            SET used_at = ?
            WHERE id = ? AND used_at IS NULL
          `).run(now().toISOString(), recoveryCode.id).changes === 1;
        }
      }
      if (!valid) {
        await writeSecurityAudit({
          actorUserId: session.userId,
          action: 'admin.session.mfa_failed',
          entityId: session.sessionRef,
          afterData: { reason: 'invalid_code' },
          requestId: req.id || null
        });
        return res.status(401).json({ error: 'invalid_mfa_code' });
      }

      const verifiedAt = now().toISOString();
      const rotation = prepareVerifiedSession(session);
      db.transaction(() => {
        if (step !== null) {
          db.prepare(`
            UPDATE supabase_admin_security
            SET totp_last_step = ?, updated_at = ?
            WHERE user_id = ?
          `).run(step, verifiedAt, session.userId);
        }
        persistVerifiedSession(session, rotation);
      })();
      setPersistentSessionCookie(
        res,
        rotation.rawSessionToken,
        rotation.expiresAt,
        rotation.persistent
      );
      await writeSecurityAudit({
        actorUserId: session.userId,
        action: 'admin.session.mfa_verified',
        entityId: session.sessionRef,
        requestId: req.id || null
      });
      return res.json({
        authenticated: true,
        expiresAt: rotation.expiresAt,
        user: { ...session.user, mfaEnabled: true }
      });
    } catch (error) {
      logger.error('Failed to verify Supabase admin MFA:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  }

  async function listAdminUsers({ page, limit }) {
    const profileResult = await adminClient.from('admin_profiles')
      .select('id,display_name,role_key,is_active,created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range((page - 1) * limit, page * limit - 1);
    if (profileResult.error) {
      const error = new Error(`Supabase admin directory lookup failed: ${profileResult.error.message}`);
      error.cause = profileResult.error;
      throw error;
    }
    if (!Array.isArray(profileResult.data) || !Number.isInteger(profileResult.count)) {
      throw new Error('Supabase admin directory returned an invalid result.');
    }

    const rolesResult = await adminClient.from('roles').select('role_key,name');
    if (rolesResult.error) {
      const error = new Error(`Supabase admin roles lookup failed: ${rolesResult.error.message}`);
      error.cause = rolesResult.error;
      throw error;
    }
    if (!Array.isArray(rolesResult.data)) {
      throw new Error('Supabase admin roles lookup returned an invalid result.');
    }
    const roleNames = new Map(rolesResult.data.map((role) => [role.role_key, role.name]));
    const users = await Promise.all(profileResult.data.map(async (profile) => {
      const result = await adminClient.auth.admin.getUserById(profile.id);
      if (result.error) {
        const error = new Error(`Supabase admin identity lookup failed: ${result.error.message}`);
        error.cause = result.error;
        throw error;
      }
      const authUser = result.data?.user;
      const role = ROLE_KEYS[profile.role_key];
      const roleName = roleNames.get(profile.role_key);
      if (!authUser || typeof authUser.email !== 'string' || !role || !roleName) {
        throw new Error('Supabase admin directory contains an incomplete profile.');
      }
      return {
        id: profile.id,
        email: authUser.email,
        displayName: profile.display_name,
        roleKey: profile.role_key,
        role,
        roleName,
        active: Boolean(profile.is_active),
        createdAt: profile.created_at
      };
    }));
    return { users, total: profileResult.count };
  }

  async function listAdminRoles() {
    const result = await adminClient.from('roles')
      .select('role_key,name,description,is_system')
      .order('name', { ascending: true });
    if (result.error) {
      const error = new Error(`Supabase admin role list failed: ${result.error.message}`);
      error.cause = result.error;
      throw error;
    }
    if (!Array.isArray(result.data)) throw new Error('Supabase admin role list returned an invalid result.');
    return result.data
      .filter((role) => ROLE_KEYS[role.role_key])
      .map((role) => ({
        roleKey: role.role_key,
        name: role.name,
        description: role.description,
        system: Boolean(role.is_system)
      }));
  }

  async function removeInvitedUser(userId) {
    try {
      const result = await adminClient.auth.admin.deleteUser(userId);
      if (result.error) {
        logger.error('Failed to remove an invited Supabase user after profile creation failed:', result.error);
        return false;
      }
      return true;
    } catch (error) {
      logger.error('Failed to remove an invited Supabase user after profile creation failed:', error);
      return false;
    }
  }

  async function inviteAdminUser(req, res) {
    const parsed = inviteAdminUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        data: null,
        error: { code: 'invalid_profile', message: 'Provide a valid email, display name, and role.' },
        meta: null
      });
    }

    try {
      const roleResult = await adminClient.from('roles')
        .select('role_key')
        .eq('role_key', parsed.data.roleKey)
        .maybeSingle();
      if (roleResult.error) throw roleResult.error;
      if (!roleResult.data) {
        return res.status(400).json({
          data: null,
          error: { code: 'invalid_profile', message: 'The selected administrator role is unavailable.' },
          meta: null
        });
      }

      const inviteResult = await adminClient.auth.admin.inviteUserByEmail(parsed.data.email, {
        data: { display_name: parsed.data.displayName }
      });
      if (inviteResult.error) {
        logger.error('Supabase administrator invitation failed:', inviteResult.error);
        const details = getUserManagementError(inviteResult.error);
        return res.status(details.status).json({ data: null, error: details, meta: null });
      }

      const invitedUser = inviteResult.data?.user;
      if (!invitedUser?.id) throw new Error('Supabase invitation returned no user identity.');
      const profileResult = await adminClient.rpc('create_admin_profile_with_audit', {
        p_actor_user_id: req.adminUser.id,
        p_user_id: invitedUser.id,
        p_display_name: parsed.data.displayName,
        p_role_key: parsed.data.roleKey,
        p_request_id: req.id || null
      });
      const profile = Array.isArray(profileResult.data)
        ? profileResult.data[0]
        : profileResult.data;
      if (profileResult.error || !profile || profile.id !== invitedUser.id) {
        const cleanupSucceeded = await removeInvitedUser(invitedUser.id);
        if (profileResult.error) logger.error('Supabase administrator profile creation failed:', profileResult.error);
        else logger.error('Supabase administrator profile creation returned an invalid result.');
        if (!cleanupSucceeded) {
          return res.status(503).json({
            data: null,
            error: {
              code: 'invited_user_cleanup_failed',
              message: 'The profile could not be created; remove the pending identity in Supabase before retrying.'
            },
            meta: null
          });
        }
        const details = getUserManagementError(profileResult.error);
        return res.status(details.status).json({ data: null, error: details, meta: null });
      }

      return res.status(201).json({
        data: {
          id: profile.id,
          email: parsed.data.email,
          displayName: profile.display_name,
          roleKey: profile.role_key,
          role: ROLE_KEYS[profile.role_key],
          active: Boolean(profile.is_active),
          createdAt: profile.created_at
        },
        error: null,
        meta: null
      });
    } catch (error) {
      logger.error('Supabase administrator invitation could not be completed:', error);
      const details = getUserManagementError(error);
      return res.status(details.status).json({ data: null, error: details, meta: null });
    }
  }

  async function updateAdminUser(req, res) {
    const parsedParams = updateAdminUserParamsSchema.safeParse(req.params);
    const parsedBody = updateAdminUserBodySchema.safeParse(req.body);
    if (!parsedParams.success || !parsedBody.success) {
      return res.status(400).json({
        data: null,
        error: { code: 'invalid_profile', message: 'Provide a valid administrator ID and at least one valid field.' },
        meta: null
      });
    }

    try {
      const result = await adminClient.rpc('update_admin_profile_with_audit', {
        p_actor_user_id: req.adminUser.id,
        p_user_id: parsedParams.data.id,
        p_display_name: parsedBody.data.displayName ?? null,
        p_role_key: parsedBody.data.roleKey ?? null,
        p_is_active: parsedBody.data.active ?? null,
        p_request_id: req.id || null
      });
      if (result.error) {
        logger.error('Supabase administrator profile update failed:', result.error);
        const details = getUserManagementError(result.error);
        return res.status(details.status).json({ data: null, error: details, meta: null });
      }
      const profile = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!profile || profile.id !== parsedParams.data.id) {
        throw new Error('Supabase administrator profile update returned an invalid result.');
      }
      if (!profile.is_active) {
        const revokedSessions = archiveUserSessions(profile.id, 'account_disabled', req.adminUser.id);
        if (revokedSessions.length) {
          await writeSecurityAudit({
            actorUserId: req.adminUser.id,
            action: 'admin.session.account_disabled',
            entityId: profile.id,
            afterData: { revoked_session_count: revokedSessions.length },
            requestId: req.id || null
          });
        }
      }
      return res.json({
        data: {
          id: profile.id,
          displayName: profile.display_name,
          roleKey: profile.role_key,
          role: ROLE_KEYS[profile.role_key],
          active: Boolean(profile.is_active),
          updatedAt: profile.updated_at
        },
        error: null,
        meta: null
      });
    } catch (error) {
      logger.error('Supabase administrator profile update could not be completed:', error);
      const details = getUserManagementError(error);
      return res.status(details.status).json({ data: null, error: details, meta: null });
    }
  }

  function requireSecurityPermission(permission) {
    return (req, res, next) => {
      if (req.adminUser?.permissions?.includes(permission)) return next();
      return res.status(403).json({ error: 'forbidden' });
    };
  }

  async function listSessions(req) {
    const policy = getSecurityPolicy();
    const nowTime = now().getTime();
    const activeRows = db.prepare(`
      SELECT session_hash, session_ref, user_id, created_at, last_seen_at,
        last_activity_at, expires_at, device, browser, operating_system, persistent
      FROM supabase_admin_sessions
    `).all();
    const expiredRows = activeRows.filter((row) => {
      const createdAt = Date.parse(row.created_at);
      const lastActivityAt = Date.parse(row.last_activity_at || row.last_seen_at);
      const expiresAt = Date.parse(row.expires_at);
      return !Number.isFinite(createdAt) || !Number.isFinite(lastActivityAt) ||
        !Number.isFinite(expiresAt) ||
        createdAt + policy.maximumSessionLifetimeHours * 60 * 60 * 1000 <= nowTime ||
        lastActivityAt + policy.inactivityTimeoutMinutes * 60 * 1000 <= nowTime ||
        expiresAt <= nowTime;
    });
    for (const row of expiredRows) {
      const createdAt = Date.parse(row.created_at);
      const reason = !Number.isFinite(createdAt) ||
        createdAt + policy.maximumSessionLifetimeHours * 60 * 60 * 1000 <= nowTime ||
        Date.parse(row.expires_at) <= nowTime
        ? 'maximum_lifetime'
        : 'inactivity';
      archiveSession(row, 'expired');
      await writeSecurityAudit({
        action: 'admin.session.expired',
        entityId: row.session_ref,
        afterData: { reason, user_id: row.user_id },
        requestId: req.id || null
      });
    }

    const cutoff = new Date(
      now().getTime() - policy.sessionHistoryRetentionDays * 24 * 60 * 60 * 1000
    ).toISOString();
    const pruned = db.prepare(`
      DELETE FROM supabase_admin_session_history
      WHERE ended_at < ?
    `).run(cutoff).changes;
    if (pruned) {
      await writeSecurityAudit({
        action: 'admin.session.history_pruned',
        afterData: {
          deleted_session_count: pruned,
          retention_days: policy.sessionHistoryRetentionDays
        },
        requestId: req.id || null
      });
    }

    const scope = req.query.scope === 'all' ? 'all' : 'mine';
    const canManageAll = req.adminUser.permissions.includes('security.sessions.manage_all');
    if (scope === 'all' && !canManageAll) {
      const error = new Error('Viewing all administrator sessions is not permitted.');
      error.status = 403;
      throw error;
    }

    const allSessions = scope === 'all';
    const activeFilter = allSessions ? '' : 'WHERE user_id = ?';
    const historyFilter = allSessions ? '' : 'WHERE user_id = ?';
    const query = `
      SELECT * FROM (
        SELECT session_ref, user_id, created_at, last_activity_at, expires_at,
          NULL AS ended_at, 'active' AS status, device, browser, operating_system,
          persistent, auth_state
        FROM supabase_admin_sessions
        ${activeFilter}
        UNION ALL
        SELECT session_ref, user_id, created_at, last_activity_at, expires_at,
          ended_at, status, device, browser, operating_system, persistent,
          'verified' AS auth_state
        FROM supabase_admin_session_history
        ${historyFilter}
      )
      ORDER BY COALESCE(last_activity_at, ended_at) DESC
      LIMIT 100
    `;
    const rows = allSessions
      ? db.prepare(query).all()
      : db.prepare(query).all(req.adminUser.id, req.adminUser.id);
    const userIds = Array.from(new Set(rows.map((row) => row.user_id)));
    const labels = new Map([[req.adminUser.id, {
      email: req.adminUser.email,
      displayName: req.adminUser.displayName
    }]]);
    if (allSessions) {
      await Promise.all(userIds.filter((userId) => !labels.has(userId)).map(async (userId) => {
        const result = await adminClient.auth.admin.getUserById(userId);
        if (result.error) {
          const error = new Error(`Administrator identity lookup failed: ${result.error.message}`);
          error.cause = result.error;
          throw error;
        }
        labels.set(userId, {
          email: result.data?.user?.email || '',
          displayName: result.data?.user?.user_metadata?.display_name || ''
        });
      }));
    }
    return {
      scope,
      items: rows.map((row) => ({
        sessionRef: row.session_ref,
        userId: row.user_id,
        email: labels.get(row.user_id)?.email || '',
        displayName: labels.get(row.user_id)?.displayName || '',
        device: row.device,
        browser: row.browser,
        operatingSystem: row.operating_system,
        createdAt: row.created_at,
        lastActivityAt: row.last_activity_at,
        expiresAt: row.expires_at,
        endedAt: row.ended_at,
        status: row.status,
        authState: row.auth_state,
        persistent: Boolean(row.persistent),
        current: row.status === 'active' && row.session_ref === req.adminSession.sessionRef
      }))
    };
  }

  async function listSecurityEvents(req) {
    const readAll = req.adminUser.permissions.includes('audit.read');
    const readEntity = async (entityType) => {
      let query = adminClient.from('audit_logs')
        .select('id,actor_user_id,action,entity_type,entity_id,before_data,after_data,request_id,created_at')
        .eq('entity_type', entityType)
        .order('created_at', { ascending: false })
        .limit(50);
      if (!readAll) query = query.eq('actor_user_id', req.adminUser.id);
      const result = await query;
      if (result.error) {
        const error = new Error(`Security event lookup failed: ${result.error.message}`);
        error.cause = result.error;
        throw error;
      }
      return Array.isArray(result.data) ? result.data : [];
    };
    const groups = await Promise.all([
      readEntity('admin_session'),
      readEntity('admin_security_policy')
    ]);
    return groups.flat()
      .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
      .slice(0, 50);
  }

  async function revokeSession(req, res) {
    const parsed = sessionRefParamsSchema.safeParse(req.params);
    if (!parsed.success) return res.status(422).json({ error: 'invalid_session' });
    const row = db.prepare(`
      SELECT session_hash, session_ref, user_id, auth_state, tokens_enc, created_at,
        last_seen_at, last_activity_at, expires_at, device, browser, operating_system,
        persistent
      FROM supabase_admin_sessions
      WHERE session_ref = ?
    `).get(parsed.data.sessionRef);
    if (!row) return res.status(404).json({ error: 'session_not_found' });
    const canManageAll = req.adminUser.permissions.includes('security.sessions.manage_all');
    if (row.user_id !== req.adminUser.id && !canManageAll) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const current = row.session_hash === req.adminSession.sessionHash;
    await writeSecurityAudit({
      actorUserId: req.adminUser.id,
      action: 'admin.session.revocation_requested',
      entityId: row.session_ref,
      afterData: { target_user_id: row.user_id, current_session: current },
      requestId: req.id || null
    });
    archiveSession(row, 'revoked', req.adminUser.id);
    if (current) clearSessionCookie(res);

    let supabaseTokenRevoked = false;
    try {
      const tokens = JSON.parse(decryptTotpSecret(row.tokens_enc));
      const authClient = createAuthClient();
      const sessionResult = await authClient.auth.setSession(tokens);
      if (!sessionResult.error) {
        const signOutResult = await authClient.auth.signOut({ scope: 'local' });
        supabaseTokenRevoked = !signOutResult.error;
        if (signOutResult.error) logger.error('Supabase token sign-out failed after application session revocation.');
      } else {
        logger.error('Supabase session could not be restored for token sign-out after application session revocation.');
      }
    } catch (error) {
      logger.error('Supabase token sign-out failed after application session revocation:', error);
    }

    await writeSecurityAudit({
      actorUserId: req.adminUser.id,
      action: 'admin.session.revoked',
      entityId: row.session_ref,
      afterData: {
        target_user_id: row.user_id,
        current_session: current,
        supabase_token_revoked: supabaseTokenRevoked
      },
      requestId: req.id || null
    });
    return res.json({
      revoked: true,
      current,
      supabaseTokenRevoked
    });
  }

  async function updateSecurityPolicy(req, res) {
    const parsed = securityPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ error: 'invalid_security_policy' });
    }
    const before = getSecurityPolicy();
    const proposed = {
      ...parsed.data,
      updatedByUserId: req.adminUser.id
    };
    await writeSecurityAudit({
      actorUserId: req.adminUser.id,
      action: 'admin.security.policy_update_requested',
      entityType: 'admin_security_policy',
      entityId: '1',
      beforeData: before,
      afterData: proposed,
      requestId: req.id || null
    });
    const updatedAt = now().toISOString();
    db.prepare(`
      UPDATE admin_security_policies
      SET inactivity_timeout_minutes = ?,
          maximum_session_lifetime_hours = ?,
          session_history_retention_days = ?,
          persistent_login_enabled = ?,
          updated_at = ?,
          updated_by_user_id = ?
      WHERE policy_id = 1
    `).run(
      parsed.data.inactivityTimeoutMinutes,
      parsed.data.maximumSessionLifetimeHours,
      parsed.data.sessionHistoryRetentionDays,
      parsed.data.persistentLoginEnabled ? 1 : 0,
      updatedAt,
      req.adminUser.id
    );
    const policy = getSecurityPolicy();
    await writeSecurityAudit({
      actorUserId: req.adminUser.id,
      action: 'admin.security.policy_updated',
      entityType: 'admin_security_policy',
      entityId: '1',
      beforeData: before,
      afterData: policy,
      requestId: req.id || null
    });
    return res.json({ data: policy });
  }

  const router = express.Router();
  router.get('/config', limiters.admin, (req, res) =>
    res.json({ provider: 'supabase', loginField: 'email' }));
  router.post('/step-up', limiters.stepUp, requireAllowedOrigin, requireAdmin,
    async (req, res) => {
      try {
        return await verifyStepUp(req, res, { db, createAuthClient, now, logger });
      } catch (error) {
        logger.error('Failed to verify administrator step-up authentication:', error);
        return res.status(503).json({
          error: 'step_up_unavailable',
          message: 'Additional verification is temporarily unavailable.'
        });
      }
    });
  router.post('/login', limiters.login, requireAllowedOrigin, async (req, res) => {
    try {
      return await login(req, res);
    } catch (error) {
      logger.error('Supabase admin login failed:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });
  router.get('/session', limiters.admin, async (req, res) => {
    try {
      const session = await getSession(req);
      return res.json({
        provider: 'supabase',
        authenticated: Boolean(session && session.authState === 'verified' && session.user.mfaEnabled),
        mfaState: session ? session.authState : null,
        expiresAt: session ? session.expiresAt : null,
        idleTimeoutMinutes: session ? session.idleTimeoutMinutes : null,
        user: session ? session.user : null
      });
    } catch (error) {
      logger.error('Failed to check Supabase admin session:', error);
      return res.status(503).json({ error: 'auth_service_unavailable' });
    }
  });
  router.post('/logout', limiters.admin, requireAllowedOrigin, async (req, res) => {
    clearSessionCookie(res);
    try {
      const session = await getSession(req);
      let signOutError = null;
      if (session) {
        const row = db.prepare(`
          SELECT session_hash, session_ref, user_id, created_at, last_seen_at,
            last_activity_at, expires_at, device, browser, operating_system, persistent
          FROM supabase_admin_sessions
          WHERE session_hash = ?
        `).get(session.sessionHash);
        if (row) archiveSession(row, 'signed_out', session.userId);
        const result = await session.authClient.auth.signOut({ scope: 'local' });
        signOutError = result.error;
        await writeSecurityAudit({
          actorUserId: session.userId,
          action: 'admin.session.signed_out',
          entityId: session.sessionRef,
          afterData: { supabase_token_revoked: !signOutError },
          requestId: req.id || null
        });
      }
      if (signOutError) {
        logger.error('Supabase admin sign-out failed:', signOutError);
        return res.status(503).json({ error: 'auth_service_unavailable' });
      }
      return res.status(204).end();
    } catch (error) {
      logger.error('Failed to sign out Supabase admin:', error);
      return res.status(503).json({ error: 'auth_service_unavailable' });
    }
  });
  router.post('/activity', limiters.admin, requireAllowedOrigin, requireAdmin, (req, res) => {
    const updated = db.prepare(`
      UPDATE supabase_admin_sessions
      SET last_activity_at = ?
      WHERE session_hash = ? AND session_ref = ? AND auth_state = 'verified'
    `).run(now().toISOString(), req.adminSession.sessionHash, req.adminSession.sessionRef);
    if (updated.changes !== 1) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'unauthorized' });
    }
    return res.status(204).end();
  });
  router.get('/sessions', limiters.admin, requireAdmin,
    requireSecurityPermission('security.sessions.read'), async (req, res) => {
      try {
        return res.json(await listSessions(req));
      } catch (error) {
        if (error.status === 403) return res.status(403).json({ error: 'forbidden' });
        logger.error('Failed to list administrator sessions:', error);
        return res.status(503).json({ error: 'session_list_unavailable' });
      }
    });
  router.post('/sessions/:sessionRef/revoke', limiters.users, requireAllowedOrigin, requireAdmin,
    requireSecurityPermission('security.sessions.revoke'), requireAdminStepUp,
    async (req, res) => {
      try {
        return await revokeSession(req, res);
      } catch (error) {
        logger.error('Failed to revoke administrator session:', error);
        return res.status(503).json({ error: 'session_revocation_unavailable' });
      }
    });
  router.get('/security/events', limiters.admin, requireAdmin,
    requireSecurityPermission('security.sessions.read'), async (req, res) => {
      try {
        return res.json({ items: await listSecurityEvents(req) });
      } catch (error) {
        logger.error('Failed to list administrator security events:', error);
        return res.status(503).json({ error: 'security_events_unavailable' });
      }
    });
  router.get('/security/policy', limiters.admin, requireAdmin,
    requireRoles('owner'), requireSecurityPermission('security.policy.manage'), (req, res) => {
      try {
        return res.json({ data: getSecurityPolicy() });
      } catch (error) {
        logger.error('Failed to read administrator security policy:', error);
        return res.status(503).json({ error: 'security_policy_unavailable' });
      }
    });
  router.put('/security/policy', limiters.users, requireAllowedOrigin, requireAdmin,
    requireRoles('owner'), requireSecurityPermission('security.policy.manage'),
    requireAdminStepUp, async (req, res) => {
      try {
        return await updateSecurityPolicy(req, res);
      } catch (error) {
        logger.error('Failed to update administrator security policy:', error);
        return res.status(503).json({ error: 'security_policy_update_unavailable' });
      }
    });
  router.post('/mfa/setup', limiters.enrollment, requireAllowedOrigin, async (req, res) => {
    try {
      return await setupMfa(req, res);
    } catch (error) {
      logger.error('Failed to initialize Supabase admin MFA:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });
  router.post('/mfa/confirm', limiters.enrollment, requireAllowedOrigin, async (req, res) => {
    try {
      return await confirmMfa(req, res);
    } catch (error) {
      logger.error('Failed to confirm Supabase admin MFA:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });
  router.post('/mfa/verify', limiters.challenge, requireAllowedOrigin, async (req, res) => {
    try {
      return await verifyMfa(req, res);
    } catch (error) {
      logger.error('Failed to verify Supabase admin MFA:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  router.get('/users', limiters.admin, requireAdmin, requireRoles('owner'), async (req, res) => {
    const parsedQuery = userListQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return res.status(400).json({
        data: null,
        error: { code: 'invalid_query', message: 'Page and limit must be valid positive integers.' },
        meta: null
      });
    }
    try {
      const result = await listAdminUsers(parsedQuery.data);
      return res.json({
        data: result.users,
        error: null,
        meta: { page: parsedQuery.data.page, limit: parsedQuery.data.limit, total: result.total }
      });
    } catch (error) {
      logger.error('Failed to list Supabase admin users:', error);
      return res.status(503).json({
        data: null,
        error: { code: 'user_directory_unavailable', message: 'Unable to load administrator accounts.' },
        meta: null
      });
    }
  });
  router.get('/roles', limiters.admin, requireAdmin, requireRoles('owner'), async (req, res) => {
    try {
      return res.json({ data: await listAdminRoles(), error: null, meta: null });
    } catch (error) {
      logger.error('Failed to list Supabase admin roles:', error);
      return res.status(503).json({
        data: null,
        error: { code: 'role_list_unavailable', message: 'Unable to load administrator roles.' },
        meta: null
      });
    }
  });
  router.post('/users', limiters.users, requireAllowedOrigin, requireAdmin,
    requireRoles('owner'), requireAdminStepUp, inviteAdminUser);
  router.patch('/users/:id', limiters.users, requireAllowedOrigin, requireAdmin,
    requireRoles('owner'), requireAdminStepUp, updateAdminUser);

  return Object.freeze({
    getSession,
    loadProfile,
    checkConnection,
    router
  });
}

module.exports = { createSupabaseAdminAuth };
