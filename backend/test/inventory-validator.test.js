'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  parseInventoryListQuery,
  parseInventoryMovement,
  parseReorderThreshold,
  parseInventoryReconciliation,
  parseInventoryAdjustmentCsv
} = require('../src/validators/inventoryValidator');

const variantId = 'c0d80f1e-1e1f-4d01-a7e9-e146bf507ff0';

test('inventory list query applies safe defaults and rejects unsupported filters', () => {
  assert.deepEqual(parseInventoryListQuery({}).value, {
    q: '',
    availability: 'all',
    page: 1,
    limit: 50
  });
  assert.ok(parseInventoryListQuery({ availability: 'negative' }).errors);
  assert.ok(parseInventoryListQuery({ page: '0' }).errors);
});

test('inventory movement validation enforces movement direction and requires a reason', () => {
  assert.equal(parseInventoryMovement({
    variantId,
    movementType: 'received',
    quantityDelta: 12,
    note: 'Supplier delivery'
  }).value.quantityDelta, 12);
  assert.ok(parseInventoryMovement({
    variantId,
    movementType: 'sold',
    quantityDelta: 2,
    note: 'Manual sale'
  }).errors);
  assert.ok(parseInventoryMovement({
    variantId,
    movementType: 'adjusted',
    quantityDelta: 0,
    note: ''
  }).errors);
});

test('reorder thresholds and physical counts are non-negative bounded integers', () => {
  assert.equal(parseReorderThreshold({ reorderThreshold: 5 }).value.reorderThreshold, 5);
  assert.ok(parseReorderThreshold({ reorderThreshold: -1 }).errors);
  assert.equal(parseInventoryReconciliation({
    countedQuantity: 0,
    note: 'Cycle count'
  }).value.countedQuantity, 0);
  assert.ok(parseInventoryReconciliation({
    countedQuantity: -1,
    note: 'Cycle count'
  }).errors);
});

test('CSV inventory adjustments preserve quoted notes and reject malformed quoting and duplicate SKUs', () => {
  const parsed = parseInventoryAdjustmentCsv(
    'sku,quantity_delta,note\r\nJKT-BLK-M,-2,"Cycle count, ""verified"""\r\n'
  );
  assert.deepEqual(parsed.value, [{
    line: 2,
    sku: 'JKT-BLK-M',
    quantityDelta: -2,
    note: 'Cycle count, "verified"'
  }]);

  assert.match(parseInventoryAdjustmentCsv(
    'sku,quantity_delta,note\nJKT-BLK-M,1,un"closed\n'
  ).errors[0].message, /quoted CSV field must start/);
  assert.match(parseInventoryAdjustmentCsv(
    'sku,quantity_delta,note\nJKT-BLK-M,1,First\njkt-blk-m,2,Second\n'
  ).errors[0].message, /appears more than once/);
});
