const https = require('https');

// Rule 4: Key resolved strictly from Vercel environment variable; never from client or URL query string
const NCBI_API_KEY = process.env.NCBI_API_KEY || '';

// In-memory IP rate limiter (max 45 requests per minute per IP)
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
  return record.count > RATE_LIMIT_MAX_REQUESTS;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of ipRateLimits.entries()) {
    if (now > record.resetTime) {
      ipRateLimits.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function isAllowedOrigin(origin) {
  if (!origin) return true;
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

function queryNcbi(hostname, targetPath, attempt = 0) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname,
      path: targetPath,
      method: 'GET',
      headers: {
        'User-Agent': 'SciDraft-AI/2.0 (Academic Research Assistant)'
      }
    }, (upstreamRes) => {
      let data = '';
      upstreamRes.on('data', chunk => data += chunk);
      upstreamRes.on('end', () => {
        if (upstreamRes.statusCode === 429 && attempt < 2) {
          setTimeout(() => {
            queryNcbi(hostname, targetPath, attempt + 1).then(resolve).catch(reject);
          }, 1000 * (attempt + 1));
          return;
        }
        resolve({
          statusCode: upstreamRes.statusCode,
          headers: upstreamRes.headers,
          body: data
        });
      });
    });

    req.on('error', (err) => {
      if (attempt < 2) {
        setTimeout(() => {
          queryNcbi(hostname, targetPath, attempt + 1).then(resolve).catch(reject);
        }, 800);
        return;
      }
      reject(err);
    });

    req.end();
  });
}

async function ncbiHandler(req, res) {
  const origin = req.headers.origin || '';

  if (origin && !isAllowedOrigin(origin)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Forbidden: Origin not allowed' }));
    return;
  }

  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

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
    const endpoint = (urlObj.searchParams.get('endpoint') || (urlObj.searchParams.has('term') ? 'esearch' : 'idconv')).toLowerCase();
    const keyParam = NCBI_API_KEY ? `&api_key=${encodeURIComponent(NCBI_API_KEY)}` : '';
    const contactEmail = (process.env.CONTACT_EMAIL || process.env.NCBI_EMAIL || '').trim();
    const emailParam = contactEmail ? `&email=${encodeURIComponent(contactEmail)}` : '';

    let hostname = '';
    let targetPath = '';

    if (endpoint === 'idconv') {
      const rawIds = urlObj.searchParams.get('ids') || '';
      const idList = rawIds
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 200);
      if (idList.length === 0) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required query parameter: ids' }));
        return;
      }
      hostname = 'www.ncbi.nlm.nih.gov';
      targetPath = `/pmc/utils/idconv/v1.0/?ids=${encodeURIComponent(idList.join(','))}&format=json&tool=scidraft-ai${emailParam}${keyParam}`;
    } else if (endpoint === 'esearch') {
      const rawDb = (urlObj.searchParams.get('db') || 'pubmed').toLowerCase();
      const db = rawDb === 'pmc' ? 'pmc' : 'pubmed';
      const term = (urlObj.searchParams.get('term') || '').trim();
      if (!term) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required query parameter: term' }));
        return;
      }
      const rawMax = parseInt(urlObj.searchParams.get('retmax') || '5', 10);
      const retmax = Math.min(Math.max(isNaN(rawMax) ? 5 : rawMax, 1), 20);
      hostname = 'eutils.ncbi.nlm.nih.gov';
      targetPath = `/entrez/eutils/esearch.fcgi?db=${db}&term=${encodeURIComponent(term)}&retmode=json&retmax=${retmax}&tool=scidraft-ai${emailParam}${keyParam}`;
    } else if (endpoint === 'esummary' || endpoint === 'efetch') {
      const rawDb = (urlObj.searchParams.get('db') || 'pubmed').toLowerCase();
      const db = rawDb === 'pmc' ? 'pmc' : 'pubmed';
      const rawIds = urlObj.searchParams.get('id') || urlObj.searchParams.get('ids') || '';
      const idList = rawIds
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 200);
      if (idList.length === 0) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required query parameter: id' }));
        return;
      }
      hostname = 'eutils.ncbi.nlm.nih.gov';
      const toolPath = endpoint === 'efetch' ? 'efetch.fcgi' : 'esummary.fcgi';
      const retmode = endpoint === 'efetch' ? 'xml' : 'json';
      targetPath = `/entrez/eutils/${toolPath}?db=${db}&id=${encodeURIComponent(idList.join(','))}&retmode=${retmode}&tool=scidraft-ai${emailParam}${keyParam}`;
    } else {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Unsupported NCBI endpoint. Use idconv, esearch, esummary, or efetch.' }));
      return;
    }

    const result = await queryNcbi(hostname, targetPath);
    res.statusCode = result.statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(result.body);
  } catch (err) {
    console.error('NCBI Proxy Error:', err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Failed to reach NCBI upstream', details: err.message }));
  }
}

module.exports = ncbiHandler;
module.exports.isRateLimited = isRateLimited;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.ipRateLimits = ipRateLimits;
module.exports.queryNcbi = queryNcbi;
