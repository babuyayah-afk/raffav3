'use strict';

const { z } = require('zod');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID_PATTERN);
const phone = z.string().trim().min(7).max(32).regex(/^\+?[0-9][0-9 ()-]{5,30}$/);
const item = z.object({
  variantId: uuid,
  quantity: z.number().int().min(1).max(100)
}).strict();
const items = z.array(item).min(1).max(30).superRefine((value, context) => {
  const seen = new Set();
  value.forEach((entry, index) => {
    if (seen.has(entry.variantId)) {
      context.addIssue({
        code: 'custom',
        path: [index, 'variantId'],
        message: 'Each variant can appear only once; combine its quantity.'
      });
    }
    seen.add(entry.variantId);
  });
});

const quoteSchema = z.object({
  items,
  zoneId: uuid,
  method: z.enum(['standard', 'express'])
}).strict();

const checkoutSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  customerEmail: z.union([z.literal(''), z.string().trim().email().max(254)]),
  customerPhone: phone,
  paymentPhone: phone,
  deliveryAddress: z.string().trim().min(1).max(800),
  deliveryArea: z.string().trim().min(1).max(160),
  deliveryCity: z.string().trim().min(1).max(100),
  deliveryPostcode: z.string().trim().max(24).default(''),
  deliveryNotes: z.string().trim().max(500).default(''),
  deliveryZoneId: uuid,
  deliveryMethod: z.enum(['standard', 'express']),
  accessToken: z.string().regex(/^[0-9a-f]{64}$/i),
  items
}).strict();

const quoteRequestSchema = z.object({
  customerName: z.string().trim().min(2).max(160),
  customerEmail: z.string().trim().email().max(254),
  customerPhone: phone,
  deliveryAddress: z.string().trim().min(1).max(800),
  areaText: z.string().trim().min(2).max(160),
  items
}).strict();

const zoneSchema = z.object({
  id: uuid.optional(),
  areaName: z.string().trim().min(1).max(100),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
  displayOrder: z.number().int().min(0).max(100000),
  standardFeeMinor: z.number().int().min(0).max(100000000000),
  expressFeeMinor: z.number().int().min(0).max(100000000000).nullable(),
  standardWindow: z.string().trim().max(120),
  expressWindow: z.string().trim().max(120),
  availableDays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  freeDeliveryEligible: z.boolean(),
  specialHandlingFeeMinor: z.number().int().min(0).max(100000000000),
  minimumOrderMinor: z.number().int().min(0).max(100000000000),
  active: z.boolean(),
  restrictedFrom: z.union([z.literal(''), z.string().datetime()]),
  restrictedUntil: z.union([z.literal(''), z.string().datetime()]),
  restrictionMessage: z.string().trim().max(300)
}).strict().superRefine((value, context) => {
  if (new Set(value.availableDays).size !== value.availableDays.length) {
    context.addIssue({
      code: 'custom',
      path: ['availableDays'],
      message: 'Delivery days must not contain duplicates.'
    });
  }
  if (value.restrictedFrom && value.restrictedUntil &&
      Date.parse(value.restrictedUntil) <= Date.parse(value.restrictedFrom)) {
    context.addIssue({
      code: 'custom',
      path: ['restrictedUntil'],
      message: 'The restriction end must be after its start.'
    });
  }
  if ((value.restrictedFrom || value.restrictedUntil) && !value.restrictionMessage) {
    context.addIssue({
      code: 'custom',
      path: ['restrictionMessage'],
      message: 'Add a customer-facing message for a temporary restriction.'
    });
  }
});

const settingsSchema = z.object({
  dispatchOrigin: z.string().trim().min(1).max(120),
  minimumOrderMinor: z.number().int().min(0).max(100000000000),
  freeDeliveryEnabled: z.boolean(),
  freeDeliveryThresholdMinor: z.number().int().min(0).max(100000000000).nullable(),
  freeDeliveryAppliesToExpress: z.boolean(),
  handlingFeesMinor: z.object({
    bulky: z.number().int().min(0).max(100000000000),
    fragile: z.number().int().min(0).max(100000000000),
    perishable: z.number().int().min(0).max(100000000000),
    event: z.number().int().min(0).max(100000000000)
  }).strict(),
  customQuoteRequestsEnabled: z.boolean(),
  restrictedFrom: z.union([z.literal(''), z.string().datetime()]),
  restrictedUntil: z.union([z.literal(''), z.string().datetime()]),
  restrictionMessage: z.string().trim().max(300)
}).strict().superRefine((value, context) => {
  if (value.freeDeliveryEnabled && value.freeDeliveryThresholdMinor === null) {
    context.addIssue({
      code: 'custom',
      path: ['freeDeliveryThresholdMinor'],
      message: 'Set a threshold before enabling free delivery.'
    });
  }
  if (value.restrictedFrom && value.restrictedUntil &&
      Date.parse(value.restrictedUntil) <= Date.parse(value.restrictedFrom)) {
    context.addIssue({
      code: 'custom',
      path: ['restrictedUntil'],
      message: 'The restriction end must be after its start.'
    });
  }
  if ((value.restrictedFrom || value.restrictedUntil) && !value.restrictionMessage) {
    context.addIssue({
      code: 'custom',
      path: ['restrictionMessage'],
      message: 'Add a customer-facing message for a temporary restriction.'
    });
  }
});

const handlingSchema = z.object({
  productId: uuid,
  handlingClasses: z.array(z.enum(['bulky', 'fragile', 'perishable'])).max(3)
}).strict();

const quoteDecisionSchema = z.object({
  status: z.enum(['quoted', 'declined']),
  quotedFeeMinor: z.number().int().min(0).max(100000000000).nullable(),
  estimate: z.string().trim().max(120),
  responseNote: z.string().trim().max(1000)
}).strict().superRefine((value, context) => {
  if (value.status === 'quoted' && value.quotedFeeMinor === null) {
    context.addIssue({
      code: 'custom',
      path: ['quotedFeeMinor'],
      message: 'A quoted fee is required when the request is quoted.'
    });
  }
  if (value.status === 'declined' && value.quotedFeeMinor !== null) {
    context.addIssue({
      code: 'custom',
      path: ['quotedFeeMinor'],
      message: 'A declined request cannot have a quoted fee.'
    });
  }
});

const publicStatusSchema = z.object({
  orderNumber: z.string().trim().regex(/^RFA-[0-9]{7}$/),
  accessToken: z.string().regex(/^[0-9a-f]{64}$/i)
}).strict();
const retryPaymentSchema = publicStatusSchema.extend({
  paymentPhone: phone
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
  parseDeliveryQuote: (value) => parse(quoteSchema, value),
  parseCheckout: (value) => parse(checkoutSchema, value),
  parseQuoteRequest: (value) => parse(quoteRequestSchema, value),
  parseDeliveryZone: (value) => parse(zoneSchema, value),
  parseDeliverySettings: (value) => parse(settingsSchema, value),
  parseProductHandling: (value) => parse(handlingSchema, value),
  parseQuoteDecision: (value) => parse(quoteDecisionSchema, value),
  parsePublicStatus: (value) => parse(publicStatusSchema, value),
  parseRetryPayment: (value) => parse(retryPaymentSchema, value)
};
