'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createFileManagerRouter } = require('../src/routes/fileManagerRoutes');

const actorId = '5f1c0c47-319e-4e51-8ea4-16a6e455aeb9';
const calls = [];
const usage = [{ asset_id: '6f15f564-2dc3-41c5-a34f-21ed974a6688', entity_type: 'product' }];
let nextArchiveError = null;
let nextFolderListError = null;
let nextUploadError = null;
const repository = {
  async isStorageConfigured() { return true; },
  async listAssets(actor, filters) {
    calls.push(['listAssets', actor, filters]);
    return { items: [], total: 0 };
  },
  async listFolders() {
    if (nextFolderListError) {
      const error = nextFolderListError;
      nextFolderListError = null;
      throw error;
    }
    return [];
  },
  async listCollections() { return []; },
  async createFolder(actor, folder) {
    calls.push(['createFolder', actor, folder]);
    return { id: actorId, ...folder };
  },
  async createCollection(actor, collection) {
    calls.push(['createCollection', actor, collection]);
    return { id: actorId, ...collection };
  },
  async updateCollection(actor, id, collection) {
    calls.push(['updateCollection', actor, id, collection]);
    return { id, ...collection };
  },
  async archiveCollection(actor, id) {
    calls.push(['archiveCollection', actor, id]);
  },
  async changeCollectionAssets(actor, id, ids, add) {
    calls.push(['changeCollectionAssets', actor, id, ids, add]);
    return ids.length;
  },
  async uploadAsset(actor, file, metadata) {
    calls.push(['uploadAsset', actor, file, metadata]);
    if (nextUploadError) {
      const error = nextUploadError;
      nextUploadError = null;
      throw error;
    }
    return { id: actorId, original_name: file.originalName };
  },
  async updateAsset(actor, id, update) {
    calls.push(['updateAsset', actor, id, update]);
    return { id, ...update };
  },
  async archiveAssets(actor, ids) {
    calls.push(['archiveAssets', actor, ids]);
    if (nextArchiveError) {
      const error = nextArchiveError;
      nextArchiveError = null;
      throw error;
    }
    return ids.length;
  },
  async listUsage() { return usage; }
};

const app = express();
app.use('/api/admin/file-manager/upload', express.raw({ type: '*/*', limit: '1mb' }));
app.use(express.json());
app.use(createFileManagerRouter({
  repository,
  limiters: { admin: (req, res, next) => next() },
  requireAdmin(req, res, next) {
    if (req.get('x-admin') !== 'yes') return res.status(401).json({ error: 'unauthorized' });
    req.adminUser = {
      id: actorId,
      role: 'manager',
      permissions: [
        ...(req.get('x-read') === 'no' ? [] : ['media.read']),
        ...(req.get('x-write') === 'no' ? [] : ['media.write'])
      ]
    };
    return next();
  },
  requirePermission(permission) {
    return (req, res, next) => req.adminUser.permissions.includes(permission)
      ? next()
      : res.status(403).json({ error: 'forbidden' });
  },
  logger: { error() {} }
}));

let server;
let apiBase;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  apiBase = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
});

function headers(extra = {}) {
  return { 'x-admin': 'yes', ...extra };
}

test('requires authentication and media permissions for asset listing', async () => {
  const anonymous = await fetch(`${apiBase}/api/admin/file-manager/assets`);
  assert.equal(anonymous.status, 401);

  const forbidden = await fetch(`${apiBase}/api/admin/file-manager/assets`, {
    headers: headers({ 'x-read': 'no' })
  });
  assert.equal(forbidden.status, 403);

  const configResponse = await fetch(`${apiBase}/api/admin/file-manager/config`, {
    headers: headers()
  });
  const config = await configResponse.json();
  assert.equal(configResponse.status, 200);
  assert.equal(config.maxUploadCount, 20);
  assert.equal(config.maxFileBytes, 50 * 1024 * 1024);
  assert.equal(config.storageConfigured, true);

  const response = await fetch(
    `${apiBase}/api/admin/file-manager/assets?q=campaign&type=image&page=2&limit=10&collectionId=${actorId}`,
    { headers: headers() }
  );
  assert.equal(response.status, 200);
  assert.deepEqual(calls.at(-1), [
    'listAssets',
    actorId,
    {
      q: 'campaign', filter: 'all', type: 'image', collectionId: actorId, page: 2, limit: 10,
      sort: 'created_at', order: 'desc', root: 'false'
    }
  ]);

  nextFolderListError = Object.assign(new Error('schema cache miss'), { code: 'PGRST205' });
  const unavailable = await fetch(`${apiBase}/api/admin/file-manager/folders`, {
    headers: headers()
  });
  const unavailableResult = await unavailable.json();
  assert.equal(unavailable.status, 503);
  assert.equal(unavailableResult.error, 'media_library_unavailable');
  assert.match(unavailableResult.message, /Apply the documented Supabase migrations/);

  const conflictingScope = await fetch(
    `${apiBase}/api/admin/file-manager/assets?folderId=${actorId}&collectionId=${actorId}`,
    { headers: headers() }
  );
  assert.equal(conflictingScope.status, 422);
});

test('validates uploaded bytes and records sanitized upload metadata', async () => {
  const invalid = await fetch(
    `${apiBase}/api/admin/file-manager/upload?name=not-an-image.png`,
    {
    method: 'POST',
    headers: headers({
      'content-type': 'image/png'
    }),
    body: Buffer.from('not a png')
    }
  );
  assert.equal(invalid.status, 422);

  const response = await fetch(
    `${apiBase}/api/admin/file-manager/upload?name=event-notes.txt&displayName=Notes&category=Events`,
    {
      method: 'POST',
      headers: headers({
        'content-type': 'text/plain'
      }),
      body: Buffer.from('Details for a private event.', 'utf8')
    }
  );
  const result = await response.json();
  const uploadCall = calls.findLast(([name]) => name === 'uploadAsset');
  assert.equal(response.status, 201);
  assert.equal(result.item.original_name, 'event-notes.txt');
  assert.equal(uploadCall[2].contentType, 'text/plain');
  assert.equal(uploadCall[3].displayName, 'Notes');
  assert.equal(uploadCall[3].category, 'Events');
});

test('reports missing Supabase Storage bucket without a generic upload failure', async () => {
  nextUploadError = Object.assign(
    new Error('The Supabase Storage bucket is unavailable.'),
    { code: 'MEDIA_STORAGE_NOT_CONFIGURED' }
  );
  const response = await fetch(
    `${apiBase}/api/admin/file-manager/upload?name=event-notes.txt`,
    {
      method: 'POST',
      headers: headers({ 'content-type': 'text/plain' }),
      body: Buffer.from('Upload test', 'utf8')
    }
  );
  const result = await response.json();

  assert.equal(response.status, 503);
  assert.equal(result.error, 'media_storage_unavailable');
  assert.match(result.message, /private Supabase Storage bucket showcase-media is unavailable/);
});

test('requires write permission for changes and returns referenced-asset warnings', async () => {
  const denied = await fetch(`${apiBase}/api/admin/file-manager/folders`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json', 'x-write': 'no' }),
    body: JSON.stringify({ name: 'Brand' })
  });
  assert.equal(denied.status, 403);

  nextArchiveError = Object.assign(new Error('referenced'), { code: '23503' });
  const response = await fetch(`${apiBase}/api/admin/file-manager/archive`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ ids: [usage[0].asset_id] })
  });
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.error, 'asset_in_use');
  assert.equal(result.usage[0].entity_type, 'product');
});

test('collections require write access and support safe membership changes', async () => {
  const denied = await fetch(`${apiBase}/api/admin/file-manager/collections`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json', 'x-write': 'no' }),
    body: JSON.stringify({ name: 'Campaign' })
  });
  assert.equal(denied.status, 403);

  const created = await fetch(`${apiBase}/api/admin/file-manager/collections`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ name: 'Campaign', description: 'Spring launch media' })
  });
  const createdResult = await created.json();
  assert.equal(created.status, 201);
  assert.equal(createdResult.collection.name, 'Campaign');

  const invalid = await fetch(
    `${apiBase}/api/admin/file-manager/collections/${actorId}/assets`,
    {
      method: 'POST',
      headers: headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ ids: ['not-a-uuid'] })
    }
  );
  assert.equal(invalid.status, 422);

  const added = await fetch(
    `${apiBase}/api/admin/file-manager/collections/${actorId}/assets`,
    {
      method: 'POST',
      headers: headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ ids: [usage[0].asset_id] })
    }
  );
  assert.equal(added.status, 200);
  assert.deepEqual(calls.at(-1), [
    'changeCollectionAssets', actorId, actorId, [usage[0].asset_id], true
  ]);

  const updated = await fetch(`${apiBase}/api/admin/file-manager/collections/${actorId}`, {
    method: 'PATCH',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ name: 'Spring launch', description: 'Updated assets' })
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(calls.at(-1), [
    'updateCollection', actorId, actorId,
    { name: 'Spring launch', description: 'Updated assets' }
  ]);

  const removed = await fetch(
    `${apiBase}/api/admin/file-manager/collections/${actorId}/assets`,
    {
      method: 'DELETE',
      headers: headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ ids: [usage[0].asset_id] })
    }
  );
  assert.equal(removed.status, 200);
  assert.deepEqual(calls.at(-1), [
    'changeCollectionAssets', actorId, actorId, [usage[0].asset_id], false
  ]);

  const archived = await fetch(`${apiBase}/api/admin/file-manager/collections/${actorId}`, {
    method: 'DELETE',
    headers: headers()
  });
  assert.equal(archived.status, 204);
  assert.deepEqual(calls.at(-1), ['archiveCollection', actorId, actorId]);
});
