const https = require('https');

// T-01: Key resolved strictly from environment variable; no hardcoded secrets in source
const S2_DEFAULT_KEY = process.env.S2_API_KEY || '';

// T-02: In-memory IP rate limiter (e.g. max 45 requests per minute per IP)
const ipRateLimits = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 45;

function isRateLimited(clientIp) {
  const now = Date.now();
  let record = ipRateLimits.get(clientIp);
  if (!record || now > record.resetTime) {
    record = { count: 1, resetTime: now + RATE_LIMIT_WINDOW_MS };
    ipRateLimits.set(clientIp, record);
    return false;
  }
  record.count++;
  if (record.count > RATE_LIMIT_MAX_REQUESTS) {
    return true;
  }
  return false;
}

// Cleanup stale rate limit entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of ipRateLimits.entries()) {
    if (now > record.resetTime) {
      ipRateLimits.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function isAllowedOrigin(origin) {
  if (!origin) return true; // Direct server calls or same-origin without Origin header
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return true;
    if (host === 'scidraftai.vercel.app' || host === 'scidraft-ai.vercel.app') return true;
    if (host.endsWith('.vercel.app')) return true;
  } catch (e) {
    return false;
  }
  return false;
}

function queryS2(targetPath, apiKey, attempt = 0) {
  return new Promise((resolve, reject) => {
    const headers = {
      'User-Agent': 'SciDraft-AI/2.0 (Academic Research Assistant)'
    };
    if (apiKey) {
      headers['x-api-key'] = apiKey;
    }

    const s2Req = https.request({
      hostname: 'api.semanticscholar.org',
      path: targetPath,
      method: 'GET',
      headers
    }, (s2Res) => {
      let data = '';
      s2Res.on('data', chunk => data += chunk);
      s2Res.on('end', () => {
        if (s2Res.statusCode === 429 && attempt < 2) {
          // Automatic exponential backoff retry on 429 burst limit
          setTimeout(() => {
            queryS2(targetPath, apiKey, attempt + 1).then(resolve).catch(reject);
          }, 1400 * (attempt + 1));
          return;
        }
        resolve({
          statusCode: s2Res.statusCode,
          headers: s2Res.headers,
          body: data
        });
      });
    });

    s2Req.on('error', (err) => {
      if (attempt < 2) {
        setTimeout(() => {
          queryS2(targetPath, apiKey, attempt + 1).then(resolve).catch(reject);
        }, 1200);
        return;
      }
      reject(err);
    });

    s2Req.end();
  });
}

async function s2Handler(req, res) {
  const origin = req.headers.origin || '';

  // T-02: Check Origin Allowlist
  if (origin && !isAllowedOrigin(origin)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Forbidden: Origin not allowed' }));
    return;
  }

  // Set appropriate CORS header based on origin
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  // T-02: IP Rate Limiting
  const clientIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  if (isRateLimited(clientIp)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Retry-After', '60');
    res.end(JSON.stringify({ error: 'Too Many Requests', message: 'Rate limit exceeded. Please wait 60 seconds.' }));
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const query = urlObj.searchParams.get('query') || '';
    const rawLimit = parseInt(urlObj.searchParams.get('limit') || '30', 10);
    // T-09: Clamp limit safely between 1 and 100
    const limit = Math.min(Math.max(isNaN(rawLimit) ? 30 : rawLimit, 1), 100);
    const fields = urlObj.searchParams.get('fields') || 'paperId,title,authors,year,abstract,venue,publicationVenue,journal,externalIds,openAccessPdf,citationCount,publicationTypes,fieldsOfStudy';
    const year = urlObj.searchParams.get('year') || '';
    const paperId = urlObj.searchParams.get('paperId') || '';
    const userKey = req.headers['x-api-key'] || urlObj.searchParams.get('key') || S2_DEFAULT_KEY;

    let targetPath = '';
    if (paperId) {
      targetPath = `/graph/v1/paper/${encodeURIComponent(paperId)}?fields=${encodeURIComponent(fields)}`;
    } else {
      targetPath = `/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}&fields=${encodeURIComponent(fields)}`;
      if (year) targetPath += `&year=${encodeURIComponent(year)}`;
    }

    const result = await queryS2(targetPath, userKey);
    res.statusCode = result.statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(result.body);
  } catch (err) {
    console.error('S2 Proxy Error:', err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Failed to reach Semantic Scholar upstream', details: err.message }));
  }
}

module.exports = s2Handler;
module.exports.isRateLimited = isRateLimited;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.ipRateLimits = ipRateLimits;
module.exports.queryS2 = queryS2;
