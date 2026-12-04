'use strict';

const { z } = require('zod');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID_PATTERN);

const listQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  filter: z.enum(['all', 'recent', 'starred']).default('all'),
  type: z.enum(['all', 'image', 'video', 'document']).default('all'),
  folderId: uuid.optional(),
  collectionId: uuid.optional(),
  root: z.enum(['true', 'false']).default('false'),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  minSizeMb: z.coerce.number().int().min(0).max(50).optional(),
  maxSizeMb: z.coerce.number().int().min(0).max(50).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(36),
  sort: z.enum(['created_at', 'display_name', 'file_size_bytes']).default('created_at'),
  order: z.enum(['asc', 'desc']).default('desc')
}).strict().superRefine((query, context) => {
  if (query.collectionId && (query.folderId || query.root === 'true')) {
    context.addIssue({
      code: 'custom',
      path: ['collectionId'],
      message: 'Choose a folder or collection, not both.'
    });
  }
  for (const field of ['fromDate', 'toDate']) {
    if (query[field] && Number.isNaN(Date.parse(`${query[field]}T00:00:00.000Z`))) {
      context.addIssue({
        code: 'custom',
        path: [field],
        message: 'Enter a valid calendar date.'
      });
    }
  }
  if (query.fromDate && query.toDate && query.fromDate > query.toDate) {
    context.addIssue({
      code: 'custom',
      path: ['toDate'],
      message: 'The end date must not be earlier than the start date.'
    });
  }
  if (query.minSizeMb != null && query.maxSizeMb != null &&
      query.minSizeMb > query.maxSizeMb) {
    context.addIssue({
      code: 'custom',
      path: ['maxSizeMb'],
      message: 'The maximum size must not be smaller than the minimum size.'
    });
  }
});

const assetUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(160),
  altText: z.string().max(500).default(''),
  description: z.string().max(2000).default(''),
  category: z.string().trim().max(80).default(''),
  tags: z.array(
    z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9][A-Za-z0-9 _-]*$/)
  ).max(30).default([]),
  isStarred: z.boolean(),
  folderId: uuid.nullable().default(null)
}).strict().superRefine((asset, context) => {
  const tags = asset.tags.map((tag) => tag.toLowerCase());
  if (new Set(tags).size !== tags.length) {
    context.addIssue({
      code: 'custom',
      path: ['tags'],
      message: 'Tags must not contain duplicates.'
    });
  }
});

const folderSchema = z.object({
  name: z.string().trim().min(1).max(100),
  parentId: uuid.nullable().default(null)
}).strict();

const collectionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default('')
}).strict();

const collectionAssetsSchema = z.object({
  ids: z.array(uuid).min(1).max(100).refine(
    (ids) => new Set(ids).size === ids.length,
    'Asset IDs must be unique.'
  )
}).strict();

const archiveSchema = z.object({
  ids: z.array(uuid).min(1).max(100).refine(
    (ids) => new Set(ids).size === ids.length,
    'Asset IDs must be unique.'
  )
}).strict();

const uploadQuerySchema = z.object({
  name: z.string().trim().min(1).max(255).refine(
    (name) => !/[\u0000-\u001f\u007f]/.test(name),
    'Filename must not contain control characters.'
  ),
  displayName: z.string().trim().min(1).max(160).optional(),
  altText: z.string().max(500).default(''),
  description: z.string().max(2000).default(''),
  category: z.string().trim().max(80).default(''),
  folderId: z.union([uuid, z.literal('')]).optional()
}).strict();

function parsed(schema, value) {
  const result = schema.safeParse(value);
  return result.success
    ? { value: result.data }
    : { errors: result.error.issues.map((issue) => issue.message) };
}

function parseListQuery(value) {
  return parsed(listQuerySchema, value);
}

function parseAssetUpdate(value) {
  return parsed(assetUpdateSchema, value);
}

function parseFolder(value) {
  return parsed(folderSchema, value);
}

function parseCollection(value) {
  return parsed(collectionSchema, value);
}

function parseCollectionAssets(value) {
  return parsed(collectionAssetsSchema, value);
}

function parseArchive(value) {
  return parsed(archiveSchema, value);
}

function parseUploadQuery(value) {
  return parsed(uploadQuerySchema, value);
}

module.exports = {
  parseArchive,
  parseAssetUpdate,
  parseCollection,
  parseCollectionAssets,
  parseFolder,
  parseListQuery,
  parseUploadQuery
};
