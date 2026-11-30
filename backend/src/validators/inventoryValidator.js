'use strict';

const { z } = require('zod');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID_PATTERN);

function queryInteger(defaultValue, maximum) {
  return z.preprocess(
    (value) => value === undefined ? defaultValue :
      typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value,
    z.number().int().min(1).max(maximum)
  );
}

const inventoryListQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  availability: z.enum(['all', 'low_stock', 'out_of_stock', 'in_stock']).default('all'),
  page: queryInteger(1, 100000),
  limit: queryInteger(50, 100)
}).strict();

const inventoryMovementSchema = z.object({
  variantId: uuid,
  movementType: z.enum(['opening', 'received', 'sold', 'returned', 'adjusted']),
  quantityDelta: z.number().int().min(-2000000000).max(2000000000).refine((value) => value !== 0),
  note: z.string().trim().min(1).max(500)
}).strict().superRefine((movement, context) => {
  const positiveOnly = ['opening', 'received', 'returned'].includes(movement.movementType);
  if (positiveOnly && movement.quantityDelta < 1) {
    context.addIssue({
      code: 'custom',
      path: ['quantityDelta'],
      message: 'This movement type requires a positive quantity.'
    });
  }
  if (movement.movementType === 'sold' && movement.quantityDelta > -1) {
    context.addIssue({
      code: 'custom',
      path: ['quantityDelta'],
      message: 'Sold stock must use a negative quantity.'
    });
  }
});

const reorderThresholdSchema = z.object({
  reorderThreshold: z.number().int().min(0).max(2000000000)
}).strict();

const reconciliationSchema = z.object({
  countedQuantity: z.number().int().min(0).max(2000000000),
  note: z.string().trim().min(1).max(500)
}).strict();

function parse(schema, value) {
  const result = schema.safeParse(value);
  if (result.success) return { value: result.data };
  return {
    errors: result.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message
    }))
  };
}

module.exports = {
  parseInventoryListQuery: (value) => parse(inventoryListQuerySchema, value),
  parseInventoryMovement: (value) => parse(inventoryMovementSchema, value),
  parseReorderThreshold: (value) => parse(reorderThresholdSchema, value),
  parseInventoryReconciliation: (value) => parse(reconciliationSchema, value)
};
