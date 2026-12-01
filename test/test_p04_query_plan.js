/**
 * test_p04_query_plan.js
 *
 * Tests Task P04:
 * 1. Data-driven synonym packs (lib/synonym-packs.json) parity with lib/query.js DEFAULT_PACK_DATA
 * 2. Reproductive-medicine pack + preserved legacy packs (oncology, crispr, mrna, etc.)
 * 3. Benchmark topic ("Are current artificial intelligence models ready for predicting IVF outcomes?")
 *    produces AI, Assisted Reproduction, and Prediction concept blocks with NO stop-words ("current", "ready")
 * 4. Multi-database renderers: PubMed ([tiab]/[MeSH]), Europe PMC (TITLE_ABS:/MESH:),
 *    OpenAlex (title_and_abstract.search), Crossref (query.bibliographic), Google Scholar (plain boolean)
 * 5. Optional filters (RCT, systematic review/meta-analysis, guideline, cohort, diagnostic/prognostic, human-only)
 * 6. Real index.html integration: Step 1 Advanced Query preview, editable query override, Search Strategy box,
 *    and cleanQueryKeywords parity with lib/core.js
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Query = require('../lib/query.js');
const Core = require('../lib/core.js');

const { loadAppSandbox, makeElement } = require('./helpers/load_app');

async function loadIndexWithQuery(mockFetch) {
  const pubTypeBoxes = [
    Object.assign(makeElement('pt-rct'), { value: 'rct', checked: false }),
    Object.assign(makeElement('pt-sr'), { value: 'sr_ma', checked: false })
  ];
  const humanBox = Object.assign(makeElement('filter-human-only'), { checked: false });
  const { ctx, elements, getEl, setState } = await loadAppSandbox({
    mockFetch,
    querySelectorAll: sel => {
      if (sel === 'input[name="filter_pubtype"]:checked') return pubTypeBoxes.filter(b => b.checked);
      if (sel === 'input[name="filter_pubtype"]') return pubTypeBoxes;
      return [];
    }
  });
  elements.set('filter-human-only', humanBox);
  getEl('topic-input').value = 'Are current artificial intelligence models ready for predicting IVF outcomes?';
  getEl('page-size').value = '30';
  setState({ topic: 'Are current artificial intelligence models ready for predicting IVF outcomes?' });
  ctx.refreshAdvancedQueryPreview();
  return { context: ctx, elements, pubTypeBoxes, humanBox };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P04 QUERYPLAN & DATABASE SYNTAX TESTS');
  console.log('===============================================================');

  // ── Phase 1: Data-driven JSON pack & reproductive-medicine pack ──
  console.log('\n[Phase 1] Data-driven JSON synonym packs & legacy pack preservation');
  const jsonPacks = JSON.parse(fs.readFileSync(path.join(__dirname, '../lib/synonym-packs.json'), 'utf8'));
  assert.deepStrictEqual(Query.DEFAULT_PACK_DATA, jsonPacks, 'lib/query.js DEFAULT_PACK_DATA must stay identical to lib/synonym-packs.json');

  const reproPack = jsonPacks.packs.find(p => p.id === 'reproductive_medicine');
  assert.ok(reproPack, 'reproductive_medicine pack must exist');
  for (const term of ['IVF', 'ICSI', 'assisted reproductive technology', 'ART', 'embryo selection', 'blastocyst', 'time-lapse', 'ovarian stimulation', 'live birth', 'clinical pregnancy', 'infertility']) {
    assert.ok(reproPack.terms.includes(term), `reproductive_medicine pack must include "${term}"`);
  }
  assert.ok(reproPack.mesh.includes('Reproductive Techniques, Assisted'));
  assert.ok(reproPack.mesh.includes('Fertilization in Vitro'));
  for (const legacyId of ['oncology', 'crispr', 'mrna_vaccine', 'neurodegeneration', 'diabetes', 'ai_ml']) {
    assert.ok(jsonPacks.packs.some(p => p.id === legacyId), `Existing pack "${legacyId}" must be preserved`);
  }
  console.log('  ✔ JSON synonym packs valid, synced, and include reproductive medicine + legacy packs');

  // ── Phase 2: Benchmark topic concept extraction & stop-word stripping ──
  console.log('\n[Phase 2] Benchmark topic concept extraction (AI + IVF + Prediction)');
  const benchmark = 'Are current artificial intelligence models ready for predicting IVF outcomes?';
  const plan = Query.buildQueryPlan(benchmark, { filters: { yearRange: 5 } });
  const ids = plan.concepts.map(c => c.id);
  assert.ok(plan.concepts.length >= 2 && plan.concepts.length <= 4, `Expected 2-4 concept blocks, got ${plan.concepts.length}`);
  assert.ok(ids.includes('ai_ml'), 'Must extract AI concept block');
  assert.ok(ids.includes('reproductive_medicine'), 'Must extract assisted reproduction concept block');
  assert.ok(ids.includes('prediction'), 'Must extract prediction concept block');

  for (const bad of ['current', 'ready', 'models', 'outcomes', 'are', 'for']) {
    assert.ok(!ids.includes(`term_${bad}`), `Stop/scaffolding word "${bad}" must NOT become a concept block`);
  }
  console.log('  ✔ Extracted 3 clean concept blocks with zero scaffolding/stop-word leakage');

  // ── Phase 3: Multi-database query rendering & optional filters ──
  console.log('\n[Phase 3] Multi-database syntax rendering & optional filters');
  const qAll = Query.renderAllQueries(plan, { pubTypes: ['rct', 'sr_ma', 'guideline', 'cohort', 'diag_prog'], humanOnly: true, yearRange: 5 });
  assert.ok(qAll.pubmed.includes('[tiab]') && qAll.pubmed.includes('[MeSH]'), 'PubMed must use [tiab] and [MeSH]');
  assert.ok(qAll.pubmed.includes('"humans"[MeSH Terms]'), 'PubMed humanOnly filter');
  assert.ok(qAll.pubmed.includes('"Randomized Controlled Trial"[pt]'), 'PubMed RCT filter');

  assert.ok(qAll.epmc.includes('TITLE_ABS:') && qAll.epmc.includes('MESH:'), 'Europe PMC must use TITLE_ABS: and MESH:');
  assert.ok(qAll.epmc.includes(' AND ') && qAll.epmc.includes(' OR '), 'Concepts ANDed, synonyms ORed');
  assert.ok(qAll.epmc.includes('MESH:"Humans"'), 'Europe PMC humanOnly filter');
  assert.ok(qAll.epmc.includes('PUB_TYPE:"Systematic Review"'), 'Europe PMC SR/MA filter');

  assert.ok(qAll.openalex.filter.startsWith('title_and_abstract.search:'), 'OpenAlex must filter on title_and_abstract.search');
  assert.ok(qAll.crossref.bibliographic.includes('artificial intelligence') && qAll.crossref.bibliographic.includes('IVF'), 'Crossref uses bibliographic query');
  assert.ok(!qAll.scholar.includes('TITLE_ABS:') && !qAll.scholar.includes('[tiab]') && qAll.scholar.includes(' AND ') && qAll.scholar.includes(' OR '), 'Scholar uses plain boolean');

  const strategyText = Query.formatSearchStrategyText(plan, { humanOnly: true, pubTypes: ['rct'] });
  assert.ok(strategyText.includes('PubMed Query:') && strategyText.includes('Europe PMC Query:') && strategyText.includes('Google Scholar Boolean:'));
  console.log('  ✔ All 5 database syntaxes and optional filters verified');

  // ── Phase 4: Real index.html Step 1 preview, custom edit override & lib/core.js parity ──
  console.log('\n[Phase 4] index.html Step 1 Advanced query UI, override & lib/core.js parity');
  const requestedUrls = [];
  const mockFetch = async (url) => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.includes('ebi.ac.uk/europepmc')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hitCount: 1,
          resultList: {
            result: [{
              pmid: '7000001',
              doi: '10.1000/ivf.ai.1',
              title: 'Artificial intelligence for predicting IVF live birth outcomes',
              authorString: 'Doe J',
              pubYear: '2025',
              journalInfo: { volume: '10', issue: '1', yearOfPublication: 2025, journal: { title: 'Human Reproduction', isoabbreviation: 'Hum Reprod' } },
              pubTypeList: { pubType: ['Journal Article'] },
              pageInfo: '1-10',
              abstractText: 'Machine learning predicted live birth in IVF cycles.'
            }]
          }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ message: { items: [] }, results: [], data: [], result: {} }) };
  };

  const { context, elements, pubTypeBoxes, humanBox } = await loadIndexWithQuery(mockFetch);
  assert.ok(elements.get('adv-query-epmc').value.includes('TITLE_ABS:"artificial intelligence"'), 'Step 1 initializes Europe PMC advanced query');
  assert.ok(elements.get('adv-query-pubmed').value.includes('[tiab]'), 'Step 1 initializes PubMed advanced query');
  assert.ok(elements.get('search-strategy-box').value.includes('Concept Blocks (3)'), 'Search strategy box populated');

  // Toggle optional filters and verify live refresh
  humanBox.checked = true;
  pubTypeBoxes[0].checked = true;
  context.refreshAdvancedQueryPreview();
  assert.ok(elements.get('adv-query-pubmed').value.includes('"humans"[MeSH Terms]'));

  // Edit Europe PMC query manually and ensure runPipeline sends the edited query
  const customEpmcQuery = '(TITLE_ABS:"artificial intelligence" AND TITLE_ABS:IVF)';
  elements.get('adv-query-epmc').value = customEpmcQuery;
  context.markQueryEdited(elements.get('adv-query-epmc'));

  // Run only Europe PMC to test custom query override cleanly
  vm.runInNewContext('STATE.selectedSources = ["epmc"];', context);
  await context.runPipeline();

  const epmcCall = requestedUrls.find(u => u.includes('ebi.ac.uk/europepmc'));
  assert.ok(epmcCall && decodeURIComponent(epmcCall).includes(customEpmcQuery), `Edited Europe PMC query must be sent verbatim, got: ${epmcCall}`);

  // Verify cleanQueryKeywords parity in both index.html and lib/core.js
  const cleanedCore = Core.cleanQueryKeywords(benchmark);
  const cleanedHtml = context.cleanQueryKeywords(benchmark);
  assert.ok(!/\b(current|ready)\b/i.test(cleanedCore), `lib/core.js cleanQueryKeywords must strip scaffolding, got: ${cleanedCore}`);
  assert.ok(!/\b(current|ready)\b/i.test(cleanedHtml), `index.html cleanQueryKeywords must strip scaffolding, got: ${cleanedHtml}`);
  console.log('  ✔ Step 1 Advanced query UI, filter updates, manual override, and lib/core.js parity verified');

  console.log('\n===============================================================');
  console.log(' ALL P04 QUERYPLAN & DATABASE SYNTAX TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P04 test failed:', err);
  process.exit(1);
});
