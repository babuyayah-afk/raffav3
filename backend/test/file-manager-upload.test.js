'use strict';

const assert = require('node:assert/strict');
const sharp = require('sharp');
const { test } = require('node:test');
const {
  InvalidFileUploadError,
  validateUpload
} = require('../src/services/fileManagerUploads');

test('validates file content, names, and supported media types', async () => {
  const text = await validateUpload({
    buffer: Buffer.from('RAFA media note', 'utf8'),
    contentType: 'text/plain',
    fileName: 'event-notes.txt'
  });
  assert.equal(text.extension, 'txt');
  assert.equal(text.originalName, 'event-notes.txt');
  assert.deepEqual(text.variants, []);

  await assert.rejects(
    validateUpload({
      buffer: Buffer.from('%PDF-1.7'),
      contentType: 'image/png',
      fileName: 'image.png'
    }),
    InvalidFileUploadError
  );
  await assert.rejects(
    validateUpload({
      buffer: Buffer.from('notes'),
      contentType: 'text/plain',
      fileName: 'notes.pdf'
    }),
    InvalidFileUploadError
  );
  await assert.rejects(
    validateUpload({
      buffer: Buffer.from('notes'),
      contentType: 'application/zip',
      fileName: 'archive.zip'
    }),
    InvalidFileUploadError
  );
});

test('decodes supported images and prepares private web-optimized variants', async () => {
  const source = await sharp({
    create: {
      width: 12,
      height: 8,
      channels: 3,
      background: { r: 240, g: 120, b: 20 }
    }
  }).png().toBuffer();
  const image = await validateUpload({
    buffer: source,
    contentType: 'image/png',
    fileName: 'campaign-photo.png'
  });

  assert.deepEqual(image.dimensions, { width: 12, height: 8 });
  assert.deepEqual(image.variants.map((variant) => variant.variant), ['optimized', 'thumbnail']);
  assert.ok(image.variants.every((variant) =>
    variant.contentType === 'image/webp' && variant.buffer.length > 0));
});
