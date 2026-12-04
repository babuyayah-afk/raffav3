'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFileManagerRepository } = require('../src/repositories/fileManagerRepository');

function createDependencies({ failUpload = false, bucketExists = true } = {}) {
  const calls = [];
  const client = {
    from(table) {
      if (table === 'media_assets') {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    return { data: null, error: null };
                  }
                };
              }
            };
          }
        };
      }
      if (table === 'media_upload_jobs') {
        return {
          async insert(value) {
            calls.push(['create-job', value]);
            return { data: null, error: null };
          },
          update(value) {
            return {
              async eq(column, id) {
                calls.push(['update-job', value, column, id]);
                return { error: null };
              }
            };
          }
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    storage: {
      async getBucket(bucket) {
        calls.push(['get-bucket', bucket]);
        return bucketExists
          ? { data: { id: bucket }, error: null }
          : { data: null, error: { statusCode: '404', message: 'Bucket not found' } };
      },
      from(bucket) {
        return {
          async upload(path, buffer, options) {
            calls.push(['upload', bucket, path, buffer, options]);
            return failUpload
              ? { data: null, error: { message: 'upload interrupted', code: 'storage_error' } }
              : { data: { path }, error: null };
          },
          async remove(paths) {
            calls.push(['remove', bucket, paths]);
            return { data: paths, error: null };
          }
        };
      }
    },
    async rpc(name, args) {
      calls.push(['rpc', name, args]);
      return { data: { id: args.p_asset_id }, error: null };
    }
  };
  return {
    calls,
    repository: createFileManagerRepository(client)
  };
}

function sampleFile() {
  return {
    buffer: Buffer.from('original bytes'),
    contentType: 'image/png',
    originalName: 'poster.png',
    extension: 'png',
    dimensions: { width: 1200, height: 800 },
    variants: [{
      variant: 'thumbnail',
      buffer: Buffer.from('thumbnail bytes'),
      contentType: 'image/webp'
    }]
  };
}

test('uploads originals and variants to Supabase Storage and registers matching metadata', async () => {
  const { calls, repository } = createDependencies();

  const asset = await repository.uploadAsset('actor-id', sampleFile(), {
    displayName: 'Poster',
    altText: 'Event poster',
    description: '',
    category: 'Events',
    folderId: null
  });

  assert.match(asset.id, /^[0-9a-f-]{36}$/);
  assert.equal(await repository.isStorageConfigured(), true);
  const uploads = calls.filter(([name]) => name === 'upload');
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every(([, bucket, path]) =>
    bucket === 'showcase-media' && path.startsWith(`${asset.id}/`)));
  assert.ok(uploads.every(([, , , , options]) =>
    options.upsert === false && options.cacheControl === 'private, max-age=60'));
  const registration = calls.find(([name]) => name === 'rpc');
  assert.equal(registration[1], 'register_file_manager_asset');
  assert.equal(registration[2].p_storage_provider, 'supabase');
  assert.equal(registration[2].p_storage_bucket, 'showcase-media');
  assert.deepEqual(registration[2].p_versions.map((version) => version.variant), ['thumbnail']);
  assert.equal(registration[2].p_versions[0].storage_provider, 'supabase');
  assert.equal(registration[2].p_versions[0].storage_bucket, 'showcase-media');
});

test('failed Supabase uploads clean up attempted objects and mark the job failed', async () => {
  const { calls, repository } = createDependencies({ failUpload: true });

  await assert.rejects(
    repository.uploadAsset('actor-id', sampleFile(), { displayName: 'Poster' }),
    /upload interrupted/
  );

  const attemptedPath = calls.find(([name]) => name === 'upload')[2];
  assert.deepEqual(calls.find(([name]) => name === 'remove')[2], [attemptedPath]);
  assert.equal(calls.find(([name]) => name === 'update-job')[1].status, 'failed');
  assert.equal(calls.some(([name]) => name === 'rpc'), false);
});

test('reports a missing Supabase bucket before starting an upload job', async () => {
  const { calls, repository } = createDependencies({ bucketExists: false });

  assert.equal(await repository.isStorageConfigured(), false);
  await assert.rejects(
    repository.uploadAsset('actor-id', sampleFile(), { displayName: 'Poster' }),
    (error) => error.code === 'MEDIA_STORAGE_NOT_CONFIGURED'
  );
  assert.equal(calls.some(([name]) => name === 'create-job'), false);
  assert.equal(calls.some(([name]) => name === 'upload'), false);
});
