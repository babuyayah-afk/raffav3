'use strict';

const express = require('express');
const {
  parseInventoryListQuery,
  parseInventoryMovement,
  parseReorderThreshold,
  parseInventoryReconciliation,
  parseInventoryAdjustmentCsv
} = require('../validators/inventoryValidator');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestId(req) {
  const value = req.get('x-request-id');
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function validVariantId(req, res, next) {
  if (!UUID_PATTERN.test(req.params.variantId)) {
    return res.status(422).json({
      error: 'validation_failed',
      message: 'A valid product variant ID is required.'
    });
  }
  return next();
}

function writeFailure(res, error, logger, operation) {
  if (error.code === '42501') {
    return res.status(403).json({
      error: 'forbidden',
      message: 'You do not have permission to change apparel inventory.'
    });
  }
  if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
  if (error.code === 'P0001') {
    return res.status(409).json({
      error: 'inventory_conflict',
      message: error.cause?.message || 'The inventory has changed. Refresh and try again.'
    });
  }
  if (error.code === '22023') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || 'The inventory details are invalid.'
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'Apparel inventory is temporarily unavailable.'
  });
}

function createInventoryRouter({
  repository,
  limiters,
  requireAdmin,
  requirePermission,
  logger = console
}) {
  if (!repository || !limiters?.admin || typeof requireAdmin !== 'function' ||
      typeof requirePermission !== 'function') {
    throw new TypeError('Inventory routes require a repository and admin middleware.');
  }
  const router = express.Router();

  router.get('/api/admin/inventory', limiters.admin, requireAdmin,
    requirePermission('apparel.inventory.read'), async (req, res) => {
      const parsed = parseInventoryListQuery(req.query);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        return res.json(await repository.listInventory(req.adminUser.id, parsed.value));
      } catch (error) {
        logger.error('Failed to list apparel inventory:', error);
        return res.status(500).json({
          error: 'internal_error',
          message: 'Apparel inventory is temporarily unavailable.'
        });
      }
    });

  router.get('/api/admin/inventory/variants/:variantId/movements',
    limiters.admin, requireAdmin, validVariantId,
    requirePermission('apparel.inventory.read'), async (req, res) => {
      try {
        const items = await repository.listMovements(req.params.variantId);
        return res.json({ items });
      } catch (error) {
        logger.error('Failed to list apparel inventory movements:', error);
        return res.status(500).json({
          error: 'internal_error',
          message: 'Inventory movement history is temporarily unavailable.'
        });
      }
    });

  router.post('/api/admin/inventory/movements', limiters.admin, requireAdmin,
    requirePermission('apparel.inventory.write'), async (req, res) => {
      const parsed = parseInventoryMovement(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const result = await repository.recordMovement(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json(result);
      } catch (error) {
        return writeFailure(res, error, logger, 'record inventory movement');
      }
    });

  router.post('/api/admin/inventory/bulk-adjustments/preview',
    limiters.admin, requireAdmin,
    requirePermission('apparel.inventory.write'), async (req, res) => {
      const parsed = parseInventoryAdjustmentCsv(req.body?.csv);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const result = await repository.previewBulkAdjustments(req.adminUser.id, parsed.value);
        return res.json(result);
      } catch (error) {
        return writeFailure(res, error, logger, 'preview bulk inventory adjustments');
      }
    });

  router.post('/api/admin/inventory/bulk-adjustments',
    limiters.admin, requireAdmin,
    requirePermission('apparel.inventory.write'), async (req, res) => {
      const parsed = parseInventoryAdjustmentCsv(req.body?.csv);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      const id = requestId(req);
      if (!id) {
        return res.status(422).json({
          error: 'validation_failed',
          message: 'A unique request ID is required for this import.'
        });
      }
      try {
        const result = await repository.applyBulkAdjustments(req.adminUser.id, parsed.value, id);
        return res.status(result.replayed ? 200 : 201).json(result);
      } catch (error) {
        return writeFailure(res, error, logger, 'apply bulk inventory adjustments');
      }
    });

  router.get('/api/admin/inventory/alerts', limiters.admin, requireAdmin,
    requirePermission('apparel.inventory.read'), async (req, res) => {
      try {
        return res.json({ items: await repository.listActiveAlerts(req.adminUser.id) });
      } catch (error) {
        logger.error('Failed to list apparel inventory alerts:', error);
        return res.status(500).json({
          error: 'internal_error',
          message: 'Inventory alerts are temporarily unavailable.'
        });
      }
    });

  router.put('/api/admin/inventory/variants/:variantId/reorder-threshold',
    limiters.admin, requireAdmin, validVariantId,
    requirePermission('apparel.inventory.write'), async (req, res) => {
      const parsed = parseReorderThreshold(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const result = await repository.setReorderThreshold(
          req.adminUser.id,
          req.params.variantId,
          parsed.value.reorderThreshold,
          requestId(req)
        );
        return res.json(result);
      } catch (error) {
        return writeFailure(res, error, logger, 'update reorder threshold');
      }
    });

  router.post('/api/admin/inventory/variants/:variantId/reconcile',
    limiters.admin, requireAdmin, validVariantId,
    requirePermission('apparel.inventory.write'), async (req, res) => {
      const parsed = parseInventoryReconciliation(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const result = await repository.reconcile(
          req.adminUser.id,
          req.params.variantId,
          parsed.value.countedQuantity,
          parsed.value.note,
          requestId(req)
        );
        return res.json(result);
      } catch (error) {
        return writeFailure(res, error, logger, 'reconcile inventory');
      }
    });

  return router;
}

module.exports = { createInventoryRouter };
