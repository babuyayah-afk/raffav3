'use strict';

const path = require('node:path');
const { build } = require('esbuild');

async function main() {
  await build({
    entryPoints: [path.join(__dirname, '..', 'src', 'chat', 'matrixBrowserEntry.js')],
    outfile: path.join(__dirname, '..', '..', 'admin', 'matrix-sdk.bundle.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['es2022'],
    minify: true,
    sourcemap: false,
    legalComments: 'eof',
    loader: { '.wasm': 'file' },
    assetNames: 'matrix-[hash]',
    publicPath: '/admin/',
    define: { 'process.env.NODE_ENV': '"production"' }
  });
}

main().catch((error) => {
  console.error('Unable to build the admin Matrix client bundle.', error);
  process.exitCode = 1;
});
