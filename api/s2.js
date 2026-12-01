const https = require('https');
const { isAllowedOrigin, requireAllowedOrigin, checkRateLimit } = require('./_security.js');

// T-01: Key resolved strictly from environment variable; no hardcoded secrets, no query/header passthrough
const S2_DEFAULT_KEY = process.env.S2_API_KEY || '';

function queryS2(targetPath, apiKey, attempt = 0) {
  return new Promise((resolve, reject) => {
    const headers = {
      'User-Agent': 'SciDraft/3.0 (Academic Research Assistant)'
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
      s2Res.on('data', chunk => { data += chunk; });
      s2Res.on('end', () => {
        if (s2Res.statusCode === 429 && attempt < 2) {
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
  if (!requireAllowedOrigin(req, res, 'GET, OPTIONS')) {
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const rl = await checkRateLimit(clientIp, 's2', 45, 60);
  if (!rl.allowed) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Retry-After', '60');
    res.end(JSON.stringify({ error: 'Too Many Requests', message: 'Rate limit exceeded. Please wait 60 seconds.' }));
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.searchParams.has('key')) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Bad Request: key query parameter is not accepted' }));
      return;
    }

    const query = urlObj.searchParams.get('query') || '';
    const rawLimit = parseInt(urlObj.searchParams.get('limit') || '30', 10);
    const limit = Math.min(Math.max(isNaN(rawLimit) ? 30 : rawLimit, 1), 100);
    const fields = urlObj.searchParams.get('fields') || 'paperId,title,authors,year,abstract,venue,publicationVenue,journal,externalIds,openAccessPdf,citationCount,publicationTypes,fieldsOfStudy';
    const year = urlObj.searchParams.get('year') || '';
    const paperId = urlObj.searchParams.get('paperId') || '';

    let targetPath = '';
    if (paperId) {
      targetPath = `/graph/v1/paper/${encodeURIComponent(paperId)}?fields=${encodeURIComponent(fields)}`;
    } else {
      targetPath = `/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}&fields=${encodeURIComponent(fields)}`;
      if (year) targetPath += `&year=${encodeURIComponent(year)}`;
    }

    const result = await queryS2(targetPath, S2_DEFAULT_KEY);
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
module.exports.isAllowedOrigin = isAllowedOrigin;
