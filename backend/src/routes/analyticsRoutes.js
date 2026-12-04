'use strict';

const express = require('express');

const PERIODS = new Set([7, 30, 90, 365]);
const PUBLIC_PAGE_PATHS = new Set([
  '/',
  '/index.html',
  '/apparels.html',
  '/contact.html',
  '/cart.html'
]);

function createAnalyticsRouter({
  repository,
  adminLimiter,
  publicLimiter,
  requireAllowedOrigin,
  requireAdmin,
  requirePermission,
  logger = console
}) {
  if (!adminLimiter || !publicLimiter ||
      typeof requireAllowedOrigin !== 'function' ||
      typeof requireAdmin !== 'function' ||
      typeof requirePermission !== 'function') {
    throw new TypeError('Analytics routes require rate limits and authorization middleware.');
  }

  const router = express.Router();

  router.get('/api/admin/analytics', adminLimiter, requireAdmin,
    requirePermission('dashboard.read'), async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const rawDays = req.query.days === undefined ? '30' : req.query.days;
      const days = typeof rawDays === 'string' ? Number(rawDays) : NaN;
      if (!Number.isInteger(days) || !PERIODS.has(days)) {
        return res.status(422).json({
          error: { code: 'invalid_analytics_period', message: 'Choose a supported analytics period.' }
        });
      }
      if (!repository) {
        return res.status(503).json({
          error: { code: 'analytics_unavailable', message: 'Analytics are not configured.' }
        });
      }
      try {
        return res.json({
          data: await repository.getAnalytics(req.adminUser.id, days),
          error: null,
          meta: {}
        });
      } catch (error) {
        logger.error('Admin analytics could not be loaded.', {
          code: error.code || 'analytics_query_failed'
        });
        return res.status(503).json({
          error: { code: 'analytics_unavailable', message: 'Analytics are temporarily unavailable.' }
        });
      }
    });

  router.post('/api/public/analytics/page-view', publicLimiter, requireAllowedOrigin,
    async (req, res) => {
      if (!repository) {
        return res.status(503).json({ error: 'analytics_unavailable' });
      }
      const pagePath = req.body && typeof req.body === 'object' &&
        !Array.isArray(req.body) && Object.keys(req.body).length === 1
        ? req.body.pagePath
        : null;
      if (typeof pagePath !== 'string' || !PUBLIC_PAGE_PATHS.has(pagePath)) {
        return res.status(422).json({ error: 'invalid_analytics_page' });
      }
      try {
        await repository.recordWebsitePageView(pagePath);
        return res.sendStatus(204);
      } catch (error) {
        logger.error('Public website page view could not be recorded.', {
          code: error.code || 'website_analytics_write_failed'
        });
        return res.status(503).json({ error: 'analytics_unavailable' });
      }
    });

  return router;
}

module.exports = { createAnalyticsRouter };
