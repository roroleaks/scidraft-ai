// Shared origin allow-list & distributed/in-memory rate limiting for SciDraft API routes (P16)

const EXACT_ALLOWED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'scidraft-ai.vercel.app',
  'scidraftai.vercel.app'
]);

// This project's Vercel preview hostname pattern only (never arbitrary *.vercel.app)
const PROJECT_PREVIEW_RE = /^scidraft(?:-ai)?(?:-[a-z0-9-]+)?\.vercel\.app$/i;

function getAllowedHosts() {
  const hosts = new Set(EXACT_ALLOWED_HOSTS);
  const envList = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  for (const item of envList) {
    try {
      const h = item.includes('://') ? new URL(item).hostname.toLowerCase() : item.split(':')[0];
      if (h) hosts.add(h);
    } catch (_) {}
  }
  for (const vHost of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
    if (vHost) {
      const h = String(vHost).trim().replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase();
      if (h) hosts.add(h);
    }
  }
  return hosts;
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return getAllowedHosts().has(host) || PROJECT_PREVIEW_RE.test(host);
  } catch (_) {
    return false;
  }
}

function getEffectiveOrigin(req) {
  const origin = req.headers?.origin || '';
  if (origin) return origin;
  const referer = req.headers?.referer || '';
  if (!referer || typeof referer !== 'string') return '';
  const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site') {
    return '';
  }
  try {
    return new URL(referer).origin;
  } catch (_) {
    return '';
  }
}

function requireAllowedOrigin(req, res, methods = 'GET, OPTIONS') {
  const rawOrigin = req.headers?.origin || '';
  const effectiveOrigin = getEffectiveOrigin(req);
  if (!effectiveOrigin || !isAllowedOrigin(effectiveOrigin)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      error: rawOrigin ? 'Forbidden: Origin not allowed' : 'Forbidden: Origin header required'
    }));
    return false;
  }
  res.setHeader('Access-Control-Allow-Origin', effectiveOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  return true;
}

const memoryBuckets = new Map();

async function checkRateLimit(clientIp, prefix = 'api', maxRequests = 45, windowSec = 60, env = process.env) {
  const ip = String(clientIp || 'unknown').split(',')[0].trim() || 'unknown';
  const kvUrl = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const kvToken = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '').trim();

  if (kvUrl && kvToken && typeof fetch === 'function') {
    try {
      const key = `ratelimit:${prefix}:${ip}`;
      const res = await fetch(`${kvUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kvToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify([
          ['INCR', key],
          ['EXPIRE', key, String(windowSec), 'NX']
        ]),
        signal: AbortSignal.timeout ? AbortSignal.timeout(2500) : undefined
      });
      if (res.ok) {
        const data = await res.json();
        const count = Number(data?.[0]?.result || 0);
        return { allowed: count <= maxRequests, count, store: 'kv' };
      }
    } catch (_) {
      // Fall through to in-memory bucket if KV/Upstash is unreachable
    }
  }

  const now = Date.now();
  const windowMs = windowSec * 1000;
  const bucketKey = `${prefix}:${ip}`;
  let record = memoryBuckets.get(bucketKey);
  if (!record || now > record.resetAt) {
    record = { count: 1, resetAt: now + windowMs };
    memoryBuckets.set(bucketKey, record);
    return { allowed: true, count: 1, store: 'memory' };
  }
  record.count++;
  return { allowed: record.count <= maxRequests, count: record.count, store: 'memory' };
}

module.exports = {
  EXACT_ALLOWED_HOSTS,
  PROJECT_PREVIEW_RE,
  getAllowedHosts,
  isAllowedOrigin,
  requireAllowedOrigin,
  checkRateLimit,
  memoryBuckets
};
