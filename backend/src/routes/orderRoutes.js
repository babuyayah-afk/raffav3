'use strict';

const express = require('express');
const {
  parseOrderListQuery,
  parseManualOrder,
  parseOrderAction,
  parseReturn,
  parseReturnDecision
} = require('../validators/orderValidator');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestId(req) {
  const value = req.get('x-request-id');
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function validId(parameter) {
  return (req, res, next) => {
    if (!UUID_PATTERN.test(req.params[parameter])) {
      return res.status(422).json({
        error: 'validation_failed',
        message: 'A valid apparel order or return ID is required.'
      });
    }
    return next();
  };
}

function requireAnyPermission(permissions) {
  return (req, res, next) => {
    const granted = new Set(req.adminUser?.permissions || []);
    if (permissions.some((permission) => granted.has(permission))) return next();
    return res.status(403).json({ error: 'forbidden' });
  };
}

function writeFailure(res, error, logger, operation) {
  if (error.code === '42501') {
    return res.status(403).json({
      error: 'forbidden',
      message: 'You do not have permission to change apparel orders or inventory.'
    });
  }
  if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
  if (error.code === 'P0001') {
    return res.status(409).json({
      error: 'order_conflict',
      message: error.cause?.message || 'The order or stock has changed. Refresh and try again.'
    });
  }
  if (error.code === '22023') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || 'The order details are invalid.'
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'Apparel orders are temporarily unavailable.'
  });
}

function createOrderRouter({
  repository,
  limiters,
  requireAdmin,
  requirePermission,
  logger = console
}) {
  if (!repository || !limiters?.admin || typeof requireAdmin !== 'function' ||
      typeof requirePermission !== 'function') {
    throw new TypeError('Order routes require a repository and admin middleware.');
  }
  const router = express.Router();
  const canReadOrders = requireAnyPermission([
    'apparel.orders.read',
    'apparel.orders.write'
  ]);
  const canReadOrder = requireAnyPermission([
    'apparel.orders.read',
    'apparel.orders.write',
    'apparel.returns.manage'
  ]);

  router.get('/api/admin/orders/options', limiters.admin, requireAdmin, canReadOrders, async (req, res) => {
    try {
      return res.json(await repository.listOptions(req.adminUser.id));
    } catch (error) {
      logger.error('Failed to list apparel order options:', error);
      return res.status(500).json({
        error: 'internal_error',
        message: 'Available apparel variants are temporarily unavailable.'
      });
    }
  });

  router.get('/api/admin/orders', limiters.admin, requireAdmin, canReadOrders, async (req, res) => {
    const parsed = parseOrderListQuery(req.query);
    if (parsed.errors) {
      return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
    }
    try {
      return res.json(await repository.listOrders(req.adminUser.id, parsed.value));
    } catch (error) {
      logger.error('Failed to list apparel orders:', error);
      return res.status(500).json({
        error: 'internal_error',
        message: 'Apparel orders are temporarily unavailable.'
      });
    }
  });

  router.get('/api/admin/orders/:orderId', limiters.admin, requireAdmin,
    validId('orderId'), canReadOrder, async (req, res) => {
      try {
        const order = await repository.getOrder(req.adminUser.id, req.params.orderId);
        return res.json(order);
      } catch (error) {
        return writeFailure(res, error, logger, 'load apparel order');
      }
    });

  router.post('/api/admin/orders', limiters.admin, requireAdmin,
    requirePermission('apparel.orders.write'), async (req, res) => {
      const parsed = parseManualOrder(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const order = await repository.createOrder(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json(order);
      } catch (error) {
        return writeFailure(res, error, logger, 'create apparel order');
      }
    });

  router.patch('/api/admin/orders/:orderId/status', limiters.admin, requireAdmin,
    validId('orderId'), requirePermission('apparel.orders.write'), async (req, res) => {
      const parsed = parseOrderAction(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const order = await repository.transitionOrder(
          req.adminUser.id, req.params.orderId, parsed.value, requestId(req)
        );
        return res.json(order);
      } catch (error) {
        return writeFailure(res, error, logger, 'update apparel order');
      }
    });

  router.post('/api/admin/orders/:orderId/returns', limiters.admin, requireAdmin,
    validId('orderId'), requirePermission('apparel.returns.manage'), async (req, res) => {
      const parsed = parseReturn(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const order = await repository.createReturn(
          req.adminUser.id, req.params.orderId, parsed.value, requestId(req)
        );
        return res.status(201).json(order);
      } catch (error) {
        return writeFailure(res, error, logger, 'create apparel return');
      }
    });

  router.patch('/api/admin/returns/:returnId/review', limiters.admin, requireAdmin,
    validId('returnId'), requirePermission('apparel.returns.manage'), async (req, res) => {
      const parsed = parseReturnDecision(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const order = await repository.reviewReturn(
          req.adminUser.id, req.params.returnId, parsed.value, requestId(req)
        );
        return res.json(order);
      } catch (error) {
        return writeFailure(res, error, logger, 'review apparel return');
      }
    });

  return router;
}

module.exports = { createOrderRouter };
