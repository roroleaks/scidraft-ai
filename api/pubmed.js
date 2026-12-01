const https = require('https');
const { isAllowedOrigin, requireAllowedOrigin, checkRateLimit } = require('./_security.js');

// Server-side token bucket matching NCBI limits: 10 req/s with key, 3 req/s without
const tokenBucket = {
  tokens: null,
  lastRefill: Date.now()
};

function getRateLimitPerSec(apiKey = process.env.NCBI_API_KEY || '') {
  return (apiKey && String(apiKey).trim()) ? 10 : 3;
}

function consumeUpstreamToken(now = Date.now(), apiKey = process.env.NCBI_API_KEY || '') {
  const capacity = getRateLimitPerSec(apiKey);
  if (tokenBucket.tokens === null) {
    tokenBucket.tokens = capacity;
    tokenBucket.lastRefill = now;
  }
  const elapsedSec = Math.max(0, (now - tokenBucket.lastRefill) / 1000);
  if (elapsedSec > 0) {
    tokenBucket.tokens = Math.min(capacity, tokenBucket.tokens + elapsedSec * capacity);
    tokenBucket.lastRefill = now;
  }
  if (tokenBucket.tokens >= 1) {
    tokenBucket.tokens -= 1;
    return true;
  }
  return false;
}

function resetTokenBucket() {
  tokenBucket.tokens = null;
  tokenBucket.lastRefill = Date.now();
}

const WHITELISTED_PARAMS = {
  esearch: new Set(['endpoint', 'db', 'term', 'retmax', 'usehistory', 'sort', 'datetype', 'mindate', 'maxdate', 'retmode', 'webenv', 'WebEnv', 'query_key']),
  esummary: new Set(['endpoint', 'db', 'id', 'retmode', 'retmax', 'webenv', 'WebEnv', 'query_key']),
  efetch: new Set(['endpoint', 'db', 'id', 'retmode', 'rettype', 'retmax', 'webenv', 'WebEnv', 'query_key']),
  idconv: new Set(['endpoint', 'ids', 'format'])
};

function queryUpstream(hostname, targetPath, attempt = 0) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname,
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
        if (upRes.statusCode === 429 && attempt < 2) {
          setTimeout(() => {
            queryUpstream(hostname, targetPath, attempt + 1).then(resolve).catch(reject);
          }, 800 * (attempt + 1));
          return;
        }
        resolve({
          statusCode: upRes.statusCode,
          headers: upRes.headers,
          body: data
        });
      });
    });

    req.on('error', (err) => {
      if (attempt < 2) {
        setTimeout(() => {
          queryUpstream(hostname, targetPath, attempt + 1).then(resolve).catch(reject);
        }, 600);
        return;
      }
      reject(err);
    });

    req.end();
  });
}

async function pubmedHandler(req, res) {
  if (!requireAllowedOrigin(req, res, 'GET, OPTIONS')) {
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const rl = await checkRateLimit(clientIp, 'pubmed', 60, 60);
  if (!rl.allowed) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Retry-After', '60');
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
    return;
  }

  const ncbiKey = (process.env.NCBI_API_KEY || '').trim();
  const ncbiEmail = (process.env.CONTACT_EMAIL || process.env.NCBI_EMAIL || '').trim();

  if (!consumeUpstreamToken(Date.now(), ncbiKey)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Retry-After', '1');
    res.end(JSON.stringify({ error: 'Too Many Requests', message: 'NCBI rate limit exceeded. Please retry shortly.' }));
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const endpoint = (urlObj.searchParams.get('endpoint') || '').toLowerCase();

    if (!WHITELISTED_PARAMS[endpoint]) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Invalid or missing endpoint. Allowed: esearch, esummary, efetch, idconv.' }));
      return;
    }

    const allowed = WHITELISTED_PARAMS[endpoint];
    for (const paramKey of urlObj.searchParams.keys()) {
      if (!allowed.has(paramKey)) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: `Disallowed query parameter: ${paramKey}` }));
        return;
      }
    }

    const commonParams = new URLSearchParams();
    commonParams.set('tool', 'scidraft');
    if (ncbiEmail) commonParams.set('email', ncbiEmail);
    if (ncbiKey) commonParams.set('api_key', ncbiKey);

    let hostname = 'eutils.ncbi.nlm.nih.gov';
    let targetPath = '';
    let expectedContentType = 'application/json; charset=utf-8';

    if (endpoint === 'idconv') {
      const rawIds = urlObj.searchParams.get('ids') || '';
      const idList = rawIds.split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
      if (!idList.length) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required parameter: ids' }));
        return;
      }
      hostname = 'www.ncbi.nlm.nih.gov';
      const qs = new URLSearchParams({
        ids: idList.join(','),
        format: 'json',
        tool: 'scidraft'
      });
      if (ncbiEmail) qs.set('email', ncbiEmail);
      if (ncbiKey) qs.set('api_key', ncbiKey);
      targetPath = `/pmc/utils/idconv/v1.0/?${qs.toString()}`;
    } else if (endpoint === 'esearch') {
      const db = (urlObj.searchParams.get('db') || 'pubmed').toLowerCase() === 'pmc' ? 'pmc' : 'pubmed';
      const term = (urlObj.searchParams.get('term') || '').trim();
      if (!term) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required parameter: term' }));
        return;
      }
      const rawMax = parseInt(urlObj.searchParams.get('retmax') || '30', 10);
      const retmax = Math.min(Math.max(isNaN(rawMax) ? 30 : rawMax, 1), 100);
      const qs = new URLSearchParams({
        db,
        term,
        retmax: String(retmax),
        retmode: 'json',
        tool: 'scidraft'
      });
      if (ncbiEmail) qs.set('email', ncbiEmail);
      if (urlObj.searchParams.get('usehistory') === 'y') qs.set('usehistory', 'y');
      const sort = urlObj.searchParams.get('sort');
      if (sort === 'relevance' || sort === 'pub_date') qs.set('sort', sort);
      const datetype = urlObj.searchParams.get('datetype');
      if (datetype === 'pdat' || datetype === 'edat') qs.set('datetype', datetype);
      const mindate = urlObj.searchParams.get('mindate');
      const maxdate = urlObj.searchParams.get('maxdate');
      if (mindate && /^\d{4}(?:\/\d{2}\/\d{2})?$/.test(mindate)) qs.set('mindate', mindate);
      if (maxdate && /^\d{4}(?:\/\d{2}\/\d{2})?$/.test(maxdate)) qs.set('maxdate', maxdate);
      if (ncbiKey) qs.set('api_key', ncbiKey);
      targetPath = `/entrez/eutils/esearch.fcgi?${qs.toString()}`;
    } else {
      // esummary or efetch
      const db = (urlObj.searchParams.get('db') || 'pubmed').toLowerCase() === 'pmc' ? 'pmc' : 'pubmed';
      const webEnv = urlObj.searchParams.get('WebEnv') || urlObj.searchParams.get('webenv') || '';
      const queryKey = urlObj.searchParams.get('query_key') || '';
      const rawIds = urlObj.searchParams.get('id') || '';
      const idList = rawIds.split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);

      if (!idList.length && !(webEnv && queryKey)) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Missing required parameter: id or WebEnv+query_key' }));
        return;
      }

      const retmode = endpoint === 'efetch'
        ? (urlObj.searchParams.get('retmode') === 'json' ? 'json' : 'xml')
        : 'json';
      expectedContentType = retmode === 'xml' ? 'application/xml; charset=utf-8' : 'application/json; charset=utf-8';

      const qs = new URLSearchParams({
        db,
        retmode,
        tool: 'scidraft'
      });
      if (ncbiEmail) qs.set('email', ncbiEmail);
      if (idList.length) {
        qs.set('id', idList.join(','));
      } else {
        qs.set('WebEnv', webEnv);
        qs.set('query_key', queryKey);
        const rawMax = parseInt(urlObj.searchParams.get('retmax') || '45', 10);
        qs.set('retmax', String(Math.min(Math.max(isNaN(rawMax) ? 45 : rawMax, 1), 200)));
      }
      if (ncbiKey) qs.set('api_key', ncbiKey);
      const file = endpoint === 'efetch' ? 'efetch.fcgi' : 'esummary.fcgi';
      targetPath = `/entrez/eutils/${file}?${qs.toString()}`;
    }

    const result = await queryUpstream(hostname, targetPath);
    res.statusCode = result.statusCode;
    res.setHeader('Content-Type', expectedContentType);
    res.end(result.body);
  } catch (err) {
    console.error('PubMed Proxy Error:', err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Failed to reach NCBI upstream', details: err.message }));
  }
}

module.exports = pubmedHandler;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.getRateLimitPerSec = getRateLimitPerSec;
module.exports.consumeUpstreamToken = consumeUpstreamToken;
module.exports.resetTokenBucket = resetTokenBucket;
module.exports.WHITELISTED_PARAMS = WHITELISTED_PARAMS;
module.exports.tokenBucket = tokenBucket;
