/**
 * test_p05_pubmed.js
 *
 * Tests Task P05:
 * 1. api/pubmed.js proxy security (exact origin allowlist without *.vercel.app wildcard,
 *    parameter whitelist rejecting client keys / invalid params with 400, token bucket
 *    10 req/s with NCBI_API_KEY vs 3 req/s without, env-only key/email & tool=scidraft).
 * 2. server.js routes /api/pubmed.
 * 3. parsePubMedXml() in both lib/core.js and index.html against recorded real NCBI EFetch XML
 *    fixture (test/fixtures/pubmed_efetch_sample.xml):
 *    - PMID 41513919 (Dinç C, Öz ÖF; J Assist Reprod Genet. 2026;43(3):731-739., MEDLINE Status, structured abstract)
 *    - PMID 43100738
 *    - PMID 43057256 (Retracted Publication + CommentsCorrections RetractionIn -> isRetracted === true)
 * 4. deduplicatePapers() order (PMID -> DOI -> title), multi-source attribution ('PubMed', 'Europe PMC'),
 *    and retraction exclusion + honest audit reporting in PaperReviewEngine.audit().
 * 5. Real index.html runPipeline() defaults to PubMed + Europe PMC, calls ESearch (usehistory=y,
 *    sort=relevance, datetype=pdat, mindate/maxdate, retmax = pageSize * 1.5) -> ONE EFetch XML,
 *    supports medlineOnly (AND medline[sb]), and renders MEDLINE-indexed badge + Vancouver metadata.
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../lib/core.js');
const QueryMod = require('../lib/query.js');
const pubmedHandler = require('../api/pubmed.js');

const FIXTURE_XML = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'pubmed_efetch_sample.xml'),
  'utf8'
);

function mockResponse() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) { if (chunk) this.body += chunk; }
  };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function createSandbox(mockFetch) {
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({
    mockFetch,
    querySelectorAll: sel => {
      if (sel === 'input[name="searchengine"]') {
        return ['pubmed', 'epmc', 's2', 'crossref', 'openalex'].map(v => ({
          value: v,
          checked: v === 'pubmed' || v === 'epmc'
        }));
      }
      return [];
    }
  });
  getEl('topic-input').value = 'artificial intelligence in IVF';
  getEl('year-range').value = '5';
  getEl('page-size').value = '30';
  getEl('filter-medline-only');
  getEl('filter-human-only');
  setState({ topic: 'artificial intelligence in IVF' });
  return { context: ctx, elements, getState };
}

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P05 PUBMED (NCBI E-UTILITIES) & MEDLINE TESTS');
  console.log('===============================================================');

  // ── Phase 1: api/pubmed.js Security, Rate Limit & Server Routing ──
  console.log('\n[Phase 1] api/pubmed.js allowlist, whitelist, token bucket & server routing');
  {
    const proxySrc = fs.readFileSync(path.join(__dirname, '..', 'api', 'pubmed.js'), 'utf8');
    assert.ok(!/['"`]\*\.vercel\.app['"`]|endsWith\(['"]\.vercel\.app['"]\)/.test(proxySrc), 'Must NOT contain wildcard *.vercel.app origin check');
    assert.ok(proxySrc.includes('process.env.NCBI_API_KEY'), 'Must read NCBI_API_KEY from process.env');
    assert.ok(proxySrc.includes('process.env.NCBI_EMAIL'), 'Must read NCBI_EMAIL from process.env');
    assert.ok(proxySrc.includes("'scidraft'") || proxySrc.includes('"scidraft"'), 'Must set tool=scidraft');

    assert.strictEqual(pubmedHandler.isAllowedOrigin('https://scidraft-ai.vercel.app'), true);
    assert.strictEqual(pubmedHandler.isAllowedOrigin('http://localhost:3000'), true);
    assert.strictEqual(pubmedHandler.isAllowedOrigin('https://evil.vercel.app'), false, 'Wildcard preview domain must be rejected');

    assert.strictEqual(pubmedHandler.getRateLimitPerSec(''), 3, 'Without API key rate limit must be 3 req/s');
    assert.strictEqual(pubmedHandler.getRateLimitPerSec('test_ncbi_key'), 10, 'With API key rate limit must be 10 req/s');

    // Token bucket without key: allows 3, rejects 4th at same ms
    pubmedHandler.resetTokenBucket();
    const t0 = 1000000;
    assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, ''), true);
    assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, ''), true);
    assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, ''), true);
    assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, ''), false, '4th request within window without key must be throttled');

    // Token bucket with key: allows 10
    pubmedHandler.resetTokenBucket();
    for (let i = 0; i < 10; i++) {
      assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, 'valid_key'), true);
    }
    assert.strictEqual(pubmedHandler.consumeUpstreamToken(t0, 'valid_key'), false, '11th request with key must be throttled');

    // HTTP 403 on disallowed origin
    pubmedHandler.resetTokenBucket();
    const res403 = mockResponse();
    await pubmedHandler({ url: '/api/pubmed?endpoint=esearch&term=ivf', method: 'GET', headers: { origin: 'https://attacker.vercel.app', host: 'localhost:3000' } }, res403);
    assert.strictEqual(res403.statusCode, 403);

    // HTTP 400 on disallowed parameter (e.g. client trying to pass api_key)
    pubmedHandler.resetTokenBucket();
    const res400 = mockResponse();
    await pubmedHandler({ url: '/api/pubmed?endpoint=esearch&term=ivf&api_key=hack', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, res400);
    assert.strictEqual(res400.statusCode, 400);

    // HTTP 429 when bucket exhausted
    for (let i = 0; i < 10; i++) pubmedHandler.consumeUpstreamToken(Date.now(), process.env.NCBI_API_KEY || '');
    const res429 = mockResponse();
    await pubmedHandler({ url: '/api/pubmed?endpoint=esearch&term=ivf', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, res429);
    assert.strictEqual(res429.statusCode, 429);
    pubmedHandler.resetTokenBucket();

    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(serverSrc.includes("'/api/pubmed'") || serverSrc.includes('"/api/pubmed"'), 'server.js must route /api/pubmed');
    console.log('  ✔ Proxy origin allowlist, param whitelist, 3/10 rps token bucket & server routing verified');
  }

  // ── Phase 2: parsePubMedXml() in lib/core.js and index.html ──
  console.log('\n[Phase 2] parsePubMedXml() against recorded NCBI EFetch XML fixture');
  {
    const { context } = await createSandbox(async () => ({ ok: true, json: async () => ({}) }));
    const parsedCore = Core.parsePubMedXml(FIXTURE_XML);
    const parsedHtml = context.parsePubMedXml(FIXTURE_XML);

    for (const [label, parsed] of [['lib/core.js', parsedCore], ['index.html', parsedHtml]]) {
      assert.strictEqual(parsed.length, 3, `${label}: expected 3 articles in fixture XML`);

      const p1 = parsed.find(p => p.pmid === '41513919');
      assert.ok(p1, `${label}: PMID 41513919 must be parsed`);
      assert.ok(p1.authors.includes('Dinç C') && p1.authors.includes('Öz ÖF'), `${label}: non-ASCII authors failed -> ${p1.authors}`);
      assert.strictEqual(p1.journalAbbrev, 'J Assist Reprod Genet', `${label}: ISO/MEDLINE journalAbbrev`);
      assert.strictEqual(p1.year, 2026);
      assert.strictEqual(p1.volume, '43');
      assert.strictEqual(p1.issue, '3');
      assert.strictEqual(p1.pages, '731-739');
      assert.strictEqual(p1.doi, '10.1007/s10815-025-03793-y');
      assert.strictEqual(p1.isMedline, true, `${label}: MedlineCitation Status="MEDLINE" must set isMedline=true`);
      assert.strictEqual(p1.medlineStatus, 'MEDLINE');
      assert.ok(Array.isArray(p1.structuredSections) && p1.structuredSections.length >= 4, `${label}: structured abstract sections must be kept`);
      assert.strictEqual(p1.isRetracted, false);

      // Verify full Vancouver formatting of 41513919
      const vanc = Core.formatVancouver(p1, 1);
      assert.ok(vanc.includes('J Assist Reprod Genet. 2026;43(3):731-9.'), `${label}: Vancouver metadata mismatch -> ${vanc}`);
      assert.ok(vanc.includes('PMID:41513919') || vanc.includes('PMID: 41513919'), `${label}: missing PMID in Vancouver -> ${vanc}`);

      const p2 = parsed.find(p => p.pmid === '43100738');
      assert.ok(p2, `${label}: PMID 43100738 must be parsed`);
      assert.strictEqual(p2.isRetracted, false);

      const pRet = parsed.find(p => p.pmid === '43057256');
      assert.ok(pRet, `${label}: PMID 43057256 must be parsed`);
      assert.strictEqual(pRet.isRetracted, true, `${label}: retracted article with RetractionIn & Retracted Publication must be flagged`);
      assert.ok(pRet.retractionNotices.length >= 1, `${label}: retractionNotices must be recorded`);
      assert.ok(pRet.pubTypes.includes('Retracted Publication'));
    }
    console.log('  ✔ PMID 41513919 (Dinç C, Öz ÖF, J Assist Reprod Genet. 2026;43(3):731-739., MEDLINE) + retraction 43057256 parsed identically in core & index.html');
  }

  // ── Phase 3: Deduplication priority (PMID -> DOI -> Title) & Retraction Exclusion ──
  console.log('\n[Phase 3] Deduplication priority, multi-source attribution & audit honesty');
  {
    const { context, getState } = await createSandbox(async () => ({ ok: true, json: async () => ({}) }));
    const parsedFromPubmed = context.parsePubMedXml(FIXTURE_XML);
    const epmcDuplicate = {
      source: 'epmc',
      sources: ['Europe PMC'],
      pmid: '41513919',
      doi: '', // Missing DOI in secondary hit -> must still merge by PMID FIRST
      title: 'Evaluating large language models in predicting IVF outcomes',
      authors: 'Dinç C, Öz ÖF',
      year: 2026,
      journal: 'J Assist Reprod Genet',
      citedBy: 5
    };
    const epmcUnique = {
      source: 'epmc',
      sources: ['Europe PMC'],
      pmid: '99999999',
      doi: '10.1000/epmc.unique',
      title: 'Unique Europe PMC cohort study on embryo transfer',
      authors: 'Smith J',
      year: 2025,
      journal: 'Hum Reprod',
      abstract: 'A comprehensive prospective study.',
      citedBy: 3
    };

    const dedupedCore = Core.deduplicatePapers([...parsedFromPubmed, epmcDuplicate, epmcUnique]);
    assert.strictEqual(dedupedCore.retractedCount, 1, 'lib/core.js must exclude retracted record 43057256');
    const mergedCore = dedupedCore.uniquePapers.find(p => p.pmid === '41513919');
    assert.ok(mergedCore);
    assert.deepStrictEqual([...mergedCore.sources], ['PubMed', 'Europe PMC'], 'Must record all contributing sources');

    const dedupedHtml = context.deduplicatePapers([...parsedFromPubmed, epmcDuplicate, epmcUnique]);
    assert.strictEqual(dedupedHtml.retractedCount, 1, 'index.html must exclude retracted record 43057256');
    assert.strictEqual(dedupedHtml.unique.length, 3, 'Should have 3 clean unique papers (41513919 merged, 43100738, 99999999)');
    const mergedHtml = dedupedHtml.unique.find(p => p.pmid === '41513919');
    assert.deepStrictEqual([...mergedHtml.sources], ['PubMed', 'Europe PMC']);
    assert.strictEqual(mergedHtml.isMedline, true);

    // Check PaperReviewEngine.audit reports retracted exclusion honestly
    context.setState({
      papers: dedupedHtml.unique,
      retractedExcludedCount: dedupedHtml.retractedCount,
      retractedRecords: dedupedHtml.retractedRecords,
      validations: dedupedHtml.unique.map(() => ({ valid: true, status: 'PMID (source)' })),
      relevance: dedupedHtml.unique.map(() => 85),
      relevanceDetails: dedupedHtml.unique.map(() => ({ titleMatch: 80, absMatch: 80, recency: 100, explanations: [] })),
      paper: {
        title: 'Test Manuscript',
        abstractObj: { background: 'Bg', methods: 'PubMed and Europe PMC [1,2,3].', results: 'Res', conclusion: 'Conc' },
        intro: 'Intro [1].',
        methods: 'Methods [2].',
        results: 'Results [3].',
        discussion: 'Disc.',
        conclusion: 'Conc.',
        references: dedupedHtml.unique.map((p, idx) => ({ num: idx + 1, text: Core.formatVancouver(p, idx + 1), pmid: p.pmid, doi: p.doi }))
      }
    });
    const st = getState();
    const audit = context.PaperReviewEngine.audit(st.paper, st.papers, st.validations);
    const retCheck = audit.findings.find(f => f.name === 'Retractions & Expressions of Concern');
    assert.ok(retCheck, 'Audit must include Retractions & Expressions of Concern');
    assert.ok(retCheck.badge.includes('1 Excluded'), `Audit badge must honestly report excluded retraction: ${retCheck.badge}`);
    assert.ok(retCheck.detail.includes('PMID:43057256'), `Audit detail must name screened PMID: ${retCheck.detail}`);
    console.log('  ✔ PMID-first deduplication, PubMed + Europe PMC attribution & honest retraction reporting verified');
  }

  // ── Phase 4: Real index.html runPipeline() default sources & MEDLINE-only toggle ──
  console.log('\n[Phase 4] Real index.html runPipeline() with PubMed + Europe PMC & MEDLINE toggle');
  {
    const calledUrls = [];
    const mockFetch = async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=esearch')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            esearchresult: {
              count: '120',
              webenv: 'MCID_TEST_WEBENV',
              querykey: '1',
              idlist: ['41513919', '43100738', '43057256']
            }
          })
        };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=efetch')) {
        return {
          ok: true,
          status: 200,
          text: async () => FIXTURE_XML
        };
      }
      if (u.includes('ebi.ac.uk/europepmc')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hitCount: 1,
            resultList: {
              result: [{
                title: 'Europe PMC secondary embryo imaging study',
                authorString: 'Lee K',
                pubYear: '2025',
                journalInfo: { journal: { title: 'Human Reproduction', isoabbreviation: 'Hum Reprod' }, volume: '40', issue: '1' },
                pageInfo: '10-20',
                doi: '10.1093/humrep/deae999',
                pmid: '88888888',
                abstractText: 'Automated embryo grading improved implantation prediction.'
              }]
            }
          })
        };
      }
      if (u.includes('api.crossref.org') || u.includes('/api/ncbi')) {
        return { ok: true, status: 200, json: async () => ({ message: { items: [] }, result: {}, esearchresult: { idlist: [] } }) };
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const { context, elements, getState } = await createSandbox(mockFetch);
    const defaultSources = [...getState().selectedSources];
    assert.deepStrictEqual(defaultSources, ['pubmed', 'epmc'], 'Default selectedSources must be ["pubmed", "epmc"]');

    // Turn on MEDLINE only toggle
    elements.get('filter-medline-only').checked = true;
    const medlinePubmedQuery = QueryMod.renderPubMedQuery(
      QueryMod.buildQueryPlan('artificial intelligence in IVF', { filters: { medlineOnly: true } }),
      { medlineOnly: true, yearRange: 5 }
    );
    assert.ok(medlinePubmedQuery.includes('AND medline[sb]'), 'renderPubMedQuery must append AND medline[sb]');

    await context.runPipeline();

    const esearchCall = calledUrls.find(u => u.includes('/api/pubmed') && u.includes('endpoint=esearch'));
    const efetchCall = calledUrls.find(u => u.includes('/api/pubmed') && u.includes('endpoint=efetch'));
    const epmcCall = calledUrls.find(u => u.includes('ebi.ac.uk/europepmc'));
    assert.ok(esearchCall, 'PubMed ESearch must be called via /api/pubmed');
    assert.ok(efetchCall, 'PubMed EFetch must be called ONCE via /api/pubmed');
    assert.ok(epmcCall, 'Europe PMC must be called in parallel');

    assert.ok(esearchCall.includes('usehistory=y'), 'ESearch must set usehistory=y');
    assert.ok(esearchCall.includes('sort=relevance'), 'ESearch must set sort=relevance');
    assert.ok(esearchCall.includes('datetype=pdat'), 'ESearch must set datetype=pdat');
    assert.ok(esearchCall.includes('retmax=45'), `ESearch retmax must be pageSize * 1.5 (30*1.5=45): ${esearchCall}`);
    assert.ok(decodeURIComponent(esearchCall).includes('medline[sb]'), 'MEDLINE toggle must append medline[sb] to ESearch term');
    assert.ok(efetchCall.includes('WebEnv=MCID_TEST_WEBENV') && efetchCall.includes('retmode=xml'), 'EFetch must use history WebEnv + XML');

    const state = getState();
    assert.strictEqual(state.retractedExcludedCount, 1, 'Retracted PMID 43057256 must be tracked in retractedExcludedCount');
    assert.ok(!state.papers.some(p => p.pmid === '43057256'), 'Retracted PMID 43057256 must NOT enter STATE.papers');
    assert.ok(state.papers.some(p => p.pmid === '41513919'), 'PMID 41513919 must be in STATE.papers');

    const cardsContainer = elements.get('paper-cards');
    assert.ok(cardsContainer.children.some(c => c.innerHTML.includes('MEDLINE-indexed')), 'Step 3 paper card must show MEDLINE-indexed badge for MEDLINE records');
    assert.ok(elements.get('summary-stats').innerHTML.includes('PubMed'), 'Step 3 summary stats must show PubMed count card');
    assert.ok(elements.get('step3-source-banner').innerHTML.includes('PubMed 2'), 'Step 3 banner must show PubMed count');

    // Step 4 Methods mentions PubMed and Europe PMC
    context.goToStep4();
    assert.ok(state.paper.methods.includes('PubMed'), 'Step 4 Methods must cite PubMed');
    assert.ok(state.paper.methods.includes('Europe PMC'), 'Step 4 Methods must cite Europe PMC');
    const dinRef = state.paper.references.find(r => r.text && r.text.includes('41513919'));
    assert.ok(dinRef && dinRef.text.includes('J Assist Reprod Genet. 2026;43(3):731-9.'), `Step 4 ref 41513919 failed: ${dinRef?.text}`);
    console.log('  ✔ Default PubMed + Europe PMC search, MEDLINE filter, EFetch XML & Vancouver output verified');
  }

  console.log('\n===============================================================');
  console.log(' ALL P05 PUBMED & MEDLINE TESTS PASSED ✔');
  console.log('===============================================================');
})();
