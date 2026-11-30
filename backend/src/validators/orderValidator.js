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

const orderListQuerySchema = z.object({
  status: z.enum([
    'all', 'pending_payment', 'paid', 'packed', 'shipped',
    'delivered', 'cancelled', 'returned'
  ]).default('all'),
  q: z.string().trim().max(100).default(''),
  page: queryInteger(1, 100000),
  limit: queryInteger(50, 100)
}).strict();

const orderItemSchema = z.object({
  variantId: uuid,
  quantity: z.number().int().min(1).max(100)
}).strict();

const manualOrderSchema = z.object({
  customerName: z.string().trim().min(1).max(160),
  customerPhone: z.string().trim().min(7).max(32)
    .regex(/^\+?[0-9][0-9 ()-]{5,30}$/),
  customerEmail: z.union([z.literal(''), z.string().trim().email().max(254)]).optional(),
  deliveryAddress: z.string().trim().min(1).max(1000),
  deliveryNotes: z.string().trim().max(500).default(''),
  items: z.array(orderItemSchema).min(1).max(30)
}).strict().superRefine((order, context) => {
  const variants = new Set();
  order.items.forEach((item, index) => {
    if (variants.has(item.variantId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'variantId'],
        message: 'Each variant can appear only once; combine its quantity.'
      });
    }
    variants.add(item.variantId);
  });
});

const orderActionSchema = z.object({
  action: z.enum(['confirm_payment', 'pack', 'ship', 'deliver', 'cancel']),
  note: z.string().trim().max(500).default(''),
  reference: z.string().trim().max(120).optional()
}).strict().superRefine((value, context) => {
  if (['confirm_payment', 'cancel'].includes(value.action) && !value.note) {
    context.addIssue({
      code: 'custom',
      path: ['note'],
      message: 'A reason is required for this order action.'
    });
  }
  if (['confirm_payment', 'ship'].includes(value.action) && !value.reference) {
    context.addIssue({
      code: 'custom',
      path: ['reference'],
      message: value.action === 'ship'
        ? 'A tracking or delivery reference is required.'
        : 'A receipt or payment reference is required.'
    });
  }
});

const returnItemSchema = z.object({
  orderItemId: uuid,
  quantity: z.number().int().min(1).max(100)
}).strict();

const returnSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  items: z.array(returnItemSchema).min(1).max(30)
}).strict().superRefine((value, context) => {
  const itemIds = new Set();
  value.items.forEach((item, index) => {
    if (itemIds.has(item.orderItemId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'orderItemId'],
        message: 'Each order item can appear only once; combine its quantity.'
      });
    }
    itemIds.add(item.orderItemId);
  });
});

const returnDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  decisionNote: z.string().trim().min(1).max(500)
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
  parseOrderListQuery: (value) => parse(orderListQuerySchema, value),
  parseManualOrder: (value) => parse(manualOrderSchema, value),
  parseOrderAction: (value) => parse(orderActionSchema, value),
  parseReturn: (value) => parse(returnSchema, value),
  parseReturnDecision: (value) => parse(returnDecisionSchema, value)
};
