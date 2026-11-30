'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { after, before, test } = require('node:test');
const { createProductCatalogRouter } = require('../src/routes/productCatalogRoutes');

const actorId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const productId = 'b0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';
const calls = [];
let saveProductError = null;
const savedProduct = {
  id: productId,
  name: 'Sample jacket',
  slug: 'sample-jacket',
  status: 'draft',
  variants: [{ id: 'a0d80f1e-1e1f-4d01-a7e9-e146bf507ff0', sku: 'JKT-BLK-M' }]
};
const repository = {
  async listProducts(query) {
    calls.push(['listProducts', query]);
    return { items: [savedProduct], total: 1 };
  },
  async getProduct(id) {
    calls.push(['getProduct', id]);
    return id === productId ? savedProduct : null;
  },
  async saveProduct(id, product, requestId) {
    calls.push(['saveProduct', id, product, requestId]);
    if (saveProductError) throw saveProductError;
    return { ...savedProduct, ...product };
  },
  async archiveProduct(id, product) {
    calls.push(['archiveProduct', id, product]);
    return true;
  },
  async listTaxonomy() {
    return { categories: [], collections: [] };
  },
  async saveTaxonomyItem(id, item, requestId) {
    calls.push(['saveTaxonomyItem', id, item, requestId]);
    return { id: productId, ...item };
  },
  async archiveTaxonomyItem(id, type, itemId, requestId) {
    calls.push(['archiveTaxonomyItem', id, type, itemId, requestId]);
    return true;
  },
  async listPublicProducts(query) {
    calls.push(['listPublicProducts', query]);
    return { items: [{ id: productId, slug: 'sample-jacket', status: 'published' }], total: 1 };
  },
  async getPublicProduct(slug) {
    calls.push(['getPublicProduct', slug]);
    return slug === 'sample-jacket'
      ? { id: productId, slug, status: 'published' }
      : null;
  }
};

const app = express();
app.use(express.json());
app.use(createProductCatalogRouter({
  repository,
  limiters: { admin: (req, res, next) => next() },
  requireAdmin(req, res, next) {
    if (req.get('x-admin') !== 'yes') return res.status(401).json({ error: 'unauthorized' });
    req.adminUser = {
      id: actorId,
      permissions: (req.get('x-permissions') || '').split(',').filter(Boolean)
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

test('public product API returns only the repository public shape and validates filters', async () => {
  calls.length = 0;
  const response = await fetch(`${apiBase}/api/products?q=jacket&page=2&limit=10`);
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');
  assert.equal(result.items[0].status, 'published');
  assert.equal(result.meta.page, 2);
  assert.equal(calls[0][0], 'listPublicProducts');
  assert.equal(calls[0][1].q, 'jacket');

  const invalid = await fetch(`${apiBase}/api/products?status=draft`);
  assert.equal(invalid.status, 422);
});

test('product list requires authentication and product-read permission', async () => {
  calls.length = 0;
  assert.equal((await fetch(`${apiBase}/api/admin/products`)).status, 401);
  assert.equal((await fetch(`${apiBase}/api/admin/products`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.prices.write' }
  })).status, 403);
  assert.equal(calls.length, 0);

  const allowed = await fetch(`${apiBase}/api/admin/products?status=draft`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.products.read' }
  });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).items[0].id, productId);
});

test('catalogue staff can save product details but cannot submit prices', async () => {
  calls.length = 0;
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.products.write'
  };
  const product = {
    name: 'Sample jacket',
    slug: 'sample-jacket',
    status: 'draft',
    variants: [{ sku: 'JKT-BLK-M', attributes: { Color: 'Black', Size: 'M' } }]
  };
  const allowed = await fetch(`${apiBase}/api/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify(product)
  });
  assert.equal(allowed.status, 201);
  assert.equal(calls.filter(([name]) => name === 'saveProduct').length, 1);

  const denied = await fetch(`${apiBase}/api/admin/products`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...product,
      slug: 'priced-jacket',
      variants: [{ ...product.variants[0], priceMinor: 120000 }]
    })
  });
  assert.equal(denied.status, 403);
  assert.equal(calls.filter(([name]) => name === 'saveProduct').length, 1);
});

test('product save explains when inventory history prevents variant removal', async () => {
  saveProductError = { code: '23503' };
  try {
    const response = await fetch(`${apiBase}/api/admin/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin': 'yes',
        'x-permissions': 'apparel.products.write'
      },
      body: JSON.stringify({
        name: 'Sample jacket',
        slug: 'sample-jacket',
        status: 'draft',
        variants: [{ sku: 'JKT-BLK-M', attributes: { Color: 'Black', Size: 'M' } }]
      })
    });

    assert.equal(response.status, 422);
    assert.equal(
      (await response.json()).message,
      'A selected reference is invalid, or a variant with recorded stock movements cannot be removed.'
    );
  } finally {
    saveProductError = null;
  }
});

test('variant preview returns the full generated grid and rejects malformed product IDs', async () => {
  const response = await fetch(`${apiBase}/api/admin/products/variant-preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-admin': 'yes',
      'x-permissions': 'apparel.products.write'
    },
    body: JSON.stringify({
      productCode: 'HD',
      skuPattern: '{product}-{color}-{size}',
      axes: [
        { name: 'Color', values: ['Black', 'Blue', 'Green', 'White'] },
        { name: 'Size', values: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] }
      ]
    })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 24);

  const invalid = await fetch(`${apiBase}/api/admin/products/not-a-uuid`, {
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.products.read' }
  });
  assert.equal(invalid.status, 422);
});

test('taxonomy writes require product-write permission and validate category limits', async () => {
  calls.length = 0;
  const body = {
    type: 'categories',
    name: 'Outerwear',
    slug: 'outerwear',
    description: 'Jackets and coats',
    displayOrder: 20
  };
  const headers = {
    'Content-Type': 'application/json',
    'x-admin': 'yes',
    'x-permissions': 'apparel.products.write'
  };
  const created = await fetch(`${apiBase}/api/admin/products/taxonomy`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).item.slug, 'outerwear');
  assert.equal(calls.at(-1)[0], 'saveTaxonomyItem');

  const invalid = await fetch(`${apiBase}/api/admin/products/taxonomy`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, name: 'x'.repeat(81) })
  });
  assert.equal(invalid.status, 422);
  assert.equal(calls.filter(([name]) => name === 'saveTaxonomyItem').length, 1);
});

test('taxonomy archival validates its type and remains permission protected', async () => {
  calls.length = 0;
  const headers = {
    'x-admin': 'yes',
    'x-permissions': 'apparel.products.write'
  };
  const denied = await fetch(`${apiBase}/api/admin/products/taxonomy/categories/${productId}`, {
    method: 'DELETE',
    headers: { 'x-admin': 'yes', 'x-permissions': 'apparel.products.read' }
  });
  assert.equal(denied.status, 403);

  const invalidType = await fetch(`${apiBase}/api/admin/products/taxonomy/unknown/${productId}`, {
    method: 'DELETE',
    headers
  });
  assert.equal(invalidType.status, 422);

  const archived = await fetch(`${apiBase}/api/admin/products/taxonomy/collections/${productId}`, {
    method: 'DELETE',
    headers
  });
  assert.equal(archived.status, 204);
  assert.deepEqual(calls.at(-1), ['archiveTaxonomyItem', actorId, 'collections', productId, null]);
});

