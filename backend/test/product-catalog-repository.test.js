'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createProductCatalogRepository } = require('../src/repositories/productCatalogRepository');

function repositoryWithRpc(handler) {
  const calls = [];
  const repository = createProductCatalogRepository({
    from() {
      throw new Error('A database table was not expected.');
    },
    async rpc(name, args) {
      calls.push([name, args]);
      return handler(name, args);
    },
    storage: { from() {} }
  });
  return { repository, calls };
}

test('scheduled publishing calls the audited database function and returns its count', async () => {
  const { repository, calls } = repositoryWithRpc(async () => ({ data: 2, error: null }));

  assert.equal(await repository.publishDueProducts(), 2);
  assert.deepEqual(calls, [['publish_due_apparel_products', undefined]]);
});

test('scheduled publishing rejects malformed function results and propagates database errors', async () => {
  const malformed = repositoryWithRpc(async () => ({ data: 'two', error: null }));
  await assert.rejects(malformed.repository.publishDueProducts(), /invalid count/);

  const failed = repositoryWithRpc(async () => ({
    data: null,
    error: { code: '42883', message: 'function not found' }
  }));
  await assert.rejects(failed.repository.publishDueProducts(), /publish scheduled apparel products failed/);
});

test('taxonomy changes call the permission-checked RPC with actor and request IDs', async () => {
  const item = { type: 'categories', name: 'Outerwear', slug: 'outerwear' };
  const { repository, calls } = repositoryWithRpc(async () => ({
    data: { id: 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0', ...item },
    error: null
  }));

  const result = await repository.saveTaxonomyItem('actor-id', item, 'request-id');
  assert.equal(result.slug, 'outerwear');
  assert.deepEqual(calls[0], [
    'save_admin_apparel_taxonomy',
    {
      p_actor_user_id: 'actor-id',
      p_type: 'categories',
      p_item: item,
      p_request_id: 'request-id'
    }
  ]);
});
