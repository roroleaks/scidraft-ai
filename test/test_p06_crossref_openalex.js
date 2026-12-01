/**
 * test_p06_crossref_openalex.js
 *
 * Tests Task P06:
 * 1. Env-configured contact email via /api/config + server.js routing; zero hardcoded
 *    "scidraft@example.com" anywhere; polite mailto passed to Crossref & OpenAlex.
 * 2. Crossref & OpenAlex run in parallel with P04 query plan syntax.
 * 3. Crossref filters to type=journal-article (excluding book chapters, datasets, components),
 *    with proceedings-article included ONLY when user opts in.
 * 4. Batched post-deduplication enrichment pass:
 *    - Missing journal/volume/issue/pages filled from batched Crossref filter=doi:...
 *    - Missing abstract filled from batched OpenAlex abstract_inverted_index + Europe PMC fallback
 *    - Retraction/update status flagged from Crossref "update-to" and "relation" fields
 * 5. Cross-source "Cross-Verified" badge rendered on papers appearing in 2+ sources.
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../lib/core.js');
const QueryMod = require('../lib/query.js');
const configHandler = require('../api/config.js');
const serverHandler = require('../server.js');

const CR_FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'crossref_sample.json'), 'utf8')
);
const OA_FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'openalex_sample.json'), 'utf8')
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

async function createSandbox(mockFetch) {
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({
    mockFetch,
    querySelectorAll: sel => {
      if (sel === 'input[name="searchengine"]') {
        return ['pubmed', 'epmc', 's2', 'crossref', 'openalex'].map(v => ({
          value: v,
          checked: v === 'pubmed' || v === 'epmc' || v === 'crossref' || v === 'openalex'
        }));
      }
      return [];
    }
  });
  getEl('topic-input').value = 'artificial intelligence predicting IVF outcomes';
  getEl('year-range').value = '5';
  getEl('page-size').value = '30';
  getEl('filter-include-proceedings');
  getEl('filter-human-only');
  getEl('filter-medline-only');
  setState({ topic: 'artificial intelligence predicting IVF outcomes' });
  return { context: ctx, elements, getState, setState };
}

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P06 CROSSREF, OPENALEX & ENRICHMENT TESTS');
  console.log('===============================================================');

  // ── Phase 1: /api/config + zero scidraft@example.com ──
  console.log('\n[Phase 1] /api/config contact email & zero hardcoded placeholder email');
  {
    const filesToCheck = ['index.html', 'server.js', 'lib/core.js', 'lib/query.js', 'api/config.js', 'api/ncbi.js', 'api/pubmed.js'];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert.ok(!content.includes('scidraft@example.com'), `${rel} must NOT contain hardcoded scidraft@example.com`);
    }

    const prevEmail = process.env.CONTACT_EMAIL;
    process.env.CONTACT_EMAIL = 'team@scidraft-research.org';
    try {
      const resOk = mockResponse();
      await configHandler({ url: '/api/config', method: 'GET', headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }, resOk);
      assert.strictEqual(resOk.statusCode, 200);
      const body = JSON.parse(resOk.body);
      assert.strictEqual(body.contactEmail, 'team@scidraft-research.org');
      assert.strictEqual(body.politePoolConfigured, true);

      const res403 = mockResponse();
      await configHandler({ url: '/api/config', method: 'GET', headers: { origin: 'https://evil.vercel.app', host: 'localhost:3000' } }, res403);
      assert.strictEqual(res403.statusCode, 403);

      const resSrv = mockResponse();
      serverHandler({ url: '/api/config', method: 'GET', headers: { host: 'localhost:3000' } }, resSrv);
      await resSrv.done;
      assert.strictEqual(resSrv.statusCode, 200);
      assert.strictEqual(JSON.parse(resSrv.body).contactEmail, 'team@scidraft-research.org');
    } finally {
      if (prevEmail === undefined) delete process.env.CONTACT_EMAIL;
      else process.env.CONTACT_EMAIL = prevEmail;
    }
    console.log('  ✔ Zero scidraft@example.com found; /api/config & server.js routing verified');
  }

  // ── Phase 2: Crossref type filter, proceedings opt-in & update-to/relation helpers ──
  console.log('\n[Phase 2] Crossref type=journal-article filter, proceedings opt-in & update-to/relation');
  {
    const { context } = await createSandbox(async () => ({ ok: true, json: async () => ({}) }));
    const items = CR_FIXTURE.message.items;

    // Default: only journal-article (excludes book-chapter, dataset, component, proceedings-article)
    const defaultParsed = context.parseCrossrefPapers(items, { includeProceedings: false });
    assert.strictEqual(defaultParsed.length, 3, 'Default parseCrossrefPapers must exclude book-chapter, dataset, component, proceedings-article');
    assert.ok(!defaultParsed.some(p => p.doi === '10.1145/ivf.2025.proc'), 'proceedings-article excluded by default');
    assert.strictEqual(Core.isAllowedCrossrefType('book-chapter', false), false);
    assert.strictEqual(Core.isAllowedCrossrefType('dataset', false), false);
    assert.strictEqual(Core.isAllowedCrossrefType('proceedings-article', false), false);
    assert.strictEqual(Core.isAllowedCrossrefType('proceedings-article', true), true);

    const corrected = defaultParsed.find(p => p.doi === '10.1016/j.fertnstert.2025.002');
    assert.strictEqual(corrected.updateStatus, 'Correction / Erratum', 'relation is-corrected-by must set updateStatus');
    const retracted = defaultParsed.find(p => p.doi === '10.1007/s10815-025-retract');
    assert.strictEqual(retracted.isRetracted, true, 'update-to retraction must flag isRetracted=true');
    assert.strictEqual(retracted.updateStatus, 'Retracted');

    // Opt-in: proceedings-article included
    const optInParsed = context.parseCrossrefPapers(items, { includeProceedings: true });
    assert.strictEqual(optInParsed.length, 4, 'Opt-in includeProceedings must include proceedings-article');
    assert.ok(optInParsed.some(p => p.doi === '10.1145/ivf.2025.proc'));

    // OpenAlex abstract_inverted_index helper parity (lib/core.js vs index.html)
    const inv = OA_FIXTURE.results[0].abstract_inverted_index;
    assert.strictEqual(Core.reconstructOpenAlexAbstract(inv), context.reconstructOpenAlexAbstract(inv));
    assert.ok(context.reconstructOpenAlexAbstract(inv).includes('Deep learning accurately predicts live birth in IVF cycles'));
    console.log('  ✔ Crossref type filtering, proceedings toggle, update-to/relation & OpenAlex abstract reconstruction verified');
  }

  // ── Phase 3: Batched post-deduplication enrichment pass ──
  console.log('\n[Phase 3] Batched post-deduplication enrichment (Crossref biblio + updates, OpenAlex/EPMC abstracts)');
  {
    const fetchUrls = [];
    const mockEnrichFetch = async (url) => {
      const u = String(url);
      fetchUrls.push(u);
      if (u === '/api/config') {
        return { ok: true, status: 200, json: async () => ({ contactEmail: 'polite@scidraft-lab.org' }) };
      }
      if (u.startsWith('https://api.crossref.org/works?filter=doi')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              items: [
                {
                  DOI: '10.1093/humrep/deae001',
                  'container-title': ['Human Reproduction'],
                  'short-container-title': ['Hum Reprod'],
                  volume: '39',
                  issue: '4',
                  page: '812-821'
                },
                {
                  DOI: '10.1000/epmc.fallback',
                  'container-title': ['Fertility Journal'],
                  volume: '12',
                  issue: '1',
                  page: '10-18',
                  'update-to': [{ type: 'correction', label: 'Corrigendum', DOI: '10.1000/corr.1' }]
                }
              ]
            }
          })
        };
      }
      if (u.startsWith('https://api.openalex.org/works?filter=doi')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                doi: 'https://doi.org/10.1000/cr.needabs',
                abstract_inverted_index: {
                  OpenAlex: [0],
                  inverted: [1],
                  index: [2],
                  filled: [3],
                  this: [4],
                  missing: [5],
                  clinical: [6],
                  abstract: [7],
                  'cleanly.': [8]
                }
              }
            ]
          })
        };
      }
      if (u.includes('ebi.ac.uk/europepmc')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resultList: {
              result: [
                {
                  doi: '10.1000/epmc.fallback',
                  pmid: '555666',
                  pmcid: 'PMC555666',
                  abstractText: 'Europe PMC fallback supplied the complete structured abstract when OpenAlex lacked it.'
                }
              ]
            }
          })
        };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const { context } = await createSandbox(mockEnrichFetch);
    const paperNeedBiblio = {
      source: 'openalex',
      sources: ['OpenAlex'],
      title: 'Deep learning embryo grading',
      doi: '10.1093/humrep/deae001',
      journal: 'Human Reproduction',
      volume: '',
      issue: '',
      pages: '',
      abstract: 'Existing detailed abstract with more than twenty-five characters.'
    };
    const paperNeedOaAbs = {
      source: 'crossref',
      sources: ['Crossref'],
      title: 'Crossref record missing abstract',
      doi: '10.1000/cr.needabs',
      journal: 'Biomed AI',
      volume: '5',
      issue: '2',
      pages: '20-29',
      abstract: '',
      _crUpdateChecked: true
    };
    const paperNeedEpmcAbs = {
      source: 'crossref',
      sources: ['Crossref'],
      title: 'Record needing Crossref biblio, update status, and Europe PMC abstract',
      doi: '10.1000/epmc.fallback',
      pmid: '555666',
      journal: '',
      volume: '',
      issue: '',
      pages: '',
      abstract: ''
    };

    const stats = await context.enrichBatchMetadataAndAbstracts([paperNeedBiblio, paperNeedOaAbs, paperNeedEpmcAbs]);
    assert.strictEqual(paperNeedBiblio.volume, '39');
    assert.strictEqual(paperNeedBiblio.issue, '4');
    assert.strictEqual(paperNeedBiblio.pages, '812-821');
    assert.ok(paperNeedOaAbs.abstract.includes('OpenAlex inverted index filled this missing clinical abstract cleanly.'));
    assert.ok(paperNeedEpmcAbs.abstract.includes('Europe PMC fallback supplied'));
    assert.strictEqual(paperNeedEpmcAbs.journal, 'Fertility Journal');
    assert.strictEqual(paperNeedEpmcAbs.updateStatus, 'Correction / Erratum');
    assert.ok(stats.biblioFieldsFilled >= 7, `Expected >=7 biblio fields filled, got ${stats.biblioFieldsFilled}`);
    assert.strictEqual(stats.abstractsFilled, 2, 'Both OpenAlex and Europe PMC abstract fills counted');
    assert.strictEqual(stats.updatesFlagged, 1);

    // Confirm polite mailto from /api/config used on Crossref & OpenAlex batch calls
    const crBatch = fetchUrls.find(u => u.includes('api.crossref.org'));
    const oaBatch = fetchUrls.find(u => u.includes('api.openalex.org'));
    assert.ok(crBatch.includes('mailto=polite%40scidraft-lab.org'), `Expected env mailto in Crossref URL: ${crBatch}`);
    assert.ok(oaBatch.includes('mailto=polite%40scidraft-lab.org'), `Expected env mailto in OpenAlex URL: ${oaBatch}`);
    console.log(`  ✔ Batched enrichment filled ${stats.fieldsFilled} fields (biblio ${stats.biblioFieldsFilled}, abstracts ${stats.abstractsFilled}, updates ${stats.updatesFlagged})`);
  }

  // ── Phase 4: Full parallel runPipeline() with PubMed + Europe PMC + Crossref + OpenAlex ──
  console.log('\n[Phase 4] Parallel runPipeline() with Crossref & OpenAlex counts + Cross-Verified badge');
  {
    const calledUrls = [];
    const mockPipelineFetch = async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u === '/api/config') {
        return { ok: true, status: 200, json: async () => ({ contactEmail: 'benchmark@scidraft.org' }) };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=esearch')) {
        return { ok: true, status: 200, json: async () => ({ esearchresult: { count: '1', webenv: 'W1', querykey: '1', idlist: ['41513919'] } }) };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=efetch')) {
        return {
          ok: true,
          status: 200,
          text: async () => `<PubmedArticleSet><PubmedArticle><MedlineCitation Status="MEDLINE"><PMID>41513919</PMID><Article><Journal><Title>Human Reproduction</Title><ISOAbbreviation>Hum Reprod</ISOAbbreviation><JournalIssue><PubDate><Year>2025</Year></PubDate></JournalIssue></Journal><ArticleTitle>Deep learning embryo grading for predicting live birth in IVF.</ArticleTitle><Abstract><AbstractText>Accurate embryo grading predicts IVF live birth.</AbstractText></Abstract><AuthorList><Author><LastName>Patel</LastName><Initials>R</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1093/humrep/deae001</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`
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
                title: 'Europe PMC study on IVF AI outcomes',
                authorString: 'Jones M',
                pubYear: '2025',
                journalInfo: { journal: { title: 'BMJ Open', isoabbreviation: 'BMJ Open' }, volume: '15', issue: '1' },
                pageInfo: 'e001',
                pmid: '777777',
                doi: '10.1136/bmjopen-ivf',
                abstractText: 'Multicenter external validation cohort for IVF AI.'
              }]
            }
          })
        };
      }
      if (u.includes('api.crossref.org/works?query.bibliographic=')) {
        return { ok: true, status: 200, json: async () => CR_FIXTURE };
      }
      if (u.includes('api.crossref.org/works?filter=doi')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              items: CR_FIXTURE.message.items.filter(x => x.type === 'journal-article')
            }
          })
        };
      }
      if (u.includes('api.openalex.org/works?filter=')) {
        return { ok: true, status: 200, json: async () => OA_FIXTURE };
      }
      if (u.includes('/api/ncbi')) {
        return { ok: true, status: 200, json: async () => ({ records: [], result: {}, esearchresult: { idlist: [] } }) };
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const { context, elements, getState, setState } = await createSandbox(mockPipelineFetch);
    setState({ selectedSources: ['pubmed', 'epmc', 'crossref', 'openalex'] });
    await context.runPipeline();

    const state = getState();
    assert.ok(state.rawSourceCounts.crossref > 0, `Crossref raw count must be non-zero, got ${state.rawSourceCounts.crossref}`);
    assert.ok(state.rawSourceCounts.openalex > 0, `OpenAlex raw count must be non-zero, got ${state.rawSourceCounts.openalex}`);

    // Confirm query URLs used P04 filter + journal-article type filter + env mailto
    const crSearchUrl = calledUrls.find(u => u.includes('api.crossref.org/works?query.bibliographic='));
    const oaSearchUrl = calledUrls.find(u => u.includes('api.openalex.org/works?filter=title_and_abstract'));
    assert.ok(decodeURIComponent(crSearchUrl).includes('type:journal-article'), 'Crossref search must filter type:journal-article');
    assert.ok(!decodeURIComponent(crSearchUrl).includes('type:proceedings-article'), 'Proceedings must NOT be included without opt-in');
    assert.ok(crSearchUrl.includes('mailto=benchmark%40scidraft.org'));
    assert.ok(oaSearchUrl && oaSearchUrl.includes('mailto=benchmark%40scidraft.org'), 'OpenAlex search must use P04 filter and env mailto');

    // Overlapping paper 10.1093/humrep/deae001 was in PubMed, Crossref, and OpenAlex -> enriched biblio + Cross-Verified!
    const shared = state.papers.find(p => p.doi === '10.1093/humrep/deae001');
    assert.ok(shared, 'Overlapping paper 10.1093/humrep/deae001 must exist');
    assert.ok(shared.sources.includes('PubMed') && shared.sources.includes('Crossref') && shared.sources.includes('OpenAlex'),
      `Expected PubMed + Crossref + OpenAlex attribution, got ${JSON.stringify(shared.sources)}`);
    assert.strictEqual(shared.volume, '39', 'Merged volume preserved/enriched');

    const cards = elements.get('paper-cards').children;
    assert.ok(cards.some(c => c.innerHTML.includes('Cross-Verified')), 'Step 3 paper card must show Cross-Verified badge for 2+ source overlap');
    assert.ok(elements.get('step3-source-banner').innerHTML.includes('Crossref'), 'Step 3 banner shows Crossref');
    assert.ok(elements.get('step3-source-banner').innerHTML.includes('OpenAlex'), 'Step 3 banner shows OpenAlex');
    console.log(`  ✔ Non-zero Crossref (${state.rawSourceCounts.crossref}) & OpenAlex (${state.rawSourceCounts.openalex}) counts, Cross-Verified badge & enrichment verified`);
  }

  console.log('\n===============================================================');
  console.log(' ALL P06 CROSSREF, OPENALEX & ENRICHMENT TESTS PASSED ✔');
  console.log('===============================================================');
})();
