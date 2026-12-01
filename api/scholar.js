const https = require('https');
const { isAllowedOrigin, requireAllowedOrigin, checkRateLimit } = require('./_security.js');

const WHITELISTED_PARAMS = new Set(['q', 'num', 'as_ylo', 'as_yhi', 'start']);

function querySerpApi(targetPath) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'serpapi.com',
      path: targetPath,
      method: 'GET',
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 300,
      headers: {
        'User-Agent': 'SciDraft-AI/2.0 (Academic Research Assistant)'
      }
    }, (upRes) => {
      let data = '';
      upRes.on('data', chunk => { data += chunk; });
      upRes.on('end', () => {
        resolve({
          statusCode: upRes.statusCode,
          headers: upRes.headers,
          body: data
        });
      });
    });

    req.on('error', reject);
    req.end();
  });
}

async function scholarHandler(req, res) {
  if (!requireAllowedOrigin(req, res, 'GET, OPTIONS')) {
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const rl = await checkRateLimit(clientIp, 'scholar', 20, 60);
  if (!rl.allowed) {
    res.statusCode = 429;
    res.setHeader('Retry-After', '60');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
    return;
  }

  const serpKey = (process.env.SERPAPI_KEY || '').trim();
  if (!serpKey) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      error: 'Not configured',
      configured: false,
      message: 'Google Scholar search requires SERPAPI_KEY configured in server environment variables.'
    }));
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers?.host || 'localhost'}`);
    for (const key of urlObj.searchParams.keys()) {
      if (!WHITELISTED_PARAMS.has(key)) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: `Disallowed query parameter: ${key}` }));
        return;
      }
    }

    const q = (urlObj.searchParams.get('q') || '').trim();
    if (!q) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Missing required parameter: q' }));
      return;
    }

    const rawNum = parseInt(urlObj.searchParams.get('num') || '20', 10);
    const num = Math.min(Math.max(isNaN(rawNum) ? 20 : rawNum, 1), 20);
    const rawStart = parseInt(urlObj.searchParams.get('start') || '0', 10);
    const start = Math.min(Math.max(isNaN(rawStart) ? 0 : rawStart, 0), 20);

    const qs = new URLSearchParams({
      engine: 'google_scholar',
      q,
      num: String(num),
      start: String(start),
      hl: 'en',
      api_key: serpKey
    });

    const asYlo = urlObj.searchParams.get('as_ylo');
    const asYhi = urlObj.searchParams.get('as_yhi');
    if (asYlo && /^\d{4}$/.test(asYlo)) qs.set('as_ylo', asYlo);
    if (asYhi && /^\d{4}$/.test(asYhi)) qs.set('as_yhi', asYhi);

    const result = await querySerpApi(`/search.json?${qs.toString()}`);
    res.statusCode = result.statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(result.body);
  } catch (err) {
    console.error('Scholar Proxy Error:', err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Failed to reach SERP provider', details: err.message }));
  }
}

module.exports = scholarHandler;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.WHITELISTED_PARAMS = WHITELISTED_PARAMS;
