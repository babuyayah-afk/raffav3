'use strict';

const { z } = require('zod');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID_PATTERN);
const slug = z.string().trim().min(1).max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers, and hyphens.');
const priceMinor = z.number().int().min(0).max(1000000000000);

function queryInteger(defaultValue, maximum) {
  return z.preprocess(
    (value) => value === undefined ? defaultValue :
      typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value,
    z.number().int().min(1).max(maximum)
  );
}

const listQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  status: z.enum(['all', 'draft', 'review', 'scheduled', 'published', 'archived']).default('all'),
  categoryId: uuid.optional(),
  collectionId: uuid.optional(),
  page: queryInteger(1, 10000),
  limit: queryInteger(25, 100),
  sort: z.enum(['name', 'updated_at', 'created_at', 'status']).default('updated_at'),
  order: z.enum(['asc', 'desc']).default('desc')
}).strict();

const publicListQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  category: z.string().trim().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  page: queryInteger(1, 10000),
  limit: queryInteger(25, 100),
  sort: z.enum(['name', 'updated_at', 'created_at']).default('updated_at'),
  order: z.enum(['asc', 'desc']).default('desc')
}).strict();

const attributeSchema = z.record(
  z.string().trim().min(1).max(40),
  z.string().trim().min(1).max(80)
);

const variantSchema = z.object({
  id: uuid.optional(),
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  barcode: z.string().trim().max(64).regex(/^[A-Za-z0-9._-]*$/).optional().default(''),
  isActive: z.boolean().optional().default(true),
  imageAssetId: uuid.nullable().optional(),
  attributes: attributeSchema.default({}),
  priceMinor: priceMinor.optional()
}).strict();

const productSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(160),
  slug,
  description: z.string().max(5000).default(''),
  status: z.enum(['draft', 'review', 'scheduled', 'published']).default('draft'),
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  categoryIds: z.array(uuid).max(50).default([]),
  collectionIds: z.array(uuid).max(50).default([]),
  variants: z.array(variantSchema).min(1).max(250),
  media: z.array(z.object({
    assetId: uuid,
    variantId: uuid.nullable().optional(),
    position: z.number().int().min(0).max(1000).default(0),
    altText: z.string().max(300).default('')
  }).strict()).max(100).default([])
}).strict().superRefine((product, context) => {
  if ((product.status === 'scheduled') !== Boolean(product.scheduledAt)) {
    context.addIssue({
      code: 'custom',
      path: ['scheduledAt'],
      message: 'A scheduled product needs a publication date; other statuses must not include one.'
    });
  }
  const skus = new Set();
  const barcodes = new Set();
  product.variants.forEach((variant, index) => {
    const sku = variant.sku.trim().toUpperCase();
    if (skus.has(sku)) {
      context.addIssue({
        code: 'custom',
        path: ['variants', index, 'sku'],
        message: 'Variant SKUs must be unique within the product.'
      });
    }
    skus.add(sku);
    const barcode = variant.barcode.trim().toUpperCase();
    if (barcode && barcodes.has(barcode)) {
      context.addIssue({
        code: 'custom',
        path: ['variants', index, 'barcode'],
        message: 'Variant barcodes must be unique within the product.'
      });
    }
    if (barcode) barcodes.add(barcode);
  });
  for (const [field, values] of [
    ['categoryIds', product.categoryIds],
    ['collectionIds', product.collectionIds]
  ]) {
    if (new Set(values).size !== values.length) {
      context.addIssue({
        code: 'custom',
        path: [field],
        message: 'Selections must not contain duplicates.'
      });
    }
  }
});

const variantPreviewSchema = z.object({
  productCode: z.string().trim().min(1).max(32),
  skuPattern: z.string().trim().min(1).max(64),
  axes: z.array(z.object({
    name: z.string().trim().min(1).max(40),
    values: z.array(z.string().trim().min(1).max(80)).min(1).max(100)
  }).strict()).min(1).max(5)
}).strict();

const taxonomyItemSchema = z.object({
  id: uuid.optional(),
  type: z.enum(['categories', 'collections']),
  name: z.string().trim().min(1).max(100),
  slug,
  description: z.string().max(1200).default(''),
  displayOrder: z.number().int().min(-100000).max(100000).default(0)
}).strict().superRefine((item, context) => {
  if (item.type === 'categories' && item.name.length > 80) {
    context.addIssue({
      code: 'custom',
      path: ['name'],
      message: 'Category names may not exceed 80 characters.'
    });
  }
});

function parsed(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return { value: result.data };
  return {
    errors: result.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message
    }))
  };
}

function parseListQuery(input) {
  return parsed(listQuerySchema, input);
}

function parseProduct(input) {
  return parsed(productSchema, input);
}

function parsePublicListQuery(input) {
  return parsed(publicListQuerySchema, input);
}

function parseVariantPreview(input) {
  return parsed(variantPreviewSchema, input);
}

function parseTaxonomyItem(input) {
  return parsed(taxonomyItemSchema, input);
}

function parseTaxonomyType(input) {
  return parsed(z.enum(['categories', 'collections']), input);
}

module.exports = {
  parseListQuery,
  parseProduct,
  parsePublicListQuery,
  parseVariantPreview,
  parseTaxonomyItem,
  parseTaxonomyType
};
