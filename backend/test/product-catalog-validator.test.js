'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  parseListQuery,
  parseProduct,
  parsePublicListQuery,
  parseVariantPreview,
  parseTaxonomyItem,
  parseTaxonomyType
} = require('../src/validators/productCatalogValidator');
const { generateVariantMatrix } = require('../src/services/productCatalog');

const categoryId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';

test('product list query validates supported filters and pagination', () => {
  const parsed = parseListQuery({
    q: 'blazer',
    status: 'draft',
    page: '2',
    limit: '50',
    sort: 'name',
    order: 'asc'
  });
  assert.equal(parsed.errors, undefined);
  assert.equal(parsed.value.page, 2);
  assert.equal(parseListQuery({ limit: '500' }).errors[0].field, 'limit');
  assert.ok(parsePublicListQuery({ status: 'draft' }).errors);
});

test('product payload rejects duplicate identifiers and inconsistent schedules', () => {
  const product = {
    name: 'Sample jacket',
    slug: 'sample-jacket',
    status: 'draft',
    categoryIds: [categoryId],
    variants: [
      { sku: 'JKT-BLK-M', barcode: '123', attributes: { Color: 'Black', Size: 'M' } },
      { sku: 'jkt-blk-m', barcode: '123', attributes: { Color: 'Black', Size: 'M' } }
    ]
  };
  const duplicate = parseProduct(product);
  assert.deepEqual(
    duplicate.errors.filter((issue) => ['variants.1.sku', 'variants.1.barcode'].includes(issue.field))
      .map((issue) => issue.field),
    ['variants.1.sku', 'variants.1.barcode']
  );
  assert.ok(parseProduct({ ...product, variants: [product.variants[0]], status: 'scheduled' }).errors
    .some((issue) => issue.field === 'scheduledAt'));
  assert.equal(parseProduct({
    ...product,
    variants: [product.variants[0]],
    categoryIds: [categoryId],
    scheduledAt: '2026-12-01T10:00:00+03:00',
    status: 'scheduled'
  }).errors, undefined);
});

test('taxonomy validation enforces type-specific name limits and normalized slugs', () => {
  const parsed = parseTaxonomyItem({
    type: 'collections',
    name: 'New arrivals',
    slug: 'new-arrivals'
  });
  assert.equal(parsed.errors, undefined);
  assert.equal(parsed.value.displayOrder, 0);
  assert.ok(parseTaxonomyItem({
    type: 'categories',
    name: 'x'.repeat(81),
    slug: 'outerwear'
  }).errors);
  assert.ok(parseTaxonomyItem({
    type: 'categories',
    name: 'Outerwear',
    slug: 'Outerwear'
  }).errors);
  assert.ok(parseTaxonomyType('unknown').errors);
});

test('variant matrix generates all unique combinations for four colours and six sizes', () => {
  const input = {
    productCode: 'HD',
    skuPattern: '{product}-{color}-{size}',
    axes: [
      { name: 'Color', values: ['Black', 'Blue', 'Green', 'White'] },
      { name: 'Size', values: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] }
    ]
  };
  assert.equal(parseVariantPreview(input).errors, undefined);
  const variants = generateVariantMatrix(input);
  assert.equal(variants.length, 24);
  assert.equal(new Set(variants.map((variant) => variant.sku)).size, 24);
  assert.equal(variants[0].sku, 'HD-BLACK-XS');
  assert.deepEqual(variants[0].attributes, { Color: 'Black', Size: 'XS' });
});

test('variant matrix rejects duplicate SKUs, repeated axes, and excessive combinations', () => {
  assert.throws(() => generateVariantMatrix({
    productCode: 'T',
    skuPattern: '{product}',
    axes: [{ name: 'Color', values: ['Black', 'Black'] }]
  }), /unique/);
  assert.throws(() => generateVariantMatrix({
    productCode: 'T',
    skuPattern: '{product}-{color}',
    axes: [{ name: 'Color', values: ['Black'] }, { name: 'color', values: ['White'] }]
  }), /unique/);
  assert.throws(() => generateVariantMatrix({
    productCode: 'T',
    skuPattern: '{product}-{size}',
    axes: [{ name: 'Size', values: Array.from({ length: 501 }, (_, index) => `S${index}`) }]
  }), /500/);
});

