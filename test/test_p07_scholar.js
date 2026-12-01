/**
 * test_p07_scholar.js
 *
 * Tests Task P07 (Google Scholar via licensed SerpAPI without scraping):
 * 1. api/scholar.js proxy uses process.env.SERPAPI_KEY only, enforces exact origin allowlist,
 *    whitelists params (rejecting client-supplied api_key), clamps num<=20, returns 503 Not configured
 *    when SERPAPI_KEY is unset; api/config.js reports scholarConfigured boolean; server.js routes /api/scholar.
 * 2. When SERPAPI_KEY is NOT set, #source-opt-scholar is disabled with "Not configured", toggle & Select All
 *    keep it off, and the app runs normally on default sources with "Open this search in Google Scholar" on Step 3.
 * 3. With SERPAPI_KEY configured (mocked /api/config + /api/scholar fixture):
 *    - Scholar query executes ONCE per run (num=20) and uses 24h cache on re-run
 *    - Results map to common paper shape (title, authors, year, venue/journal, url, citedBy)
 *    - Crossref title search & PubMed title ESearch attach DOI / PMID to peer-reviewed Scholar hits
 *    - Unresolvable Scholar hits are labelled "Unverified – grey literature" and excluded from the manuscript by default
 *    - Step 3 always renders "Open this search in Google Scholar" link built from P04 QueryPlan
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../lib/core.js');
const QueryMod = require('../lib/query.js');
const scholarHandler = require('../api/scholar.js');
const configHandler = require('../api/config.js');
const serverHandler = require('../server.js');

const SCHOLAR_FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'scholar_sample.json'), 'utf8')
);

function mockResponse() {
  const headers = {};
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });
  return {
    statusCode: 200,
    headers,
    body: '',
    done,
    writeHead(code, hdrs) {
      this.statusCode = code;
      if (hdrs) Object.entries(hdrs).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
    },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) {
      if (chunk) this.body += chunk;
      resolveDone();
    }
  };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function createSandbox(mockFetch, storageMap = new Map()) {
  let getElRef = null;
  const sessionShim = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, v); },
    removeItem(k) { storageMap.delete(k); },
    clear() {}
  };
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({
    mockFetch,
    sessionStorage: sessionShim,
    querySelectorAll: sel => {
      if (sel === 'input[name="searchengine"]' || sel === 'input[name="searchengine"]:checked') {
        const all = ['pubmed', 'epmc', 's2', 'crossref', 'openalex', 'scholar'].map(v => {
          const cb = getElRef(v === 'scholar' ? 'checkbox-source-scholar' : `source-opt-${v}-cb`);
          cb.value = v;
          return cb;
        });
        return sel.includes(':checked') ? all.filter(c => c.checked && !c.disabled) : all;
      }
      return [];
    }
  });
  getElRef = getEl;
  ['topic-input', 'year-range', 'page-size', 'source-opt-scholar', 'checkbox-source-scholar', 'scholar-source-status', 'scholar-source-subtitle'].forEach(getEl);
  getEl('checkbox-source-scholar').disabled = true;
  getEl('topic-input').value = 'Are current AI models ready to predict IVF outcomes?';
  getEl('year-range').value = '5';
  getEl('page-size').value = '30';
  setState({ topic: 'Are current AI models ready to predict IVF outcomes?' });
  return { context: ctx, elements, getState, setState };
}

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P07 GOOGLE SCHOLAR (SERPAPI) & GREY LITERATURE TESTS');
  console.log('===============================================================');

  // ── Phase 1: api/scholar.js & /api/config without & with SERPAPI_KEY ──
  console.log('\n[Phase 1] api/scholar.js security, 503 when key missing & /api/config capability flag');
  {
    const scholarSrc = fs.readFileSync(path.join(__dirname, '..', 'api', 'scholar.js'), 'utf8');
    assert.ok(scholarSrc.includes('process.env.SERPAPI_KEY'), 'Must read SERPAPI_KEY from process.env');
    assert.ok(!/scholar\.google\.com/i.test(scholarSrc), 'Server adapter must use licensed SERP API, never scrape scholar.google.com');

    const prevKey = process.env.SERPAPI_KEY;
    delete process.env.SERPAPI_KEY;
    try {
      const resCfgOff = mockResponse();
      await configHandler({ url: '/api/config', method: 'GET', headers: { host: 'localhost:3000' } }, resCfgOff);
      assert.strictEqual(JSON.parse(resCfgOff.body).scholarConfigured, false);

      const res503 = mockResponse();
      await scholarHandler({ url: '/api/scholar?q=IVF+AI', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, res503);
      assert.strictEqual(res503.statusCode, 503, 'Missing SERPAPI_KEY must return HTTP 503 Not configured');
      assert.strictEqual(JSON.parse(res503.body).error, 'Not configured');

      const resSrv = mockResponse();
      serverHandler({ url: '/api/scholar?q=IVF+AI', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, resSrv);
      await resSrv.done;
      assert.strictEqual(resSrv.statusCode, 503, 'server.js must route /api/scholar');

      process.env.SERPAPI_KEY = 'dummy_test_key';
      const resCfgOn = mockResponse();
      await configHandler({ url: '/api/config', method: 'GET', headers: { host: 'localhost:3000' } }, resCfgOn);
      assert.strictEqual(JSON.parse(resCfgOn.body).scholarConfigured, true);

      const res403 = mockResponse();
      await scholarHandler({ url: '/api/scholar?q=IVF', method: 'GET', headers: { origin: 'https://evil.vercel.app', host: 'localhost:3000' } }, res403);
      assert.strictEqual(res403.statusCode, 403);

      const res400Key = mockResponse();
      await scholarHandler({ url: '/api/scholar?q=IVF&api_key=leak', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, res400Key);
      assert.strictEqual(res400Key.statusCode, 400, 'Must reject api_key passed via query string');
    } finally {
      if (prevKey === undefined) delete process.env.SERPAPI_KEY;
      else process.env.SERPAPI_KEY = prevKey;
    }
    console.log('  ✔ /api/scholar key gating, 503/403/400 checks, /api/config flag & server.js routing verified');
  }

  // ── Phase 2: Unconfigured key disables checkbox, shows "Not configured", app still runs cleanly ──
  console.log('\n[Phase 2] Without SERPAPI_KEY: checkbox disabled + "Not configured", default run succeeds + Step 3 link');
  {
    const mockFetchNoKey = async (url) => {
      const u = String(url);
      if (u === '/api/config') {
        return { ok: true, status: 200, json: async () => ({ contactEmail: '', scholarConfigured: false }) };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=esearch')) {
        return { ok: true, status: 200, json: async () => ({ esearchresult: { count: '1', webenv: 'W1', querykey: '1', idlist: ['41513919'] } }) };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=efetch')) {
        return {
          ok: true,
          status: 200,
          text: async () => `<PubmedArticleSet><PubmedArticle><MedlineCitation Status="MEDLINE"><PMID>41513919</PMID><Article><Journal><Title>J Assist Reprod Genet</Title><ISOAbbreviation>J Assist Reprod Genet</ISOAbbreviation><JournalIssue><PubDate><Year>2026</Year></PubDate></JournalIssue></Journal><ArticleTitle>AI predicting IVF outcomes.</ArticleTitle><Abstract><AbstractText>Accurate IVF outcome prediction using AI.</AbstractText></Abstract><AuthorList><Author><LastName>Dinç</LastName><Initials>C</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1007/s10815-025-03793-y</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`
        };
      }
      if (u.includes('ebi.ac.uk/europepmc') || u.includes('api.crossref.org') || u.includes('api.openalex.org')) {
        return { ok: true, status: 200, json: async () => ({ resultList: { result: [] }, message: { items: [] }, results: [] }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const { context, elements, getState } = await createSandbox(mockFetchNoKey);
    await context.ensureAppConfigLoaded();
    assert.strictEqual(elements.get('checkbox-source-scholar').disabled, true, 'Scholar checkbox must be disabled when not configured');
    assert.strictEqual(elements.get('scholar-source-status').textContent, 'Not configured');

    // Attempt toggle & selectAll must keep scholar out of selectedSources
    context.toggleSearchSource('scholar', elements.get('source-opt-scholar'));
    assert.ok(!getState().selectedSources.includes('scholar'));
    context.selectAllSearchSources(true);
    assert.ok(!getState().selectedSources.includes('scholar'), 'selectAllSearchSources must not select unavailable Scholar');

    context.selectAllSearchSources(false);
    await context.runPipeline();
    const scholarLinkHtml = elements.get('step3-scholar-link-bar').innerHTML;
    assert.ok(scholarLinkHtml.includes('https://scholar.google.com/scholar?q='), 'Step 3 must always include Open this search in Google Scholar link');
    assert.ok(scholarLinkHtml.includes('Open this search in Google Scholar'), 'Expected visible Google Scholar link label');
    console.log('  ✔ Unconfigured key cleanly disables Scholar UI & keeps app running with Step 3 P04 link');
  }

  // ── Phase 3: With SERPAPI_KEY configured: num=20 single call + 24h cache + ID resolution + grey exclusion ──
  console.log('\n[Phase 3] With SERPAPI_KEY: num=20, 24h cache, Crossref/PubMed ID resolution & grey-literature exclusion');
  {
    const coreParsed = Core.parseScholarPapers(SCHOLAR_FIXTURE.organic_results);
    assert.strictEqual(coreParsed.length, 3);
    assert.strictEqual(coreParsed[0].citedBy, 42);
    assert.strictEqual(coreParsed[0].journal, 'Human Reproduction');
    assert.strictEqual(coreParsed[0].year, 2025);
    assert.ok(coreParsed[0].authors.includes('L Zhang'));

    let scholarHttpCalls = 0;
    const storageMap = new Map();
    const mockFetchConfigured = async (url) => {
      const u = String(url);
      if (u === '/api/config') {
        return { ok: true, status: 200, json: async () => ({ contactEmail: 'team@scidraft.org', scholarConfigured: true }) };
      }
      if (u.startsWith('/api/scholar')) {
        scholarHttpCalls++;
        assert.ok(u.includes('num=20'), `Scholar must request num=20: ${u}`);
        return { ok: true, status: 200, json: async () => SCHOLAR_FIXTURE };
      }
      if (u.includes('api.crossref.org/works?query.title=')) {
        // Resolve first Scholar hit ("Artificial intelligence for embryo selection...") via Crossref title match
        if (u.includes('Artificial%20intelligence%20for%20embryo%20selection')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              message: {
                items: [{
                  DOI: '10.1093/humrep/sch001',
                  title: ['Artificial intelligence for embryo selection in IVF: a systematic review and meta-analysis'],
                  'container-title': ['Human Reproduction'],
                  volume: '40',
                  issue: '2',
                  page: '210-220'
                }]
              }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({ message: { items: [] } }) };
      }
      if (u.includes('/api/ncbi') && u.includes('endpoint=esearch')) {
        // Resolve second Scholar hit ("Explainable machine learning...") via PubMed title ESearch
        return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: ['39990002'] } }) };
      }
      if (u.includes('/api/ncbi') && u.includes('endpoint=esummary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              '39990002': {
                title: 'Explainable machine learning predicting live birth after embryo transfer',
                fulljournalname: 'Reproductive BioMedicine Online',
                source: 'Reprod Biomed Online',
                volume: '50',
                issue: '3',
                pages: '104-112',
                articleids: [{ idtype: 'doi', value: '10.1016/j.rbmo.2025.104' }]
              }
            }
          })
        };
      }
      if (u.includes('api.crossref.org/works?filter=doi')) {
        return { ok: true, status: 200, json: async () => ({ message: { items: [] } }) };
      }
      if (u.includes('api.openalex.org') || u.includes('ebi.ac.uk/europepmc')) {
        return { ok: true, status: 200, json: async () => ({ results: [], resultList: { result: [] } }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const { context, elements, getState, setState } = await createSandbox(mockFetchConfigured, storageMap);
    await context.ensureAppConfigLoaded();
    assert.strictEqual(elements.get('checkbox-source-scholar').disabled, false, 'Scholar checkbox must be enabled when configured');
    assert.strictEqual(elements.get('scholar-source-status').textContent, 'SerpAPI Ready');

    setState({ selectedSources: ['scholar'] });
    await context.runPipeline();

    const state = getState();
    assert.strictEqual(scholarHttpCalls, 1, 'Exactly ONE SerpAPI Scholar call per run');
    assert.strictEqual(state.rawSourceCounts.scholar, 3);

    const pCrResolved = state.papers.find(p => p.title.includes('systematic review'));
    const pPmResolved = state.papers.find(p => p.title.includes('Explainable machine learning'));
    const pGrey = state.papers.find(p => p.title.includes('Master thesis'));

    assert.strictEqual(pCrResolved.doi, '10.1093/humrep/sch001', 'First Scholar hit must resolve DOI via Crossref title search');
    assert.strictEqual(pCrResolved.excluded, undefined, 'Resolved Scholar hit remains included');

    assert.strictEqual(pPmResolved.pmid, '39990002', 'Second Scholar hit must resolve PMID via PubMed title ESearch');
    assert.strictEqual(pPmResolved.excluded, undefined, 'PubMed-resolved Scholar hit remains included');

    const greyIdx = state.papers.indexOf(pGrey);
    assert.strictEqual(state.validations[greyIdx].status, 'Unverified – grey literature', 'Unresolved Scholar hit must be labelled "Unverified – grey literature"');
    assert.strictEqual(state.validations[greyIdx].valid, false);
    assert.strictEqual(pGrey.excluded, true, 'Unverified grey literature must be excluded from manuscript by default');

    // Step 4 excludes the grey literature paper by default
    context.goToStep4();
    assert.strictEqual(state.activePapers.length, 2, 'Manuscript draft must exclude the grey literature hit by default');
    assert.ok(!state.activePapers.some(p => p.title.includes('Master thesis')));

    // Re-run uses 24h sessionStorage cache -> 0 new SerpAPI calls!
    await context.runPipeline();
    assert.strictEqual(scholarHttpCalls, 1, 'Re-run within 24h must hit sessionStorage cache with 0 new SerpAPI calls');
    console.log('  ✔ 1-call num=20 quota, 24h cache, Crossref/PubMed ID resolution & grey-literature default exclusion verified');
  }

  console.log('\n===============================================================');
  console.log(' ALL P07 GOOGLE SCHOLAR (SERPAPI) & GREY LITERATURE TESTS PASSED ✔');
  console.log('===============================================================');
})();
