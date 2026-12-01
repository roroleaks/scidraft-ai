/**
 * test_p01_multi_source.js
 *
 * Loads the real inline <script> from index.html in a vm sandbox with a minimal DOM shim
 * and verifies P01 fixes:
 * - runPipeline() uses STATE.selectedSources (not a single radio querySelector) and invokes all 4 fetchers
 * - fetchPapers() return shape { results, hitCount, sourceCounts, resultsBySource, failedEngines } is properly destructured
 * - Step 2 progress text and Step 3 banner display per-source counts and failure reasons (e.g. rate-limited)
 * - getActiveDatabasesLabel(STATE.selectedSources) lists only the sources that actually returned records
 *   across Methods, Abstract, Preview header, Review tab, and lib/core.js parity
 */

'use strict';
const assert = require('assert');
const Core = require('../lib/core.js');
const { loadAppSandbox } = require('./helpers/load_app');

async function loadIndexHtmlSandbox(mockFetch) {
  const procHistory = [];
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({ mockFetch });
  globalThis.window.__onSetProc = p => procHistory.push(p);
  getEl('topic-input').value = 'mRNA vaccine myocarditis';
  getEl('page-size').value = '20';
  setState({ topic: 'mRNA vaccine myocarditis' });
  return { context: ctx, elements, procHistory, getState, setState };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P01 MULTI-SOURCE PIPELINE & ATTRIBUTION TESTS');
  console.log('===============================================================');

  // 1. Test lib/core.js parity helpers
  console.log('\n[Phase 1] lib/core.js getActiveDatabasesLabel & formatSourceCountsSummary');
  assert.strictEqual(
    Core.getActiveDatabasesLabel(['epmc', 's2', 'crossref', 'openalex'], {
      rawCounts: { epmc: 38, s2: 0, crossref: 30, openalex: 30 }
    }),
    'Europe PMC, Crossref, and OpenAlex',
    'Should omit sources that returned 0 records'
  );
  assert.strictEqual(
    Core.getActiveDatabasesLabel(['epmc', 's2', 'crossref', 'openalex'], {
      rawCounts: { epmc: 10, s2: 12, crossref: 8, openalex: 9 }
    }),
    'Europe PMC, Semantic Scholar, Crossref, and OpenAlex'
  );
  assert.strictEqual(
    Core.getActiveDatabasesLabel(['epmc'], { rawCounts: { epmc: 5 } }, ),
    'Europe PMC'
  );
  assert.strictEqual(
    Core.getActiveDatabasesLabel(['epmc'], { rawCounts: { epmc: 5 }, prose: true }),
    'the Europe PMC database'
  );
  assert.strictEqual(
    Core.formatSourceCountsSummary(
      ['epmc', 's2', 'crossref', 'openalex'],
      { epmc: 38, s2: 0, crossref: 30, openalex: 30 },
      ['s2 (Semantic Scholar HTTP 429)']
    ),
    'Europe PMC 38 · Semantic Scholar 0 (rate-limited) · Crossref 30 · OpenAlex 30'
  );
  console.log('  ✔ lib/core.js helpers match expected database labels and summary formatting');

  // 2. Test real index.html runPipeline() with 4 sources selected and all 4 succeeding
  console.log('\n[Phase 2] Real index.html runPipeline() calls all 4 database fetchers');
  {
    const calledHosts = new Set();
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.includes('ebi.ac.uk/europepmc')) {
        calledHosts.add('epmc');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hitCount: 1,
            resultList: {
              result: [{
                title: 'mRNA vaccine myocarditis cohort study from Europe PMC',
                authorString: 'Smith J, Doe A',
                pubYear: '2025',
                journalTitle: 'Eur Heart J',
                doi: '10.1000/epmc.1',
                pmid: '111111',
                abstractText: 'Patients receiving mRNA vaccination showed low myocarditis incidence in prospective surveillance.'
              }]
            }
          })
        };
      }
      if (u.startsWith('/api/s2') || u.includes('semanticscholar.org')) {
        calledHosts.add('s2');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            total: 1,
            data: [{
              paperId: 's2-1',
              title: 'Semantic Scholar analysis of mRNA vaccine myocarditis mechanisms',
              authors: [{ name: 'Lee K' }],
              year: 2025,
              venue: 'Circulation',
              externalIds: { DOI: '10.1000/s2.1' },
              abstract: 'Cardiac MRI findings demonstrated mild transient myocardial inflammation after mRNA immunization.'
            }]
          })
        };
      }
      if (u.includes('api.crossref.org')) {
        calledHosts.add('crossref');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              'total-results': 1,
              items: [{
                title: ['Crossref indexed randomized study on mRNA vaccine safety'],
                author: [{ family: 'Patel', given: 'R' }],
                'published-print': { 'date-parts': [[2024]] },
                'container-title': ['JAMA Cardiol'],
                DOI: '10.1000/cr.1',
                abstract: 'Randomized safety monitoring demonstrated favorable cardiovascular risk-benefit profile.'
              }]
            }
          })
        };
      }
      if (u.includes('api.openalex.org')) {
        calledHosts.add('openalex');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            meta: { count: 1 },
            results: [{
              id: 'https://openalex.org/W123',
              title: 'OpenAlex meta-analysis of post-vaccination myocarditis outcomes',
              authorships: [{ author: { display_name: 'Garcia M' } }],
              publication_year: 2025,
              primary_location: { source: { display_name: 'Lancet' } },
              doi: 'https://doi.org/10.1000/oa.1',
              abstract_inverted_index: { Meta: [0], analysis: [1], 'confirmed': [2], 'rapid': [3], 'clinical': [4], 'recovery.': [5] }
            }]
          })
        };
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const { context, elements, procHistory, getState, setState } = await loadIndexHtmlSandbox(mockFetch);
    setState({ selectedSources: ['epmc', 's2', 'crossref', 'openalex'] });
    await context.runPipeline();

    assert.deepStrictEqual(
      ['epmc', 's2', 'crossref', 'openalex'].filter(h => calledHosts.has(h)),
      ['epmc', 's2', 'crossref', 'openalex'],
      'All 4 database fetchers must be invoked when 4 sources are selected'
    );

    const state = getState();
    assert.strictEqual(state.papers.length, 4, 'All 4 unique papers from 4 sources should be in STATE.papers');
    assert.deepStrictEqual({ ...state.rawSourceCounts }, { pubmed: 0, epmc: 1, s2: 1, crossref: 1, openalex: 1 });

    // Check Step 2 progress line includes per-source counts
    const harvestProc = procHistory.find(p => p.msg && p.msg.includes('Europe PMC 1'));
    assert.ok(harvestProc, 'Step 2 progress line should display per-source counts');
    assert.ok(harvestProc.msg.includes('Semantic Scholar 1'));
    assert.ok(harvestProc.msg.includes('Crossref 1'));
    assert.ok(harvestProc.msg.includes('OpenAlex 1'));

    // Check Step 3 banner
    const srcBanner = elements.get('step3-source-banner');
    assert.ok(!srcBanner.classList.contains('hidden'), 'Step 3 source banner should be visible');
    assert.ok(srcBanner.innerHTML.includes('Europe PMC 1 · Semantic Scholar 1 · Crossref 1 · OpenAlex 1'));

    // Check Step 4 Methods & Preview header
    context.goToStep4();
    assert.ok(
      state.paper.methods.includes('Europe PMC, Semantic Scholar, Crossref, and OpenAlex'),
      'Methods should list all 4 databases when all 4 returned records'
    );
    assert.ok(
      elements.get('paper-preview').innerHTML.includes('Europe PMC, Semantic Scholar, Crossref, and OpenAlex'),
      'Preview header should list all 4 databases'
    );
    console.log('  ✔ 4/4 fetchers invoked; Step 2/3 summaries and Step 4 Methods match all 4 sources');
  }

  // 3. Test partial failure: S2 rate-limited (0 results), other 3 succeed
  console.log('\n[Phase 3] Partial failure: S2 rate-limited omitted from Methods & shown in banner');
  {
    const calledHosts = new Set();
    const mockFetchWithS2Failure = async (url) => {
      const u = String(url);
      if (u.includes('ebi.ac.uk/europepmc')) {
        calledHosts.add('epmc');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hitCount: 2,
            resultList: {
              result: [{
                title: 'Europe PMC myocarditis surveillance study',
                authorString: 'Brown T',
                pubYear: '2025',
                journalTitle: 'Heart',
                doi: '10.1000/epmc.2',
                pmid: '222222',
                abstractText: 'Surveillance data confirmed low incidence of vaccine-associated myocarditis.'
              }]
            }
          })
        };
      }
      if (u.startsWith('/api/s2') || u.includes('semanticscholar.org')) {
        calledHosts.add('s2');
        return { ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) };
      }
      if (u.includes('api.crossref.org')) {
        calledHosts.add('crossref');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              'total-results': 1,
              items: [{
                title: ['Crossref myocarditis follow-up cohort'],
                author: [{ family: 'Wilson', given: 'M' }],
                'published-print': { 'date-parts': [[2025]] },
                'container-title': ['Vaccine'],
                DOI: '10.1000/cr.2',
                abstract: 'Long-term follow-up showed resolution of symptoms.'
              }]
            }
          })
        };
      }
      if (u.includes('api.openalex.org')) {
        calledHosts.add('openalex');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            meta: { count: 1 },
            results: [{
              id: 'https://openalex.org/W456',
              title: 'OpenAlex review of mRNA myocarditis',
              authorships: [{ author: { display_name: 'Chen L' } }],
              publication_year: 2025,
              primary_location: { source: { display_name: 'BMJ' } },
              doi: 'https://doi.org/10.1000/oa.2',
              abstract_inverted_index: { Clinical: [0], outcomes: [1], were: [2], 'favorable.': [3] }
            }]
          })
        };
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const { context, elements, procHistory, getState, setState } = await loadIndexHtmlSandbox(mockFetchWithS2Failure);
    setState({ selectedSources: ['epmc', 's2', 'crossref', 'openalex'] });
    await context.runPipeline();

    assert.strictEqual(calledHosts.size, 4, 'All 4 hosts must still be attempted');
    const state = getState();
    assert.deepStrictEqual({ ...state.rawSourceCounts }, { pubmed: 0, epmc: 1, s2: 0, crossref: 1, openalex: 1 });

    const expectedSummary = 'Europe PMC 1 · Semantic Scholar 0 (rate-limited) · Crossref 1 · OpenAlex 1';
    const harvestProc = procHistory.find(p => p.msg && p.msg.includes(expectedSummary));
    assert.ok(harvestProc, `Step 2 progress should include "${expectedSummary}"`);

    const srcBanner = elements.get('step3-source-banner');
    assert.ok(srcBanner.innerHTML.includes(expectedSummary), 'Step 3 banner should show per-source counts with rate-limited status');

    context.goToStep4();
    assert.ok(
      state.paper.methods.includes('Searches were executed across the Europe PMC, Crossref, and OpenAlex databases'),
      'Methods should name only the 3 sources that actually returned records'
    );
    assert.ok(
      !state.paper.methods.includes('Semantic Scholar'),
      'Methods must NOT claim Semantic Scholar when it returned 0'
    );
    assert.ok(
      state.paper.methods.includes('Identifier verification was performed against Europe PMC, Crossref, and OpenAlex'),
      'Methods 2.2 should list only the 3 sources that returned records'
    );
    assert.ok(
      !state.paper.abstractObj.methods.includes('Semantic Scholar'),
      'Abstract Methods must NOT claim Semantic Scholar when it returned 0'
    );
    assert.ok(
      elements.get('paper-preview').innerHTML.includes('Data source: Europe PMC, Crossref, and OpenAlex'),
      'Preview header must only list sources that returned records'
    );
    console.log('  ✔ Rate-limited S2 cleanly reported in Step 2/3 and excluded from Step 4 Methods/Abstract/Preview');
  }

  console.log('\n===============================================================');
  console.log(' ALL P01 MULTI-SOURCE PIPELINE TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P01 test failed:', err);
  process.exit(1);
});
