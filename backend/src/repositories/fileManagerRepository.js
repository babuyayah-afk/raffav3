'use strict';

const crypto = require('node:crypto');

const EXISTING_BUCKET = 'showcase-media';
const SIGNED_URL_TTL_SECONDS = 300;
const ASSET_FIELDS = [
  'id', 'storage_provider', 'storage_bucket', 'storage_path', 'original_name', 'display_name',
  'content_type', 'file_extension', 'file_size_bytes', 'alt_text',
  'description', 'category', 'width', 'height', 'duration_seconds',
  'processing_status', 'is_starred', 'folder_id', 'uploaded_by',
  'created_at', 'updated_at', 'archived_at'
].join(',');

function unwrap(operation, result) {
  if (result.error) {
    const error = new Error(`Supabase ${operation} failed: ${result.error.message}`);
    error.cause = result.error;
    error.code = result.error.code;
    throw error;
  }
  return result.data;
}

function createFileManagerRepository(client) {
  if (!client || typeof client.from !== 'function' ||
      typeof client.rpc !== 'function' || typeof client.storage?.from !== 'function') {
    throw new TypeError('A Supabase client with database and storage access is required.');
  }

  async function signedUrls(items) {
    const byKey = new Map();
    const groups = new Map();
    items.forEach((item) => {
      if (!item.storage_path) return;
      const bucket = item.storage_bucket || EXISTING_BUCKET;
      const provider = item.storage_provider || 'supabase';
      if (provider !== 'supabase') {
        throw new Error(`Unsupported media storage provider: ${provider}`);
      }
      const key = bucket;
      const group = groups.get(key) || { bucket, paths: [] };
      group.paths.push(item.storage_path);
      groups.set(key, group);
    });
    for (const { bucket, paths } of groups.values()) {
      const uniquePaths = [...new Set(paths)];
      const result = await client.storage.from(bucket)
        .createSignedUrls(uniquePaths, SIGNED_URL_TTL_SECONDS);
      const entries = unwrap('create file manager URLs', result) || [];
      const failures = entries.filter((entry) => entry.error);
      if (failures.length) {
        throw new Error(`Could not sign ${failures.length} file URL(s) from Supabase Storage.`);
      }
      entries.forEach((entry) => {
        byKey.set(`supabase:${bucket}:${entry.path}`, entry.signedUrl);
      });
    }
    return byKey;
  }

  async function hasStorageBucket() {
    const result = await client.storage.getBucket(EXISTING_BUCKET);
    if (String(result.error?.statusCode || result.error?.status) === '404') return false;
    unwrap('check File Manager Storage bucket', result);
    return Boolean(result.data);
  }

  return Object.freeze({
    async isStorageConfigured() {
      return hasStorageBucket();
    },

    async listAssets(actorId, filters) {
      let query = client.from('media_assets')
        .select(
          filters.collectionId
            ? `${ASSET_FIELDS},media_collection_assets!inner(collection_id)`
            : ASSET_FIELDS,
          { count: 'exact' }
        )
        .is('archived_at', null);
      if (filters.q) {
        query = query.textSearch('search_text', filters.q, {
          config: 'simple',
          type: 'plain'
        });
      }
      if (filters.filter === 'recent') {
        query = query.gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString());
      } else if (filters.filter === 'starred') {
        query = query.eq('is_starred', true);
      }
      if (filters.fromDate) {
        query = query.gte('created_at', `${filters.fromDate}T00:00:00.000Z`);
      }
      if (filters.toDate) {
        const until = new Date(`${filters.toDate}T00:00:00.000Z`);
        until.setUTCDate(until.getUTCDate() + 1);
        query = query.lt('created_at', until.toISOString());
      }
      if (filters.minSizeMb != null) {
        query = query.gte('file_size_bytes', filters.minSizeMb * 1024 * 1024);
      }
      if (filters.maxSizeMb != null) {
        query = query.lte('file_size_bytes', filters.maxSizeMb * 1024 * 1024);
      }
      if (filters.type === 'image') query = query.like('content_type', 'image/%');
      if (filters.type === 'video') query = query.like('content_type', 'video/%');
      if (filters.type === 'document') {
        query = query.in('content_type', ['application/pdf', 'text/plain', 'text/csv']);
      }
      if (filters.folderId) query = query.eq('folder_id', filters.folderId);
      else if (filters.root === 'true') query = query.is('folder_id', null);
      if (filters.collectionId) {
        query = query.eq('media_collection_assets.collection_id', filters.collectionId);
      }

      const result = await query
        .order(filters.sort, { ascending: filters.order === 'asc' })
        .range((filters.page - 1) * filters.limit, filters.page * filters.limit - 1);
      const assets = unwrap('list file manager assets', result) || [];
      if (!assets.length) return { items: [], total: result.count || 0 };

      const assetIds = assets.map((asset) => asset.id);
      const [usageResult, versionsResult] = await Promise.all([
        client.from('media_usage')
          .select('asset_id,entity_type,entity_id,created_at')
          .in('asset_id', assetIds),
        client.from('media_versions')
          .select('asset_id,variant,storage_provider,storage_bucket,storage_path,content_type,width,height')
          .in('asset_id', assetIds)
      ]);
      const usage = unwrap('read file manager asset usage', usageResult) || [];
      const versions = unwrap('read file manager asset versions', versionsResult) || [];
      const tagsResult = await client.from('media_asset_tags')
        .select('asset_id,media_tags(id,name,slug)')
        .in('asset_id', assetIds);
      const assetTags = unwrap('read file manager asset tags', tagsResult) || [];
      const urls = await signedUrls([
        ...assets,
        ...versions
      ]);
      const usageByAsset = new Map();
      const tagsByAsset = new Map();
      usage.forEach((entry) => {
        const entries = usageByAsset.get(entry.asset_id) || [];
        entries.push({
          type: entry.entity_type,
          id: entry.entity_id,
          createdAt: entry.created_at
        });
        usageByAsset.set(entry.asset_id, entries);
      });
      assetTags.forEach((entry) => {
        const entries = tagsByAsset.get(entry.asset_id) || [];
        if (entry.media_tags) entries.push(entry.media_tags);
        tagsByAsset.set(entry.asset_id, entries);
      });
      const thumbnailByAsset = new Map(
        versions.filter((version) => version.variant === 'thumbnail')
          .map((version) => [
            version.asset_id,
            urls.get(`${version.storage_provider || 'supabase'}:${version.storage_bucket}:${version.storage_path}`) || ''
          ])
      );
      return {
        items: assets.map((asset) => {
          const provider = asset.storage_provider || 'supabase';
          const bucket = asset.storage_bucket || EXISTING_BUCKET;
          const previewUrl = urls.get(`${provider}:${bucket}:${asset.storage_path}`) || '';
          return {
            ...asset,
            preview_url: previewUrl,
            download_url: previewUrl,
            thumbnail_url: thumbnailByAsset.get(asset.id) || previewUrl,
            usage: usageByAsset.get(asset.id) || [],
            tags: tagsByAsset.get(asset.id) || []
          };
        }),
        total: result.count || 0
      };
    },

    async listFolders() {
      const result = await client.from('media_folders')
        .select('id,parent_id,name,created_at')
        .is('archived_at', null)
        .order('name');
      return unwrap('list media folders', result) || [];
    },

    async listCollections() {
      const result = await client.from('media_collections')
        .select('id,name,description,created_at,updated_at')
        .is('archived_at', null)
        .order('name');
      return unwrap('list media collections', result) || [];
    },

    async createFolder(actorId, folder, requestId) {
      const result = await client.rpc('create_file_manager_folder', {
        p_actor_user_id: actorId,
        p_name: folder.name,
        p_parent_id: folder.parentId,
        p_request_id: requestId || null
      });
      return unwrap('create media folder', result);
    },

    async createCollection(actorId, collection, requestId) {
      const result = await client.rpc('create_file_manager_collection', {
        p_actor_user_id: actorId,
        p_name: collection.name,
        p_description: collection.description,
        p_request_id: requestId || null
      });
      return unwrap('create media collection', result);
    },

    async updateCollection(actorId, id, collection, requestId) {
      const result = await client.rpc('update_file_manager_collection', {
        p_actor_user_id: actorId,
        p_collection_id: id,
        p_name: collection.name,
        p_description: collection.description,
        p_request_id: requestId || null
      });
      return unwrap('update media collection', result);
    },

    async archiveCollection(actorId, id, requestId) {
      const result = await client.rpc('archive_file_manager_collection', {
        p_actor_user_id: actorId,
        p_collection_id: id,
        p_request_id: requestId || null
      });
      return unwrap('archive media collection', result);
    },

    async changeCollectionAssets(actorId, id, ids, add, requestId) {
      const result = await client.rpc('change_file_manager_collection_assets', {
        p_actor_user_id: actorId,
        p_collection_id: id,
        p_asset_ids: ids,
        p_add: add,
        p_request_id: requestId || null
      });
      return unwrap('change media collection assets', result);
    },

    async uploadAsset(actorId, file, metadata, requestId) {
      if (!(await hasStorageBucket())) {
        const error = new Error('The Supabase Storage bucket showcase-media is not configured.');
        error.code = 'MEDIA_STORAGE_NOT_CONFIGURED';
        throw error;
      }
      const contentHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
      const duplicateResult = await client.from('media_assets')
        .select('id,original_name')
        .eq('content_hash', contentHash)
        .maybeSingle();
      const duplicate = unwrap('check for duplicate media', duplicateResult);
      if (duplicate) {
        const error = new Error(`This file is already in the library as "${duplicate.original_name}".`);
        error.code = 'DUPLICATE_ASSET';
        error.duplicateId = duplicate.id;
        throw error;
      }

      const assetId = crypto.randomUUID();
      const jobId = crypto.randomUUID();
      const originalPath = `${assetId}/original.${file.extension}`;
      const uploadedPaths = [];
      const jobResult = await client.from('media_upload_jobs').insert({
        id: jobId,
        original_name: file.originalName,
        status: 'uploading',
        uploaded_by: actorId
      });
      unwrap('create media upload job', jobResult);

      try {
        uploadedPaths.push(originalPath);
        unwrap('upload original media asset', await client.storage.from(EXISTING_BUCKET)
          .upload(originalPath, file.buffer, {
            contentType: file.contentType,
            cacheControl: 'private, max-age=60',
            upsert: false
          }));

        const versions = [];
        for (const variant of file.variants) {
          const variantPath = `${assetId}/${variant.variant}.webp`;
          uploadedPaths.push(variantPath);
          unwrap('upload media variant', await client.storage.from(EXISTING_BUCKET)
            .upload(variantPath, variant.buffer, {
              contentType: variant.contentType,
              cacheControl: 'private, max-age=60',
              upsert: false
            }));
          versions.push({
            variant: variant.variant,
            storage_provider: 'supabase',
            storage_bucket: EXISTING_BUCKET,
            storage_path: variantPath,
            content_type: variant.contentType,
            file_size_bytes: variant.buffer.length,
            width: null,
            height: null
          });
        }

        const registeredResult = await client.rpc('register_file_manager_asset', {
          p_actor_user_id: actorId,
          p_asset_id: assetId,
          p_upload_job_id: jobId,
          p_storage_provider: 'supabase',
          p_storage_bucket: EXISTING_BUCKET,
          p_storage_path: originalPath,
          p_original_name: file.originalName,
          p_display_name: metadata.displayName || file.originalName,
          p_content_type: file.contentType,
          p_file_extension: file.extension,
          p_file_size_bytes: file.buffer.length,
          p_content_hash: contentHash,
          p_alt_text: metadata.altText,
          p_description: metadata.description,
          p_category: metadata.category,
          p_width: file.dimensions.width,
          p_height: file.dimensions.height,
          p_folder_id: metadata.folderId,
          p_versions: versions,
          p_request_id: requestId || null
        });
        const asset = unwrap('register media asset', registeredResult);
        return asset;
      } catch (error) {
        let cleanupError = null;
        if (uploadedPaths.length) {
          try {
            unwrap('clean up failed media upload', await client.storage.from(EXISTING_BUCKET)
              .remove(uploadedPaths));
          } catch (removeError) {
            cleanupError = removeError;
          }
        }
        const jobUpdate = await client.from('media_upload_jobs')
          .update({
            status: 'failed',
            error_message: error.message.slice(0, 1000),
            updated_at: new Date().toISOString()
          })
          .eq('id', jobId);
        if (jobUpdate.error) {
          error.jobUpdateError = jobUpdate.error;
        }
        if (cleanupError) {
          error.cleanupError = cleanupError;
          error.message += ` Storage cleanup failed: ${cleanupError.message}`;
        }
        throw error;
      }
    },

    async updateAsset(actorId, id, update, requestId) {
      const result = await client.rpc('update_file_manager_asset', {
        p_actor_user_id: actorId,
        p_asset_id: id,
        p_display_name: update.displayName,
        p_alt_text: update.altText,
        p_description: update.description,
        p_category: update.category,
        p_is_starred: update.isStarred,
        p_folder_id: update.folderId,
        p_tags: update.tags,
        p_request_id: requestId || null
      });
      return unwrap('update media asset', result);
    },

    async archiveAssets(actorId, ids, requestId) {
      const result = await client.rpc('archive_file_manager_assets', {
        p_actor_user_id: actorId,
        p_asset_ids: ids,
        p_request_id: requestId || null
      });
      return unwrap('archive media assets', result);
    },

    async listUsage(ids) {
      if (!ids.length) return [];
      const result = await client.from('media_usage')
        .select('asset_id,entity_type,entity_id,created_at')
        .in('asset_id', ids);
      return unwrap('read media usage', result) || [];
    }
  });
}

module.exports = {
  createFileManagerRepository
};
