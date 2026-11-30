'use strict';

function skuToken(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase();
}

function generateVariantMatrix({ productCode, skuPattern, axes }) {
  const axisNames = new Set();
  const normalizedAxes = axes.map((axis) => {
    const key = axis.name.toLowerCase();
    if (key === 'product') throw new TypeError('Product is a reserved SKU pattern token.');
    if (axisNames.has(key)) throw new TypeError('Variant attribute names must be unique.');
    axisNames.add(key);
    const values = [...new Set(axis.values.map((value) => value.trim()))];
    if (values.length !== axis.values.length) {
      throw new TypeError(`Values for ${axis.name} must be unique.`);
    }
    return { name: axis.name.trim(), values };
  });

  const total = normalizedAxes.reduce((count, axis) => count * axis.values.length, 1);
  if (total > 500) throw new RangeError('A product can generate at most 500 variants at a time.');

  const tokens = new Map([
    ['product', skuToken(productCode)],
    ...normalizedAxes.map((axis) => [axis.name.toLowerCase(), null])
  ]);
  if (!tokens.get('product')) throw new TypeError('Product code must contain letters or numbers.');

  const parts = skuPattern.match(/\{([^{}]+)\}/g) || [];
  if (!parts.length) throw new TypeError('SKU pattern must include at least one {attribute} token.');
  parts.forEach((part) => {
    const key = part.slice(1, -1).toLowerCase();
    if (!tokens.has(key)) throw new TypeError(`Unknown SKU pattern token: ${key}.`);
  });
  if (skuPattern.replace(/\{[^{}]+\}/g, '').includes('{') ||
      skuPattern.replace(/\{[^{}]+\}/g, '').includes('}')) {
    throw new TypeError('SKU pattern contains an invalid token.');
  }

  const variants = [];
  const uniqueSkus = new Set();
  function visit(axisIndex, attributes) {
    if (axisIndex === normalizedAxes.length) {
      const sku = skuToken(skuPattern.replace(/\{([^{}]+)\}/g, (token, name) => {
        const key = name.toLowerCase();
        return skuToken(key === 'product'
          ? productCode
          : attributes[normalizedAxes.find((axis) => axis.name.toLowerCase() === key)?.name]);
      }));
      if (!sku) throw new TypeError('SKU pattern generated an empty SKU.');
      if (uniqueSkus.has(sku)) throw new TypeError('SKU pattern generates duplicate SKUs.');
      uniqueSkus.add(sku);
      variants.push({ sku, attributes: { ...attributes }, isActive: true });
      return;
    }
    const axis = normalizedAxes[axisIndex];
    axis.values.forEach((value) => {
      visit(axisIndex + 1, { ...attributes, [axis.name]: value });
    });
  }
  visit(0, {});
  return variants;
}

module.exports = { generateVariantMatrix, skuToken };
