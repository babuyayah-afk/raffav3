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

function parseInventoryAdjustmentCsv(csv) {
  if (typeof csv !== 'string' || csv.length === 0 || Buffer.byteLength(csv, 'utf8') > 1_000_000) {
    return { errors: [{ field: 'csv', message: 'Choose a CSV file no larger than 1 MB.' }] };
  }

  const records = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let quoteClosed = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        quoteClosed = true;
      } else {
        field += character;
      }
    } else if (quoteClosed && character === ',') {
      fields.push(field);
      field = '';
      quoteClosed = false;
    } else if (quoteClosed && (character === '\n' || character === '\r')) {
      fields.push(field);
      if (fields.some((value) => value.trim() !== '')) records.push(fields);
      fields = [];
      field = '';
      quoteClosed = false;
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
    } else if (quoteClosed) {
      return { errors: [{ field: 'csv', message: 'Unexpected text after a quoted CSV field.' }] };
    } else if (character === '"') {
      if (field !== '') {
        return { errors: [{ field: 'csv', message: 'A quoted CSV field must start at the beginning of a column.' }] };
      }
      quoted = true;
    } else if (character === ',') {
      fields.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
      fields.push(field);
      if (fields.some((value) => value.trim() !== '')) records.push(fields);
      fields = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (quoted) {
    return { errors: [{ field: 'csv', message: 'A quoted CSV field is not closed.' }] };
  }
  fields.push(field);
  if (fields.some((value) => value.trim() !== '')) records.push(fields);

  if (!records.length || records.length === 1) {
    return { errors: [{ field: 'csv', message: 'Add a header and at least one adjustment row.' }] };
  }
  const header = records[0].map((value) => value.trim().toLowerCase());
  header[0] = header[0].replace(/^\uFEFF/, '');
  if (header.length !== 3 ||
      header[0] !== 'sku' ||
      header[1] !== 'quantity_delta' ||
      header[2] !== 'note') {
    return {
      errors: [{
        field: 'csv',
        message: 'The header must be exactly: sku,quantity_delta,note.'
      }]
    };
  }
  if (records.length - 1 > 500) {
    return { errors: [{ field: 'csv', message: 'A file can contain at most 500 adjustments.' }] };
  }

  const seenSkus = new Set();
  const rows = [];
  const errors = [];
  records.slice(1).forEach((record, index) => {
    const line = index + 2;
    if (record.length !== 3) {
      errors.push({ field: `line ${line}`, message: 'Each row must contain exactly three columns.' });
      return;
    }
    const [rawSku, rawDelta, rawNote] = record;
    const sku = rawSku.trim();
    const deltaText = rawDelta.trim();
    const note = rawNote.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(sku)) {
      errors.push({ field: `line ${line}`, message: 'SKU is missing or contains unsupported characters.' });
      return;
    }
    const normalizedSku = sku.toLowerCase();
    if (seenSkus.has(normalizedSku)) {
      errors.push({ field: `line ${line}`, message: `SKU ${sku} appears more than once.` });
      return;
    }
    seenSkus.add(normalizedSku);
    if (!/^-?\d{1,10}$/.test(deltaText)) {
      errors.push({ field: `line ${line}`, message: 'Quantity delta must be a whole number.' });
      return;
    }
    const quantityDelta = Number(deltaText);
    if (!Number.isSafeInteger(quantityDelta) ||
        quantityDelta === 0 ||
        Math.abs(quantityDelta) > 2_000_000_000) {
      errors.push({ field: `line ${line}`, message: 'Quantity delta must be non-zero and within the supported limit.' });
      return;
    }
    if (!note || note.length > 500) {
      errors.push({ field: `line ${line}`, message: 'A reason of 1–500 characters is required.' });
      return;
    }
    rows.push({ line, sku, quantityDelta, note });
  });
  if (errors.length) return { errors };
  return { value: rows };
}

module.exports = {
  parseInventoryListQuery: (value) => parse(inventoryListQuerySchema, value),
  parseInventoryMovement: (value) => parse(inventoryMovementSchema, value),
  parseReorderThreshold: (value) => parse(reorderThresholdSchema, value),
  parseInventoryReconciliation: (value) => parse(reconciliationSchema, value),
  parseInventoryAdjustmentCsv
};
