const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json'
};

function getCacheControl(ext, filePath) {
  const baseName = path.basename(filePath).toLowerCase();
  // T-07: Do not cache HTML, manifests, or SPA entries
  if (ext === '.html' || baseName === 'manifest.json' || baseName === 'index.html') {
    return 'no-cache, no-store, must-revalidate';
  }
  // Cache images and static media longer
  if (['.jpg', '.jpeg', '.png', '.ico', '.svg', '.gif'].includes(ext)) {
    return 'public, max-age=86400';
  }
  return 'public, max-age=3600';
}

function handler(req, res) {
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/api/s2') {
    const s2Handler = require('./api/s2.js');
    return s2Handler(req, res);
  }
  if (reqPath === '/api/ncbi') {
    const ncbiHandler = require('./api/ncbi.js');
    return ncbiHandler(req, res);
  }
  if (reqPath === '/api/pubmed') {
    const pubmedHandler = require('./api/pubmed.js');
    return pubmedHandler(req, res);
  }
  if (reqPath === '/api/config') {
    const configHandler = require('./api/config.js');
    return configHandler(req, res);
  }
  if (reqPath === '/api/scholar') {
    const scholarHandler = require('./api/scholar.js');
    return scholarHandler(req, res);
  }
  if (reqPath === '/api/generate') {
    const generateHandler = require('./api/generate.js');
    return generateHandler(req, res);
  }
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }

  const rootDir = path.resolve(__dirname);
  const relPath = decodedPath.replace(/^\/+/, '');
  const filePath = path.resolve(rootDir, relPath);
  if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
    res.writeHead(403, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache, no-store'
    });
    res.end('403 Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        // T-06: For paths with file extensions, return true 404; only fall back to index.html for SPA route navigation
        if (ext) {
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache, no-store'
          });
          res.end('404 Not Found');
          return;
        }

        // SPA route fallback (no file extension)
        fs.readFile(path.join(__dirname, 'index.html'), (err2, indexContent) => {
          if (err2) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
            res.end('404 Not Found');
          } else {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-cache, no-store, must-revalidate'
            });
            res.end(indexContent);
          }
        });
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 Server Error: ' + err.code);
      }
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': getCacheControl(ext, filePath)
      });
      res.end(content);
    }
  });
}

const server = http.createServer(handler);

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`SciDraft AI running at http://localhost:${PORT}`);
  });
}

module.exports = handler;
