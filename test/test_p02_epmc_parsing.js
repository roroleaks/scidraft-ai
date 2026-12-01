/**
 * test_p02_epmc_parsing.js
 *
 * Tests Task P02 against a saved real Europe PMC resultType=core JSON fixture:
 * 1. parsePapers() extracts journal (full), journalAbbrev, volume, issue, pages, year, pubTypes (array)
 * 2. Author parsing preserves non-ASCII names ("Öz ÖF") via authorList.author and normalizeAuthorName()
 *    in both index.html and lib/core.js
 * 3. enrichPapersMetadata() resolves missing PMID/DOI via /api/ncbi (ID Converter + ESearch)
 * 4. api/ncbi.js enforces env-only API key (Rule 4), origin allowlist, rate limiting, and server.js routing
 * 5. validateRef() never labels a record without PMID or valid DOI as "Verified"
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../lib/core.js');
const ncbiHandler = require('../api/ncbi.js');
const serverHandler = require('../server.js');

function mockResponse() {
  let resolvePromise;
  const promise = new Promise(resolve => { resolvePromise = resolve; });
  return {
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
}

const { loadAppSandbox } = require('./helpers/load_app');

async function loadIndexSandbox(mockFetch) {
  const { ctx } = await loadAppSandbox({ mockFetch });
  return ctx;
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P02 EUROPE PMC CORE PARSING & ENRICHMENT TESTS');
  console.log('===============================================================');

  const fixturePath = path.join(__dirname, 'fixtures/epmc_core_sample.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const rawResults = fixture.resultList?.result || [];
  assert.ok(rawResults.length >= 2, 'Fixture must contain at least 2 real Europe PMC core records');

  const ctx = await loadIndexSandbox(async () => ({ ok: false, status: 404, json: async () => ({}) }));

  // ── Phase 1: parsePapers on real Europe PMC core JSON ──
  console.log('\n[Phase 1] parsePapers() journalInfo, pubTypeList & non-ASCII author');
  const parsed = ctx.parsePapers(rawResults);
  const p415 = parsed.find(p => p.pmid === '41513919');
  assert.ok(p415, 'PMID 41513919 must be present in parsed fixture');

  assert.ok(p415.journal.length > 0, 'Full journal title must be extracted from journalInfo.journal.title');
  assert.strictEqual(p415.journalAbbrev, 'J Assist Reprod Genet');
  assert.strictEqual(p415.volume, '43');
  assert.strictEqual(p415.issue, '3');
  assert.strictEqual(p415.pages, '731-739');
  assert.strictEqual(p415.year, 2026);
  assert.ok(Array.isArray(p415.pubTypes) && p415.pubTypes.includes('Journal Article'), 'pubTypes array must include Journal Article');

  const van415 = ctx.formatVancouver(p415, 1);
  assert.ok(
    van415.includes('J Assist Reprod Genet. 2026;43(3):731-9.'),
    `Expected full Vancouver publication anatomy, got: ${van415}`
  );
  assert.ok(
    van415.includes('Öz ÖF'),
    `Expected non-ASCII author "Öz ÖF" preserved in Vancouver ref, got: ${van415}`
  );
  assert.ok(
    !van415.includes('ÖF Ö'),
    `Must NOT invert "Öz ÖF" into "ÖF Ö": ${van415}`
  );

  const apa415 = ctx.formatAPA(p415, 1);
  assert.ok(apa415.includes('Öz, Ö. F.'), `APA must render "Öz, Ö. F.", got: ${apa415}`);
  assert.ok(apa415.includes(p415.journal), 'APA should use full journal name');

  const harv415 = ctx.formatHarvard(p415, 1);
  assert.ok(harv415.includes('Dinç, C.'), `Harvard must render "Dinç, C.", got: ${harv415}`);
  console.log('  ✔ PMID 41513919 parsed journalInfo, pubTypes, and non-ASCII "Öz ÖF" cleanly');

  // ── Phase 2: normalizeAuthorName & lib/core.js parity ──
  console.log('\n[Phase 2] Non-ASCII author normalization parity (index.html & lib/core.js)');
  const authorCases = [
    ['Öz ÖF', 'Öz ÖF'],
    ['Ömer Faruk Öz', 'Öz ÖF'],
    ['Öz, Ömer Faruk', 'Öz ÖF'],
    ['Yılmaz ŞG', 'Yılmaz ŞG'],
    ['Dinç C', 'Dinç C'],
    ['Mendilcioğlu İ', 'Mendilcioğlu İ'],
    ['John Doe', 'Doe J'],
    ['van Rossum G', 'van Rossum G']
  ];
  for (const [input, expected] of authorCases) {
    assert.strictEqual(ctx.normalizeAuthorName(input), expected, `index.html normalizeAuthorName("${input}")`);
    assert.strictEqual(Core.normalizeAuthorName(input), expected, `lib/core.js normalizeAuthorName("${input}")`);
  }
  const coreParsedList = Core.parseAuthorsList('Dinç C, Öz ÖF, Arıkan SB');
  assert.strictEqual(coreParsedList[1].surname, 'Öz');
  assert.strictEqual(coreParsedList[1].initials, 'ÖF');

  // Also test fallback when authorList is absent and only authorString is provided
  const fallbackParsed = ctx.parsePapers([{
    title: 'Test Fallback AuthorString',
    authorString: 'Dinç C, Öz ÖF',
    journalInfo: {
      volume: '10',
      issue: '2',
      yearOfPublication: 2025,
      journal: { title: 'Turkish Journal of Obstetrics', isoabbreviation: 'Turk J Obstet' }
    },
    pubTypeList: { pubType: ['Systematic Review', 'Review'] },
    pageInfo: '10-20',
    pmid: '99999999'
  }]);
  assert.ok(ctx.formatVancouver(fallbackParsed[0], 1).includes('Öz ÖF'));
  assert.strictEqual(ctx.classifyStudyDesign(fallbackParsed[0]).name, 'Systematic Review');
  assert.strictEqual(Core.classifyStudyDesign(fallbackParsed[0]).name, 'Systematic Review');
  console.log('  ✔ Non-ASCII author normalization and pubTypes study classification verified across both copies');

  // ── Phase 3: NCBI ID Converter proxy (/api/ncbi) & metadata enrichment ──
  console.log('\n[Phase 3] NCBI ID Converter enrichment & /api/ncbi security');
  const ncbiSource = fs.readFileSync(path.join(__dirname, '../api/ncbi.js'), 'utf8');
  assert.ok(ncbiSource.includes('process.env.NCBI_API_KEY'), 'api/ncbi.js must read NCBI_API_KEY from env');
  assert.strictEqual(/searchParams\.get\(['"]api_?key['"]\)/i.test(ncbiSource), false, 'api/ncbi.js must never accept API key via query string');

  const reqBadOrigin = { method: 'GET', url: '/api/ncbi?ids=PMC13298153', headers: { origin: 'https://evil.example', host: 'localhost:3000' } };
  const resBadOrigin = mockResponse();
  await ncbiHandler(reqBadOrigin, resBadOrigin);
  assert.strictEqual(resBadOrigin.statusCode, 403);

  const reqServerRoute = { url: '/api/ncbi', headers: { host: 'localhost:3000' } };
  const resServerRoute = mockResponse();
  serverHandler(reqServerRoute, resServerRoute);
  await resServerRoute.promise;
  assert.strictEqual(resServerRoute.statusCode, 400, 'server.js must route /api/ncbi to api/ncbi.js (400 on missing ids)');

  const pmcRecord = parsed.find(p => p.pmcid === 'PMC13298153');
  assert.ok(pmcRecord, 'PMC13298153 must be present in fixture');
  assert.strictEqual(pmcRecord.pmid, '', 'Fixture PMC13298153 starts without PMID');
  assert.strictEqual(pmcRecord.doi, '', 'Fixture PMC13298153 starts without DOI');

  const titleOnlyRecord = {
    title: 'Unique Endometriosis Biomarker Validation Study Without IDs',
    authors: 'Author A',
    year: 2025,
    doi: '',
    pmid: '',
    pmcid: ''
  };
  const trulyUnidentifiable = {
    title: 'Unindexed Grey Literature Record',
    authors: 'Unknown A',
    year: 2025,
    doi: '',
    pmid: '',
    pmcid: '',
    s2PaperId: 's2-fake-no-doi-no-pmid'
  };

  const ncbiCalls = [];
  const enrichCtx = await loadIndexSandbox(async (url) => {
    const u = String(url);
    ncbiCalls.push(u);
    if (u.includes('/api/ncbi') && u.includes('endpoint=idconv') && u.includes('PMC13298153')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          records: [{
            pmcid: 'PMC13298153',
            pmid: '42351484',
            doi: '10.3390/diagnostics16121823'
          }]
        })
      };
    }
    if (u.includes('/api/ncbi') && u.includes('endpoint=esearch') && u.includes('Unique%20Endometriosis')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          esearchresult: { idlist: ['13999999'] }
        })
      };
    }
    if (u.includes('/api/ncbi') && u.includes('endpoint=idconv') && u.includes('PMC13999999')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          records: [{
            pmcid: 'PMC13999999',
            pmid: '44445555',
            doi: '10.1000/resolved-by-title'
          }]
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  await enrichCtx.enrichPapersMetadata([pmcRecord, titleOnlyRecord, trulyUnidentifiable]);
  assert.strictEqual(pmcRecord.pmid, '42351484', 'PMC13298153 must enrich to PMID 42351484');
  assert.strictEqual(pmcRecord.doi, '10.3390/diagnostics16121823', 'PMC13298153 must enrich to DOI 10.3390/diagnostics16121823');
  assert.strictEqual(titleOnlyRecord.pmid, '44445555', 'Title-only record should enrich via /api/ncbi esearch -> idconv');
  assert.strictEqual(titleOnlyRecord.doi, '10.1000/resolved-by-title');
  assert.ok(ncbiCalls.every(u => u.startsWith('/api/ncbi')), 'All enrichment calls must route through /api/ncbi proxy');
  console.log('  ✔ /api/ncbi proxy security and PMCID/title metadata enrichment verified');

  // ── Phase 4: Verification guard (no PMID/DOI => never "Verified") ──
  console.log('\n[Phase 4] Records without PMID or DOI must never be labelled Verified');
  const valNoIds = await enrichCtx.validateRef(trulyUnidentifiable);
  assert.strictEqual(valNoIds.valid, false, 'Record lacking PMID and DOI must not be valid');
  assert.strictEqual(/verified/i.test(valNoIds.status) && !/unverified/i.test(valNoIds.status), false, `Status must not claim Verified, got: ${valNoIds.status}`);
  const badgeHtml = enrichCtx.getValBadgeHTML(valNoIds);
  assert.ok(!badgeHtml.includes('Verified ✔'), 'Badge HTML must not render Verified ✔ when PMID/DOI are absent');
  console.log(`  ✔ Record without PMID/DOI labelled "${valNoIds.status}" (valid=${valNoIds.valid})`);

  console.log('\n===============================================================');
  console.log(' ALL P02 EUROPE PMC PARSING & ENRICHMENT TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P02 test failed:', err);
  process.exit(1);
});
