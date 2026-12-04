'use strict';

const express = require('express');
const { MatrixChatError } = require('../services/matrixChat');

const DEVICE_ID_PATTERN = /^[A-Za-z0-9._=-]{1,32}$/;
const PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIRECTORY_QUERY_PATTERN = /^[\p{L}\p{N} .'-]{0,80}$/u;

function createMatrixChatRouter({
  service,
  limiter,
  requireAllowedOrigin,
  requireAdmin,
  listActiveProfiles,
  findActiveProfile,
  logger = console
}) {
  if (!service || !limiter || typeof requireAllowedOrigin !== 'function' ||
      typeof requireAdmin !== 'function' ||
      typeof listActiveProfiles !== 'function' ||
      typeof findActiveProfile !== 'function') {
    throw new TypeError('Matrix chat routes require a service and admin middleware.');
  }

  const router = express.Router();

  router.get('/api/admin/chat/contacts', limiter, requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!DIRECTORY_QUERY_PATTERN.test(query)) {
      return res.status(422).json({ error: 'invalid_search_query' });
    }
    if (!service.isConfigured()) {
      return res.status(503).json({ error: 'chat_not_configured' });
    }

    try {
      const profiles = await listActiveProfiles(query);
      const needle = query.toLocaleLowerCase();
      const items = profiles
        .filter((profile) => profile.isActive === true &&
          profile.id.toLowerCase() !== req.adminUser.id.toLowerCase())
        .filter((profile) => !needle ||
          String(profile.displayName || '').toLocaleLowerCase().includes(needle))
        .slice(0, 100)
        .map((profile) => ({
          id: profile.id,
          displayName: typeof profile.displayName === 'string' && profile.displayName.trim()
            ? profile.displayName.trim().slice(0, 80)
            : 'RAFA team member',
          role: typeof profile.role === 'string' ? profile.role : ''
        }));
      return res.json({ items });
    } catch {
      logger.error('Matrix chat contact directory lookup failed.');
      return res.status(503).json({ error: 'chat_directory_unavailable' });
    }
  });

  router.post('/api/admin/chat/contacts/:profileId/prepare', limiter,
    requireAllowedOrigin, requireAdmin, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const profileId = req.params.profileId.toLowerCase();
      if (!PROFILE_ID_PATTERN.test(profileId) ||
          profileId === req.adminUser.id.toLowerCase()) {
        return res.status(422).json({ error: 'invalid_chat_contact' });
      }
      if (!service.isConfigured()) {
        return res.status(503).json({ error: 'chat_not_configured' });
      }

      try {
        const profile = await findActiveProfile(profileId);
        if (!profile || profile.isActive !== true) {
          return res.status(404).json({ error: 'chat_contact_unavailable' });
        }
        return res.json(await service.provisionProfile(profile));
      } catch (error) {
        if (error instanceof MatrixChatError) {
          if (error.status >= 500) {
            logger.error('Matrix chat contact provisioning failed.', { code: error.code });
          }
          return res.status(error.status).json({ error: error.code });
        }
        logger.error('Matrix chat contact provisioning failed.');
        return res.status(503).json({ error: 'chat_contact_unavailable' });
      }
    });

  router.post('/api/admin/chat/session', limiter, requireAllowedOrigin, requireAdmin,
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const deviceId = req.body?.deviceId;
      if (deviceId !== undefined &&
          (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId))) {
        return res.status(422).json({ error: 'invalid_device_id' });
      }

      try {
        const session = await service.issueUserSession(req.adminUser, deviceId);
        return res.json(session);
      } catch (error) {
        if (error instanceof MatrixChatError) {
          if (error.status >= 500) {
            logger.error('Matrix chat session issuance failed.', { code: error.code });
          }
          return res.status(error.status).json({ error: error.code });
        }
        logger.error('Matrix chat session issuance failed.');
        return res.status(503).json({ error: 'chat_service_unavailable' });
      }
    });

  return router;
}

module.exports = { createMatrixChatRouter };
