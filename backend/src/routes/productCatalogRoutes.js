'use strict';

const express = require('express');
const {
  parseListQuery,
  parseProduct,
  parsePublicListQuery,
  parseVariantPreview,
  parseTaxonomyItem,
  parseTaxonomyType
} = require('../validators/productCatalogValidator');
const { generateVariantMatrix } = require('../services/productCatalog');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestId(req) {
  const value = req.get('x-request-id');
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function validId(req, res, next) {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(422).json({
      error: 'validation_failed',
      message: 'A valid ID is required.'
    });
  }
  return next();
}

function priceChangesAllowed(req, product) {
  const includesPrice = product.variants.some((variant) =>
    Object.prototype.hasOwnProperty.call(variant, 'priceMinor'));
  return !includesPrice ||
    (Array.isArray(req.adminUser?.permissions) &&
      req.adminUser.permissions.includes('apparel.prices.write'));
}

function writeFailure(res, error, logger, operation) {
  if (error.code === '42501') {
    return res.status(403).json({
      error: 'forbidden',
      message: 'You do not have permission to change this product data.'
    });
  }
  if (error.code === '23505') {
    return res.status(409).json({
      error: 'duplicate_product_identifier',
      message: 'That product slug, SKU, or barcode is already in use.'
    });
  }
  if (error.code === '23503') {
    return res.status(422).json({
      error: 'invalid_product_reference',
      message: 'A selected reference is invalid, or a variant with recorded stock movements cannot be removed.'
    });
  }
  if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
  if (error.code === '22023') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || 'The product data or status transition is invalid.'
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'The product catalogue is temporarily unavailable.'
  });
}

function taxonomyFailure(res, error, logger, operation) {
  if (error.code === '42501') {
    return res.status(403).json({
      error: 'forbidden',
      message: 'You do not have permission to change product categories or collections.'
    });
  }
  if (error.code === '23505') {
    return res.status(409).json({
      error: 'duplicate_taxonomy_slug',
      message: 'That category or collection slug is already in use.'
    });
  }
  if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
  if (error.code === '22023') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || 'The category or collection details are invalid.'
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'Product categories and collections are temporarily unavailable.'
  });
}

function createProductCatalogRouter({
  repository,
  limiters,
  requireAdmin,
  requirePermission,
  logger = console
}) {
  if (!repository || !limiters?.admin || typeof requireAdmin !== 'function' ||
      typeof requirePermission !== 'function') {
    throw new TypeError('Product catalogue routes require a repository and admin middleware.');
  }
  const router = express.Router();

  router.get('/api/products', async (req, res) => {
    const parsed = parsePublicListQuery(req.query);
    if (parsed.errors) {
      return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
    }
    try {
      const result = await repository.listPublicProducts(parsed.value);
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({
        items: result.items,
        meta: {
          page: parsed.value.page,
          limit: parsed.value.limit,
          total: result.total,
          pages: Math.ceil(result.total / parsed.value.limit)
        }
      });
    } catch (error) {
      logger.error('Failed to list public apparel products:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  router.get('/api/products/:slug', async (req, res) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(req.params.slug)) {
      return res.status(422).json({ error: 'validation_failed', message: 'A valid product slug is required.' });
    }
    try {
      const item = await repository.getPublicProduct(req.params.slug);
      if (!item) return res.status(404).json({ error: 'not_found' });
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({ item });
    } catch (error) {
      logger.error('Failed to read public apparel product:', error);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  router.get('/api/admin/products', limiters.admin, requireAdmin,
    requirePermission('apparel.products.read'), async (req, res) => {
      const parsed = parseListQuery(req.query);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const result = await repository.listProducts(parsed.value);
        return res.json({
          items: result.items,
          meta: {
            page: parsed.value.page,
            limit: parsed.value.limit,
            total: result.total,
            pages: Math.ceil(result.total / parsed.value.limit)
          }
        });
      } catch (error) {
        logger.error('Failed to list apparel products:', error);
        return res.status(500).json({ error: 'internal_error' });
      }
    });

  router.get('/api/admin/products/taxonomy', limiters.admin, requireAdmin,
    requirePermission('apparel.products.read'), async (req, res) => {
      try {
        return res.json(await repository.listTaxonomy());
      } catch (error) {
        logger.error('Failed to list product categories and collections:', error);
        return res.status(500).json({ error: 'internal_error' });
      }
    });

  router.post('/api/admin/products/taxonomy', limiters.admin, requireAdmin,
    requirePermission('apparel.products.write'), async (req, res) => {
      const parsed = parseTaxonomyItem(req.body);
      if (parsed.errors || parsed.value?.id) {
        return res.status(422).json({
          error: 'validation_failed',
          details: parsed.errors || [{ field: 'id', message: 'New taxonomy items must not include an ID.' }]
        });
      }
      try {
        const item = await repository.saveTaxonomyItem(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json({ item });
      } catch (error) {
        return taxonomyFailure(res, error, logger, 'create product taxonomy item');
      }
    });

  router.put('/api/admin/products/taxonomy/:id', limiters.admin, requireAdmin, validId,
    requirePermission('apparel.products.write'), async (req, res) => {
      const parsed = parseTaxonomyItem({ ...req.body, id: req.params.id });
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const item = await repository.saveTaxonomyItem(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.json({ item });
      } catch (error) {
        return taxonomyFailure(res, error, logger, 'update product taxonomy item');
      }
    });

  router.delete('/api/admin/products/taxonomy/:type/:id', limiters.admin, requireAdmin, validId,
    requirePermission('apparel.products.write'), async (req, res) => {
      const parsed = parseTaxonomyType(req.params.type);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const archived = await repository.archiveTaxonomyItem(
          req.adminUser.id, parsed.value, req.params.id, requestId(req)
        );
        return archived ? res.status(204).end() : res.status(404).json({ error: 'not_found' });
      } catch (error) {
        return taxonomyFailure(res, error, logger, 'archive product taxonomy item');
      }
    });

  router.post('/api/admin/products/variant-preview', limiters.admin, requireAdmin,
    requirePermission('apparel.products.write'), (req, res) => {
      const parsed = parseVariantPreview(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        return res.json({ items: generateVariantMatrix(parsed.value) });
      } catch (error) {
        return res.status(422).json({
          error: 'validation_failed',
          message: error.message
        });
      }
    });

  router.get('/api/admin/products/:id', limiters.admin, requireAdmin, validId,
    requirePermission('apparel.products.read'), async (req, res) => {
      try {
        const item = await repository.getProduct(req.params.id);
        return item ? res.json({ item }) : res.status(404).json({ error: 'not_found' });
      } catch (error) {
        logger.error('Failed to read apparel product:', error);
        return res.status(500).json({ error: 'internal_error' });
      }
    });

  router.post('/api/admin/products', limiters.admin, requireAdmin,
    requirePermission('apparel.products.write'), async (req, res) => {
      const parsed = parseProduct(req.body);
      if (parsed.errors || parsed.value?.id) {
        return res.status(422).json({
          error: 'validation_failed',
          details: parsed.errors || [{ field: 'id', message: 'New products must not include an ID.' }]
        });
      }
      if (!priceChangesAllowed(req, parsed.value)) {
        return res.status(403).json({
          error: 'forbidden',
          message: 'Price changes require apparel price permission.'
        });
      }
      try {
        const item = await repository.saveProduct(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json({ item });
      } catch (error) {
        return writeFailure(res, error, logger, 'create apparel product');
      }
    });

  router.put('/api/admin/products/:id', limiters.admin, requireAdmin, validId,
    requirePermission('apparel.products.write'), async (req, res) => {
      const parsed = parseProduct({ ...req.body, id: req.params.id });
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      if (!priceChangesAllowed(req, parsed.value)) {
        return res.status(403).json({
          error: 'forbidden',
          message: 'Price changes require apparel price permission.'
        });
      }
      try {
        const item = await repository.saveProduct(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.json({ item });
      } catch (error) {
        return writeFailure(res, error, logger, 'update apparel product');
      }
    });

  router.delete('/api/admin/products/:id', limiters.admin, requireAdmin, validId,
    requirePermission('apparel.products.write'), async (req, res) => {
      try {
        const archived = await repository.archiveProduct(
          req.adminUser.id, req.params.id, requestId(req)
        );
        return archived ? res.status(204).end() : res.status(404).json({ error: 'not_found' });
      } catch (error) {
        return writeFailure(res, error, logger, 'archive apparel product');
      }
    });

  return router;
}

module.exports = { createProductCatalogRouter };
