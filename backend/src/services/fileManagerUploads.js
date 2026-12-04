'use strict';

const path = require('node:path');
const { TextDecoder } = require('node:util');
const sharp = require('sharp');

const MAX_UPLOAD_BYTES = Number(process.env.RAFA_MEDIA_MAX_FILE_BYTES || 52428800);
if (!Number.isSafeInteger(MAX_UPLOAD_BYTES) || MAX_UPLOAD_BYTES < 1 ||
    MAX_UPLOAD_BYTES > 52428800) {
  throw new Error('RAFA_MEDIA_MAX_FILE_BYTES must be an integer between 1 and 52428800.');
}
const MAX_UPLOAD_COUNT = Number(process.env.RAFA_MEDIA_MAX_UPLOAD_COUNT || 20);
if (!Number.isSafeInteger(MAX_UPLOAD_COUNT) || MAX_UPLOAD_COUNT < 1 ||
    MAX_UPLOAD_COUNT > 100) {
  throw new Error('RAFA_MEDIA_MAX_UPLOAD_COUNT must be an integer between 1 and 100.');
}

const MIME_TYPES = Object.freeze({
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
  'application/pdf': ['pdf'],
  'video/mp4': ['mp4'],
  'video/webm': ['webm'],
  'text/plain': ['txt'],
  'text/csv': ['csv']
});

function isValidContent(buffer, contentType) {
  if (contentType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff &&
      buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (contentType === 'image/png') {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (contentType === 'image/webp') {
    return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP';
  }
  if (contentType === 'image/avif') {
    return buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp' &&
      ['avif', 'avis', 'mif1'].includes(buffer.toString('ascii', 8, 12));
  }
  if (contentType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (contentType === 'video/mp4') {
    return buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp';
  }
  if (contentType === 'video/webm') {
    return buffer.length >= 4 &&
      buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  }
  if (contentType === 'text/plain' || contentType === 'text/csv') {
    if (buffer.includes(0)) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function validateUpload({ buffer, contentType, fileName }) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1 || buffer.length > MAX_UPLOAD_BYTES) {
    throw new InvalidFileUploadError(
      `Each file must be between 1 byte and ${MAX_UPLOAD_BYTES} bytes.`
    );
  }
  if (!Object.hasOwn(MIME_TYPES, contentType)) {
    throw new InvalidFileUploadError('This file type is not supported.');
  }

  const safeName = path.posix.basename(String(fileName || '').replace(/\\/g, '/')).trim();
  const extension = path.extname(safeName).slice(1).toLowerCase();
  if (!safeName || safeName.length > 255 || !MIME_TYPES[contentType].includes(extension)) {
    throw new InvalidFileUploadError('The filename extension does not match the selected file type.');
  }
  if (!isValidContent(buffer, contentType)) {
    throw new InvalidFileUploadError('The file contents do not match the selected file type.');
  }

  let dimensions = { width: null, height: null };
  let variants = [];
  if (contentType.startsWith('image/')) {
    try {
      const image = sharp(buffer, { limitInputPixels: 100_000_000 });
      const metadata = await image.metadata();
      if (!metadata.width || !metadata.height || !metadata.format) {
        throw new InvalidFileUploadError('The image could not be decoded.');
      }
      dimensions = { width: metadata.width, height: metadata.height };
      const optimized = await sharp(buffer, { limitInputPixels: 100_000_000 })
        .rotate()
        .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
      const thumbnail = await sharp(buffer, { limitInputPixels: 100_000_000 })
        .rotate()
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 72 })
        .toBuffer();
      variants = [
        { variant: 'optimized', buffer: optimized, contentType: 'image/webp' },
        { variant: 'thumbnail', buffer: thumbnail, contentType: 'image/webp' }
      ];
    } catch (error) {
      if (error instanceof InvalidFileUploadError) throw error;
      throw new InvalidFileUploadError('The image could not be decoded or optimized.');
    }
  }

  return {
    buffer,
    contentType,
    originalName: safeName,
    extension,
    dimensions,
    variants
  };
}

class InvalidFileUploadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidFileUploadError';
  }
}

module.exports = {
  InvalidFileUploadError,
  MAX_UPLOAD_COUNT,
  MAX_UPLOAD_BYTES,
  validateUpload
};
