'use strict';

const express = require('express');
const {
  InvalidFileUploadError,
  MAX_UPLOAD_COUNT,
  MAX_UPLOAD_BYTES,
  validateUpload
} = require('../services/fileManagerUploads');
const {
  parseArchive,
  parseAssetUpdate,
  parseCollection,
  parseCollectionAssets,
  parseFolder,
  parseListQuery,
  parseUploadQuery
} = require('../validators/fileManagerValidator');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestId(req) {
  const value = req.get('x-request-id');
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function validUuidParam(req, res, next) {
  if (!UUID_PATTERN.test(req.params.id)) {
    return res.status(422).json({
      error: 'validation_failed',
      message: 'A valid ID is required.'
    });
  }
  return next();
}

function writeFailure(res, error, logger, operation) {
  if (error.code === 'MEDIA_STORAGE_NOT_CONFIGURED') {
    return res.status(503).json({
      error: 'media_storage_unavailable',
      message: 'The private Supabase Storage bucket showcase-media is unavailable.'
    });
  }
  if (error.code === '42501') {
    return res.status(403).json({ error: 'forbidden' });
  }
  if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
  if (error.code === '22023') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || error.message
    });
  }
  if (error.code === '23503') {
    return res.status(409).json({
      error: 'asset_in_use',
      message: 'This asset is still referenced. Reassign or remove its references before archiving it.'
    });
  }
  if (error.code === '23505') {
    if (error.cause?.constraint === 'media_assets_content_hash_unique') {
      return res.status(409).json({
        error: 'duplicate_asset',
        message: 'A file with identical content is already in the asset library.'
      });
    }
    return res.status(409).json({
      error: 'conflict',
      message: 'An item with that name already exists.'
    });
  }
  if (error.code === 'PGRST205' || error.code === '42P01') {
    logger.error(`The File Manager schema is unavailable while attempting to ${operation}:`, error);
    return res.status(503).json({
      error: 'media_library_unavailable',
      message: 'The File Manager database schema is unavailable. Apply the documented Supabase migrations and try again.'
    });
  }
  if (error.code === 'DUPLICATE_ASSET') {
    return res.status(409).json({
      error: 'duplicate_asset',
      message: error.message,
      duplicateId: error.duplicateId
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'The File Manager is temporarily unavailable.'
  });
}

function createFileManagerRouter({
  repository,
  limiters,
  requireAdmin,
  requirePermission,
  logger = console
}) {
  if (!repository || !limiters?.admin || typeof requireAdmin !== 'function' ||
      typeof requirePermission !== 'function') {
    throw new TypeError('File Manager routes require a repository and admin middleware.');
  }
  const router = express.Router();

  router.get('/api/admin/file-manager/config', limiters.admin, requireAdmin,
    requirePermission('media.read'), async (req, res) => {
      try {
        return res.json({
          maxFileBytes: MAX_UPLOAD_BYTES,
          maxUploadCount: MAX_UPLOAD_COUNT,
          storageConfigured: await repository.isStorageConfigured()
        });
      } catch (error) {
        return writeFailure(res, error, logger, 'check media storage configuration');
      }
    });

  router.get('/api/admin/file-manager/assets', limiters.admin, requireAdmin,
    requirePermission('media.read'), async (req, res) => {
      const parsed = parseListQuery(req.query);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        return res.json(await repository.listAssets(req.adminUser.id, parsed.value));
      } catch (error) {
        return writeFailure(res, error, logger, 'list media assets');
      }
    });

  router.get('/api/admin/file-manager/folders', limiters.admin, requireAdmin,
    requirePermission('media.read'), async (req, res) => {
      try {
        return res.json({ items: await repository.listFolders() });
      } catch (error) {
        return writeFailure(res, error, logger, 'list media folders');
      }
    });

  router.get('/api/admin/file-manager/collections', limiters.admin, requireAdmin,
    requirePermission('media.read'), async (req, res) => {
      try {
        return res.json({ items: await repository.listCollections() });
      } catch (error) {
        return writeFailure(res, error, logger, 'list media collections');
      }
    });

  router.post('/api/admin/file-manager/collections', limiters.admin, requireAdmin,
    requirePermission('media.write'), async (req, res) => {
      const parsed = parseCollection(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const collection = await repository.createCollection(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json({ collection });
      } catch (error) {
        return writeFailure(res, error, logger, 'create media collection');
      }
    });

  router.patch('/api/admin/file-manager/collections/:id', limiters.admin, requireAdmin,
    validUuidParam, requirePermission('media.write'), async (req, res) => {
      const parsed = parseCollection(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const collection = await repository.updateCollection(
          req.adminUser.id, req.params.id, parsed.value, requestId(req)
        );
        return res.json({ collection });
      } catch (error) {
        return writeFailure(res, error, logger, 'update media collection');
      }
    });

  router.delete('/api/admin/file-manager/collections/:id', limiters.admin, requireAdmin,
    validUuidParam, requirePermission('media.write'), async (req, res) => {
      try {
        await repository.archiveCollection(req.adminUser.id, req.params.id, requestId(req));
        return res.status(204).end();
      } catch (error) {
        return writeFailure(res, error, logger, 'archive media collection');
      }
    });

  router.post('/api/admin/file-manager/collections/:id/assets', limiters.admin, requireAdmin,
    validUuidParam, requirePermission('media.write'), async (req, res) => {
      const parsed = parseCollectionAssets(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const changed = await repository.changeCollectionAssets(
          req.adminUser.id, req.params.id, parsed.value.ids, true, requestId(req)
        );
        return res.json({ changed });
      } catch (error) {
        return writeFailure(res, error, logger, 'add assets to media collection');
      }
    });

  router.delete('/api/admin/file-manager/collections/:id/assets', limiters.admin, requireAdmin,
    validUuidParam, requirePermission('media.write'), async (req, res) => {
      const parsed = parseCollectionAssets(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const changed = await repository.changeCollectionAssets(
          req.adminUser.id, req.params.id, parsed.value.ids, false, requestId(req)
        );
        return res.json({ changed });
      } catch (error) {
        return writeFailure(res, error, logger, 'remove assets from media collection');
      }
    });

  router.post('/api/admin/file-manager/folders', limiters.admin, requireAdmin,
    requirePermission('media.write'), async (req, res) => {
      const parsed = parseFolder(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const folder = await repository.createFolder(
          req.adminUser.id, parsed.value, requestId(req)
        );
        return res.status(201).json({ folder });
      } catch (error) {
        return writeFailure(res, error, logger, 'create media folder');
      }
    });

  router.post('/api/admin/file-manager/upload', limiters.admin, requireAdmin,
    requirePermission('media.write'), async (req, res) => {
      const parsed = parseUploadQuery(req.query);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      if (!Buffer.isBuffer(req.body)) {
        return res.status(415).json({
          error: 'unsupported_media_type',
          message: 'Send the file contents with its MIME type as the request body.'
        });
      }
      try {
        const file = await validateUpload({
          buffer: req.body,
          contentType: (req.get('content-type') || '').split(';', 1)[0].trim().toLowerCase(),
          fileName: parsed.value.name
        });
        const metadata = {
          ...parsed.value,
          folderId: parsed.value.folderId || null
        };
        const asset = await repository.uploadAsset(
          req.adminUser.id, file, metadata, requestId(req)
        );
        return res.status(201).json({ item: asset });
      } catch (error) {
        if (error instanceof InvalidFileUploadError) {
          return res.status(422).json({ error: 'validation_failed', message: error.message });
        }
        return writeFailure(res, error, logger, 'upload media asset');
      }
    });

  router.patch('/api/admin/file-manager/assets/:id', limiters.admin, requireAdmin,
    validUuidParam, requirePermission('media.write'), async (req, res) => {
      const parsed = parseAssetUpdate(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const item = await repository.updateAsset(
          req.adminUser.id, req.params.id, parsed.value, requestId(req)
        );
        return res.json({ item });
      } catch (error) {
        return writeFailure(res, error, logger, 'update media asset');
      }
    });

  router.post('/api/admin/file-manager/archive', limiters.admin, requireAdmin,
    requirePermission('media.write'), async (req, res) => {
      const parsed = parseArchive(req.body);
      if (parsed.errors) {
        return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
      }
      try {
        const count = await repository.archiveAssets(
          req.adminUser.id, parsed.value.ids, requestId(req)
        );
        return res.json({ archived: count });
      } catch (error) {
        if (error.code === '23503') {
          try {
            const usage = await repository.listUsage(parsed.value.ids);
            return res.status(409).json({
              error: 'asset_in_use',
              message: 'Some selected assets are still used by published or saved content.',
              usage
            });
          } catch (usageError) {
            logger.error('Failed to read media references after archive conflict:', usageError);
            return res.status(409).json({
              error: 'asset_in_use',
              message: 'Some selected assets are still referenced. Refresh and reassign them before archiving.'
            });
          }
        }
        return writeFailure(res, error, logger, 'archive media assets');
      }
    });

  return router;
}

module.exports = { createFileManagerRouter };
