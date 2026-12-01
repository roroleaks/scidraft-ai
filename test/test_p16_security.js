const assert = require('assert');
const fs = require('fs');
const path = require('path');

const s2Handler = require('../api/s2.js');
const pubmedHandler = require('../api/pubmed.js');
const scholarHandler = require('../api/scholar.js');
const generateHandler = require('../api/generate.js');
const security = require('../api/_security.js');
const serverHandler = require('../server.js');

const ROOT = path.join(__dirname, '..');

function makeRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(code, hdrs = {}) { this.statusCode = code; Object.entries(hdrs).forEach(([k, v]) => this.setHeader(k, v)); },
    end(chunk) { if (chunk) body += chunk; this._body = body; }
  };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P16 SECURITY HARDENING, CSP, SRI & TRAVERSAL TESTS');
  console.log('===============================================================\n');

  // ── Phase 1: Origin Allowlist & Mandatory Origin Header across all 4 API routes ──
  console.log('[Phase 1] Strict Origin Allowlist & Missing-Origin Rejection');
  for (const [name, fn, method] of [
    ['api/s2.js', s2Handler, 'GET'],
    ['api/pubmed.js', pubmedHandler, 'GET'],
    ['api/scholar.js', scholarHandler, 'GET'],
    ['api/generate.js', generateHandler, 'POST']
  ]) {
    // Missing Origin -> 403
    const resNoOrig = makeRes();
    await fn({ method, headers: {}, url: '/api/test', socket: { remoteAddress: '1.1.1.1' } }, resNoOrig);
    assert.strictEqual(resNoOrig.statusCode, 403, `${name}: missing Origin must return 403`);

    // Arbitrary *.vercel.app -> 403
    const resForeignVercel = makeRes();
    await fn({ method, headers: { origin: 'https://attacker-clone.vercel.app' }, url: '/api/test', socket: { remoteAddress: '1.1.1.1' } }, resForeignVercel);
    assert.strictEqual(resForeignVercel.statusCode, 403, `${name}: arbitrary *.vercel.app must return 403`);
  }

  assert.strictEqual(security.isAllowedOrigin('https://scidraftai.vercel.app'), true);
  assert.strictEqual(security.isAllowedOrigin('https://scidraft-ai-git-audit-fixes.vercel.app'), true);
  assert.strictEqual(security.isAllowedOrigin('https://other-project.vercel.app'), false);
  assert.strictEqual(security.isAllowedOrigin(''), false);

  // Same-origin browser GET requests omit Origin and send Referer + Sec-Fetch-Site
  const resSameOrigGet = makeRes();
  const allowedSameOrig = security.requireAllowedOrigin({
    method: 'GET',
    headers: { referer: 'https://scidraftai.vercel.app/', 'sec-fetch-site': 'same-origin' }
  }, resSameOrigGet);
  assert.strictEqual(allowedSameOrig, true, 'Same-origin GET with allowed Referer must be allowed');

  const resCrossSiteRef = makeRes();
  const blockedCrossSite = security.requireAllowedOrigin({
    method: 'GET',
    headers: { referer: 'https://scidraftai.vercel.app/', 'sec-fetch-site': 'cross-site' }
  }, resCrossSiteRef);
  assert.strictEqual(blockedCrossSite, false, 'cross-site Sec-Fetch-Site must be blocked');
  assert.strictEqual(resCrossSiteRef.statusCode, 403);
  console.log('  ✔ All 4 API routes reject missing Origin & arbitrary *.vercel.app with 403, while allowing same-origin Referer GET');

  // ── Phase 2: Remove key query param & client x-api-key passthrough in api/s2.js ──
  console.log('\n[Phase 2] api/s2.js removes ?key= and x-api-key passthrough');
  const s2Src = fs.readFileSync(path.join(ROOT, 'api/s2.js'), 'utf8');
  assert.ok(!s2Src.includes("req.headers['x-api-key']"), 'api/s2.js must not accept client x-api-key header');
  assert.ok(!s2Src.includes("searchParams.get('key')"), 'api/s2.js must not read ?key= query param');
  const resKeyParam = makeRes();
  await s2Handler({
    method: 'GET',
    headers: { origin: 'http://localhost:3000', host: 'localhost:3000' },
    url: '/api/s2?query=test&key=attacker-key',
    socket: { remoteAddress: '2.2.2.2' }
  }, resKeyParam);
  assert.strictEqual(resKeyParam.statusCode, 400, 'api/s2.js must reject ?key= with 400');
  console.log('  ✔ api/s2.js blocks ?key= and client x-api-key passthrough');

  // ── Phase 3: Distributed KV/Upstash rate limiting fallback ──
  console.log('\n[Phase 3] Rate limiter KV/Upstash + memory fallback');
  const origFetch = global.fetch;
  global.fetch = async (u, opts) => {
    assert.ok(String(u).includes('kv.example.com/pipeline'));
    return { ok: true, json: async () => [{ result: 46 }, { result: 1 }] };
  };
  const kvRes = await security.checkRateLimit('9.9.9.9', 's2', 45, 60, {
    KV_REST_API_URL: 'https://kv.example.com',
    KV_REST_API_TOKEN: 'tok'
  });
  global.fetch = origFetch;
  assert.strictEqual(kvRes.store, 'kv');
  assert.strictEqual(kvRes.allowed, false, '46 > 45 must be rate-limited via KV');
  console.log('  ✔ Distributed KV/Upstash rate limiting verified');

  // ── Phase 4: server.js path traversal protection ──
  console.log('\n[Phase 4] server.js path traversal protection');
  for (const badUrl of ['/..%2f..%2fetc/passwd', '/../package.json', '/%2e%2e/%2e%2e/secret.txt']) {
    const travRes = makeRes();
    serverHandler({ url: badUrl, headers: {} }, travRes);
    assert.strictEqual(travRes.statusCode, 403, `Path traversal ${badUrl} must return 403, got ${travRes.statusCode}`);
  }
  console.log('  ✔ server.js rejects ../ and URL-encoded traversal with 403');

  // ── Phase 5: vercel.json CSP & index.html SRI hashes ──
  console.log('\n[Phase 5] vercel.json CSP & index.html CDN SRI hashes');
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const cspHeader = (vercelCfg.headers || []).flatMap(h => h.headers || []).find(x => x.key === 'Content-Security-Policy');
  assert.ok(cspHeader && cspHeader.value.includes("script-src 'self'"), 'vercel.json must define Content-Security-Policy script-src');
  assert.ok(cspHeader.value.includes('https://cdnjs.cloudflare.com') && cspHeader.value.includes('https://cdn.jsdelivr.net'));
  assert.ok(cspHeader.value.includes('connect-src') && cspHeader.value.includes('https://eutils.ncbi.nlm.nih.gov'));

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('jspdf.umd.min.js" integrity="sha384-'), 'jsPDF CDN script must be pinned with sha384 SRI');
  assert.ok(html.includes('docx@8.5.0/build/index.umd.js" integrity="sha384-'), 'docx CDN script must be pinned with sha384 SRI');
  console.log('  ✔ vercel.json CSP and CDN SRI hashes verified\n');

  console.log('===============================================================');
  console.log(' ALL P16 SECURITY HARDENING TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P16 test failed:', err);
  process.exit(1);
});
