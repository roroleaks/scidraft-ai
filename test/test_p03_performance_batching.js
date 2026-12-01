/**
 * test_p03_performance_batching.js
 *
 * Tests Task P03:
 * 1. fetchWithTimeout() aborts slow/hanging fetches on timeout and on user cancel
 * 2. Parallel source searches + progressive Step 3 rendering + per-source status chips
 *    (searching / done N / timed out / rate-limited / failed)
 * 3. Identifier-based trust + batched checks:
 *    - Europe PMC/PubMed records with PMID -> "PMID (source)" with 0 re-queries
 *    - DOI-only records -> ONE batched Crossref call -> "Crossref DOI"
 *    - Invalid/unfound DOI -> "Unverified" (no regex-only "Verified (DOI)" fallback)
 *    - No-ID records -> batched PubMed ESearch title match -> "Title match" / "Unverified"
 * 4. One batched /api/ncbi?endpoint=esummary call for up to 200 PMIDs
 * 5. 24h sessionStorage cache (with try/catch safety)
 * 6. cancelPipeline() cancels all in-flight requests
 * 7. Stage timings logged and total time shown in Step 3 summary (#banner-count)
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ncbiHandler = require('../api/ncbi.js');

function createStorageShim(shouldThrow = false) {
  const store = new Map();
  return {
    getItem(k) {
      if (shouldThrow) throw new Error('Storage disabled');
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (shouldThrow) throw new Error('QuotaExceededError');
      store.set(k, String(v));
    },
    removeItem(k) {
      if (shouldThrow) throw new Error('Storage disabled');
      store.delete(k);
    },
    _store: store
  };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function loadSandbox(mockFetch, sessionStorageShim) {
  const sectionCalls = [];
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({
    mockFetch,
    sessionStorage: sessionStorageShim
  });
  globalThis.window.__onShowSection = id => sectionCalls.push(id);
  getEl('topic-input').value = 'gestational diabetes screening';
  getEl('page-size').value = '30';
  setState({ topic: 'gestational diabetes screening' });

  return {
    context: ctx,
    elements,
    sectionCalls,
    getState,
    setTimeoutConstants: (searchMs, metaMs) => {
      globalThis.window.__testTimeoutOverride = ms => (ms === 15000 ? searchMs : (ms === 8000 ? metaMs : ms));
    }
  };
}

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
    end(content = '') { this.body = content; resolvePromise(this); },
    promise
  };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P03 PERFORMANCE, TIMEOUTS & BATCHING TESTS');
  console.log('===============================================================');

  // ── Phase 1: fetchWithTimeout ──
  console.log('\n[Phase 1] fetchWithTimeout handles slow/hanging requests & cancel');
  {
    const { context } = await loadSandbox(() => new Promise(() => {}), createStorageShim());
    await assert.rejects(
      () => context.fetchWithTimeout('https://example.org/hang', {}, 50),
      (err) => err && (err.isTimeout || err.name === 'TimeoutError')
    );

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await assert.rejects(
      () => context.fetchWithTimeout('https://example.org/hang', { signal: ac.signal }, 5000),
      (err) => err && err.name === 'AbortError'
    );
    console.log('  ✔ fetchWithTimeout enforces timeout and user AbortSignal');
  }

  // ── Phase 2: Parallel search, hanging source timeout, progressive Step 3, batched verification ──
  console.log('\n[Phase 2] Hanging source times out gracefully; batched checks & progressive Step 3');
  {
    const fetchLog = [];
    const storage = createStorageShim();

    const mockFetch = async (url, opts = {}) => {
      const u = String(url);
      fetchLog.push(u);

      // Simulate Semantic Scholar hanging indefinitely (must be aborted by 120ms timeout!)
      if (u.startsWith('/api/s2') || u.includes('semanticscholar.org')) {
        return new Promise((resolve, reject) => {
          if (opts.signal) {
            opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
          }
        });
      }

      if (u.includes('ebi.ac.uk/europepmc')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hitCount: 1,
            resultList: {
              result: [{
                pmid: '5550001',
                doi: '10.1000/epmc.fast',
                title: 'Europe PMC Fast Screening Trial',
                authorString: 'Adams A',
                pubYear: '2025',
                journalInfo: { volume: '12', issue: '1', yearOfPublication: 2025, journal: { title: 'Diabetes Care', isoabbreviation: 'Diabetes Care' } },
                pubTypeList: { pubType: ['Randomized Controlled Trial'] },
                pageInfo: '1-10',
                abstractText: 'Fast trial screening results for gestational diabetes.'
              }]
            }
          })
        };
      }

      // Crossref search vs Crossref batched filter
      if (u.includes('api.crossref.org/works?query')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              'total-results': 2,
              items: [
                {
                  title: ['Crossref Validated Paper'],
                  author: [{ family: 'Baker', given: 'B' }],
                  'published-print': { 'date-parts': [[2025]] },
                  'container-title': ['Lancet'],
                  DOI: '10.1000/cr.valid',
                  abstract: 'Crossref screening evaluation.'
                },
                {
                  title: ['Crossref Bogus Unverified DOI Paper'],
                  author: [{ family: 'Fake', given: 'F' }],
                  'published-print': { 'date-parts': [[2025]] },
                  'container-title': ['Unknown J'],
                  DOI: '10.9999/not.found.anywhere',
                  abstract: 'Should not pass regex-only DOI validation.'
                }
              ]
            }
          })
        };
      }

      if (u.includes('api.crossref.org/works?filter=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              items: [{
                DOI: '10.1000/cr.valid',
                'container-title': ['The Lancet'],
                volume: '405',
                issue: '2',
                page: '100-110'
              }]
            }
          })
        };
      }

      if (u.includes('api.openalex.org/works?search=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            meta: { count: 1 },
            results: [{
              id: 'https://openalex.org/W777',
              title: 'OpenAlex Title Match Candidate Without IDs',
              authorships: [{ author: { display_name: 'Clark C' } }],
              publication_year: 2025,
              primary_location: { source: { display_name: 'BMJ' } },
              doi: '',
              abstract_inverted_index: { Screening: [0], 'outcomes': [1], 'for': [2], 'gestational': [3], 'diabetes.': [4] }
            }]
          })
        };
      }

      if (u.includes('api.openalex.org/works?filter=doi:')) {
        return { ok: true, status: 200, json: async () => ({ results: [] }) };
      }

      if (u.includes('/api/ncbi') && u.includes('endpoint=esearch') && u.includes('db=pubmed')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ esearchresult: { idlist: ['8880001'] } })
        };
      }

      if (u.includes('/api/ncbi') && u.includes('endpoint=esummary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              '8880001': {
                title: 'OpenAlex Title Match Candidate Without IDs',
                fulljournalname: 'BMJ Open',
                source: 'BMJ Open',
                volume: '15',
                issue: '4',
                pages: 'e012345',
                articleids: [{ idtype: 'doi', value: '10.1136/bmjopen-title' }]
              }
            }
          })
        };
      }

      return { ok: false, status: 404, json: async () => ({}) };
    };

    const { context, elements, sectionCalls, getState, setTimeoutConstants } = await loadSandbox(mockFetch, storage);
    vm.runInContext('STATE.selectedSources = ["epmc", "s2", "crossref", "openalex"];', context);
    setTimeoutConstants(120, 120);

    const t0 = Date.now();
    await context.runPipeline();
    const elapsed = Date.now() - t0;

    assert.ok(elapsed < 2000, `Pipeline with hanging S2 must finish quickly after 120ms timeout (took ${elapsed}ms)`);
    assert.strictEqual(elements.get('step-3').classList.contains('hidden'), false, 'Step 3 must be visible');
    assert.ok(sectionCalls.includes('step-3'), `Step 3 must be shown progressively (got: ${JSON.stringify(sectionCalls)})`);

    const state = getState();
    assert.strictEqual(state.sourceStatuses.s2.state, 'timed_out', 'Hanging source must be marked timed_out');
    assert.strictEqual(state.sourceStatuses.s2.label, 'timed out');
    assert.ok(elements.get('step3-source-chips').innerHTML.includes('Semantic Scholar: timed out'));
    assert.ok(
      elements.get('step3-source-banner').innerHTML.includes('Semantic Scholar 0 (timed out)'),
      `Banner was: ${elements.get('step3-source-banner').innerHTML}`
    );

    // Check zero per-record Europe PMC re-queries for validation!
    const epmcRequeries = fetchLog.filter(u => u.includes('EXT_ID:') || u.includes('DOI:%22'));
    assert.strictEqual(epmcRequeries.length, 0, 'Must NOT re-query Europe PMC one-by-one for returned PMIDs');

    // Check batched Crossref call count (only ONE batched filter=doi:... call)
    const crBatchCalls = fetchLog.filter(u => u.includes('api.crossref.org/works?filter='));
    assert.strictEqual(crBatchCalls.length, 1, 'DOI-only papers must be verified in ONE batched Crossref call');

    // Check status labels
    const byTitle = (sub) => state.papers.findIndex(p => p.title.includes(sub));
    const vEpmc = state.validations[byTitle('Europe PMC Fast')];
    const vCr = state.validations[byTitle('Crossref Validated')];
    const vBogus = state.validations[byTitle('Bogus Unverified')];
    const vTitle = state.validations[byTitle('Title Match Candidate')];

    assert.strictEqual(vEpmc.status, 'PMID (source)');
    assert.strictEqual(vEpmc.valid, true);
    assert.strictEqual(vCr.status, 'Crossref DOI');
    assert.strictEqual(vCr.valid, true);
    assert.strictEqual(vBogus.status, 'Unverified', 'Unresolved DOI must be Unverified (no regex fallback)');
    assert.strictEqual(vBogus.valid, false);
    assert.strictEqual(vTitle.status, 'Title match');
    assert.strictEqual(vTitle.valid, true);

    // Check timings & Step 3 summary line
    assert.ok(state.timings && typeof state.timings.totalMs === 'number');
    assert.ok(elements.get('banner-count').textContent.includes('Completed in '), 'Step 3 summary must display total elapsed time');
    console.log(`  ✔ Hanging source timed out cleanly; batched validation labels & timings verified (${elapsed}ms)`);

    // ── Phase 3: Re-run uses 24h sessionStorage cache (instant) ──
    console.log('\n[Phase 3] 24h sessionStorage cache makes re-runs instant');
    const callsBeforeRerun = fetchLog.length;
    await context.runPipeline();
    const newSearchCalls = fetchLog.slice(callsBeforeRerun).filter(u => u.includes('ebi.ac.uk') || u.includes('works?query') || u.includes('works?search='));
    assert.strictEqual(newSearchCalls.length, 0, 'Cached sources must not re-fetch on identical re-run');
    console.log('  ✔ Identical re-run served from 24h sessionStorage cache with 0 redundant search fetches');
  }

  // ── Phase 4: Throwing sessionStorage safety & cancelPipeline() ──
  console.log('\n[Phase 4] Broken sessionStorage safety, ESummary batching & cancelPipeline()');
  {
    const brokenStorage = createStorageShim(true);
    let esummaryCalls = 0;
    const mockFetchCancel = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/ncbi') && u.includes('endpoint=esummary')) {
        esummaryCalls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              '101': { fulljournalname: 'Journal One', source: 'J One', volume: '1', issue: '1', pages: '1-5', articleids: [] },
              '102': { fulljournalname: 'Journal Two', source: 'J Two', volume: '2', issue: '2', pages: '6-10', articleids: [] }
            }
          })
        };
      }
      // Hang until aborted
      return new Promise((_, reject) => {
        if (opts.signal) {
          opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        }
      });
    };

    const { context, elements } = await loadSandbox(mockFetchCancel, brokenStorage);
    vm.runInContext('STATE.selectedSources = ["epmc", "s2", "crossref", "openalex"];', context);
    // Test cacheGet/cacheSet never throw when sessionStorage throws
    context.cacheSet('k1', { hello: 'world' });
    assert.deepStrictEqual({ ...context.cacheGet('k1') }, { hello: 'world' });

    // Test batchFetchPubmedMetadata uses ONE ESummary call for multiple PMIDs
    const papers = [{ pmid: '101', title: 'A' }, { pmid: '102', title: 'B' }];
    const confirmed = await context.batchFetchPubmedMetadata(papers);
    assert.strictEqual(esummaryCalls, 1, 'Multiple PMIDs must be fetched in ONE ESummary batch call');
    assert.strictEqual(confirmed.has('101') && confirmed.has('102'), true);
    assert.strictEqual(papers[0].journalAbbrev, 'J One');
    assert.strictEqual(papers[1].volume, '2');

    // Test cancelPipeline aborts in-flight runPipeline
    const runPromise = context.runPipeline();
    setTimeout(() => context.cancelPipeline(), 30);
    await runPromise;
    assert.ok(elements.get('step2-error-box').innerHTML.includes('Operation Cancelled'), 'Cancel must abort in-flight requests and show Operation Cancelled');

    // Test api/ncbi.js ESummary validation
    const reqBad = { url: '/api/ncbi?endpoint=esummary', headers: { host: 'localhost:3000' } };
    const resBad = mockResponse();
    await ncbiHandler(reqBad, resBad);
    assert.strictEqual(resBad.statusCode, 400);
    console.log('  ✔ Broken sessionStorage safe, 1-call ESummary batching & cancelPipeline verified');
  }

  console.log('\n===============================================================');
  console.log(' ALL P03 PERFORMANCE, TIMEOUTS & BATCHING TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P03 test failed:', err);
  process.exit(1);
});
