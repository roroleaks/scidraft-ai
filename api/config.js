// Exact production and preview hostnames only (no wildcard *.vercel.app)
const EXACT_ALLOWED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'scidraft-ai.vercel.app',
  'scidraftai.vercel.app'
]);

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
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return getAllowedHosts().has(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function getContactEmail() {
  return (process.env.CONTACT_EMAIL || process.env.CROSSREF_MAILTO || process.env.NCBI_EMAIL || '').trim();
}

function isScholarConfigured() {
  return Boolean((process.env.SERPAPI_KEY || '').trim());
}

function isS2Configured() {
  return Boolean((process.env.S2_API_KEY || '').trim());
}

function isLLMConfigured() {
  return Boolean((process.env.LLM_API_KEY || '').trim());
}

function getLLMProvider() {
  return (process.env.LLM_PROVIDER || 'openai').trim().toLowerCase() || 'openai';
}

async function configHandler(req, res) {
  const origin = req.headers?.origin || '';
  if (origin && !isAllowedOrigin(origin)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Forbidden: Origin not allowed' }));
    return;
  }

  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const contactEmail = getContactEmail();
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.end(JSON.stringify({
    contactEmail,
    politePoolConfigured: Boolean(contactEmail),
    scholarConfigured: isScholarConfigured(),
    s2Configured: isS2Configured(),
    llmConfigured: isLLMConfigured(),
    llmProvider: isLLMConfigured() ? getLLMProvider() : ''
  }));
}

module.exports = configHandler;
module.exports.getContactEmail = getContactEmail;
module.exports.isScholarConfigured = isScholarConfigured;
module.exports.isS2Configured = isS2Configured;
module.exports.isLLMConfigured = isLLMConfigured;
module.exports.isAllowedOrigin = isAllowedOrigin;
