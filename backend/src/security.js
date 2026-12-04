'use strict';

const cors = require('cors');
const helmet = require('helmet');

function configureSecurity(
  app,
  allowedOrigins,
  supabaseUrl = '',
  matrixHomeserverUrl = ''
) {
  const originSet = new Set(allowedOrigins);
  let storageOrigin = null;
  try {
    const url = new URL(supabaseUrl);
    const localHost = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if ((!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) &&
        ((url.protocol === 'https:' && /^[a-z0-9-]+\.supabase\.co$/i.test(url.hostname)) ||
         (url.protocol === 'http:' && localHost))) {
      storageOrigin = url.origin;
    }
  } catch {
    storageOrigin = null;
  }
  const storageSources = storageOrigin ? [storageOrigin] : [];
  let matrixOrigin = null;
  try {
    const url = new URL(matrixHomeserverUrl);
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) &&
        ((url.protocol === 'https:') || (url.protocol === 'http:' && localHost))) {
      matrixOrigin = url.origin;
    }
  } catch {
    matrixOrigin = null;
  }
  const adminImgSources = ["'self'", 'data:', ...storageSources, ...(matrixOrigin ? [matrixOrigin] : [])];
  const adminMediaSources = ["'self'", ...storageSources, ...(matrixOrigin ? [matrixOrigin] : [])];
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: false
  }));
  const publicContentSecurityPolicy = helmet.contentSecurityPolicy({
    directives: {
      imgSrc: ["'self'", 'data:', ...storageSources],
      mediaSrc: ["'self'", ...storageSources],
      frameSrc: ["'self'", ...storageSources]
    }
  });
  const adminContentSecurityPolicy = helmet.contentSecurityPolicy({
    directives: {
      imgSrc: adminImgSources,
      mediaSrc: adminMediaSources,
      frameSrc: ["'self'", ...storageSources],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      connectSrc: ["'self'", ...(matrixOrigin ? [matrixOrigin] : [])]
    }
  });
  app.use((req, res, next) => {
    const isAdminPath = req.path === '/admin' || req.path.startsWith('/admin/');
    const applyPolicy = isAdminPath
      ? adminContentSecurityPolicy
      : publicContentSecurityPolicy;
    return applyPolicy(req, res, next);
  });
  app.use(cors({
    origin(origin, callback) {
      callback(null, !origin || originSet.has(origin));
    },
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Requested-With'],
    credentials: true,
    maxAge: 600
  }));
}

module.exports = { configureSecurity };
