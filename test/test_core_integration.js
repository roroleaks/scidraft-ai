/**
 * test_core_integration.js
 * 
 * Target T-00 verification: Directly imports and tests production modules:
 * - lib/core.js (pure application logic)
 * - api/s2.js (Semantic Scholar proxy with rate limiting, origin allowlist, secret check)
 * - server.js (local server handler, SPA routing, 404 differentiation, Cache-Control)
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Core = require('../lib/core.js');
const s2Handler = require('../api/s2.js');
const serverHandler = require('../server.js');

console.log('===============================================================');
console.log(' STARTING PRODUCTION CORE & SERVER INTEGRATION TESTS');
console.log('===============================================================');

function mockResponse() {
  let resolvePromise;
  const promise = new Promise(resolve => { resolvePromise = resolve; });
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, val) { this.headers[name.toLowerCase()] = val; },
    writeHead(code, headers = {}) {
      this.statusCode = code;
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v;
    },
    end(content = '') {
      this.body = content;
      resolvePromise(this);
    },
    promise
  };
  return res;
}

async function runTests() {
  // ─────────────────────────────────────────────────────────────
  // 1. Verify No Leaked Secrets in Source (T-01)
  // ─────────────────────────────────────────────────────────────
  console.log('\n[Phase 1] Security: Verify Secret Material Absence (T-01)');
  const s2Source = fs.readFileSync(path.join(__dirname, '../api/s2.js'), 'utf8');
  assert.strictEqual(/s2k-[A-Za-z0-9]+/.test(s2Source), false, 'api/s2.js must not contain hardcoded S2 key');
  assert.ok(s2Source.includes('process.env.S2_API_KEY'), 'api/s2.js must resolve key from process.env');
  console.log('  ✔ api/s2.js contains zero hardcoded API keys; strictly env-backed');

  // ─────────────────────────────────────────────────────────────
  // 2. Verify Proxy CORS Allowlist and Rate Limiting (T-02)
  // ─────────────────────────────────────────────────────────────
  console.log('\n[Phase 2] Security: S2 Proxy Origin Allowlist & Rate Limiter (T-02)');

  // Unauthorized Origin test
  const reqBlocked = {
    method: 'GET',
    url: '/api/s2?query=cancer',
    headers: { origin: 'https://malicious-attacker.com', host: 'localhost:3000' }
  };
  const resBlocked = mockResponse();
  await s2Handler(reqBlocked, resBlocked);
  assert.strictEqual(resBlocked.statusCode, 403, 'Disallowed origin must be rejected with 403');
  console.log('  ✔ Malicious origin rejected with HTTP 403');

  // Allowed Origin test
  const reqAllowed = {
    method: 'OPTIONS',
    url: '/api/s2?query=cancer',
    headers: { origin: 'https://scidraftai.vercel.app', host: 'scidraftai.vercel.app' }
  };
  const resAllowed = mockResponse();
  await s2Handler(reqAllowed, resAllowed);
  assert.strictEqual(resAllowed.statusCode, 204, 'OPTIONS on allowed origin returns 204');
  assert.strictEqual(resAllowed.headers['access-control-allow-origin'], 'https://scidraftai.vercel.app');
  console.log('  ✔ Allowed origin passes CORS preflight with matching origin header');

  // Direct isAllowedOrigin verification
  assert.strictEqual(s2Handler.isAllowedOrigin('https://scidraftai.vercel.app'), true);
  assert.strictEqual(s2Handler.isAllowedOrigin('http://localhost:3000'), true);
  assert.strictEqual(s2Handler.isAllowedOrigin('https://scidraft-ai-preview-123.vercel.app'), true);
  assert.strictEqual(s2Handler.isAllowedOrigin('https://preview-123.vercel.app'), false);
  assert.strictEqual(s2Handler.isAllowedOrigin('https://unauthorized-site.com'), false);
  console.log('  ✔ Origin allowlist matches legitimate domains and rejects unauthorized domains');

  // Rate Limiting test: mock IP hitting rate limit
  const securityMod = require('../api/_security.js');
  const clientIp = '198.51.100.42';
  securityMod.memoryBuckets.set(`s2:${clientIp}`, { count: 100, resetAt: Date.now() + 60000 });
  const reqThrottled = {
    method: 'GET',
    url: '/api/s2?query=test',
    headers: { origin: 'http://localhost:3000', host: 'localhost:3000', 'x-forwarded-for': clientIp },
    socket: { remoteAddress: clientIp }
  };
  const resThrottled = mockResponse();
  await s2Handler(reqThrottled, resThrottled);
  assert.strictEqual(resThrottled.statusCode, 429, 'Rate limit exceeded must return 429');
  assert.strictEqual(resThrottled.headers['retry-after'], '60', 'Rate limit response must set Retry-After: 60');
  console.log('  ✔ IP token bucket enforces rate limit and sets Retry-After: 60');

  // ─────────────────────────────────────────────────────────────
  // 3. Server SPA Fallback & 404 Differentiation (T-06, T-07)
  // ─────────────────────────────────────────────────────────────
  console.log('\n[Phase 3] Server Routing: SPA Fallback & 404 Asset Differentiation (T-06, T-07)');

  // Missing static asset with extension must return real 404, not index.html
  const reqMissingAsset = { url: '/non-existent-script.js', headers: { host: 'localhost:3000' } };
  const resMissingAsset = mockResponse();
  serverHandler(reqMissingAsset, resMissingAsset);
  await resMissingAsset.promise;
  assert.strictEqual(resMissingAsset.statusCode, 404, 'Missing file with extension must return 404');
  assert.strictEqual(resMissingAsset.body, '404 Not Found');
  console.log('  ✔ Missing static asset (.js) returns true 404 status (no mask)');

  // SPA navigation route without extension must return index.html with no-cache
  const reqSpa = { url: '/step-3', headers: { host: 'localhost:3000' } };
  const resSpa = mockResponse();
  serverHandler(reqSpa, resSpa);
  await resSpa.promise;
  assert.strictEqual(resSpa.statusCode, 200, 'SPA route must return 200');
  assert.ok(resSpa.body.includes('<!DOCTYPE html>'), 'SPA route must serve index.html');
  assert.ok(resSpa.headers['cache-control'].includes('no-cache'), 'SPA fallback must use no-cache');
  console.log('  ✔ SPA navigation route (/step-3) falls back to index.html with no-cache');

  // ─────────────────────────────────────────────────────────────
  // 4. Core Pure Logic Verification (T-00, T-05, T-10)
  // ─────────────────────────────────────────────────────────────
  console.log('\n[Phase 4] Pure Logic Verification via lib/core.js');

  // T-10: Entity decoding vs Fingerprint normalization
  assert.strictEqual(Core.decodeHtmlEntities('R&amp;D Investment &amp; Growth'), 'R&D Investment & Growth');
  assert.strictEqual(Core.fingerprintNormalize('R&amp;D Investment &amp; Growth'), 'R and D Investment and Growth');
  assert.strictEqual(Core.canonicalTitleFingerprint('R&D Investment: Clinical Outcomes'), 'r and d investment clinical outcomes');
  console.log('  ✔ T-10: decodeHtmlEntities preserves literal ampersands; fingerprintNormalize handles deduplication');

  // T-05: CEBM Numeric Levels
  const cebm1 = Core.getCEBMTier('Systematic Review and Meta-Analysis');
  assert.strictEqual(cebm1.level, 1);
  assert.strictEqual(cebm1.tier, 'Level 1');

  const cebm2 = Core.getCEBMTier('Randomized Controlled Trial');
  assert.strictEqual(cebm2.level, 2);
  assert.strictEqual(cebm2.tier, 'Level 2');

  const cebm3 = Core.getCEBMTier('Cohort Study');
  assert.strictEqual(cebm3.level, 3);

  const cebm4 = Core.getCEBMTier('Descriptive Case Series');
  assert.strictEqual(cebm4.level, 4);

  const cebm5 = Core.getCEBMTier('Narrative Review');
  assert.strictEqual(cebm5.level, 5);

  const studyClassified = Core.classifyStudyDesign({ title: 'Randomized clinical trial of progesterone', abstract: '' });
  assert.strictEqual(studyClassified.name, 'Randomized Controlled Trial');
  assert.strictEqual(studyClassified.level, 2);
  console.log('  ✔ T-05: CEBM numeric levels (1-5) and design classification verified');

  // Typographical repositioning
  const proseSample = 'Patients in group 2, phase 3. [1,2] Next sentence.';
  const repositioned = Core.repositionVancouverCitations(proseSample);
  assert.strictEqual(repositioned, 'Patients in group 2, phase 3.[1,2] Next sentence.');
  console.log('  ✔ Vancouver typographical punctuation placement verified');

  console.log('\n===============================================================');
  console.log(' ALL PRODUCTION CORE & SERVER INTEGRATION TESTS PASSED ✔');
  console.log('===============================================================\n');
}

runTests().catch(err => {
  console.error('Integration Test Failure:', err);
  process.exit(1);
});
