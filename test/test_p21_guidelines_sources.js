// test/test_p21_guidelines_sources.js
'use strict';
const assert = require('assert');
const configHandler = require('../api/config.js');
const glMod = require('../lib/guidelines.js');
const { loadAppSandbox } = require('./helpers/load_app');

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P21 GUIDELINES, CROSSREF FILTER & S2 GATING TESTS');
  console.log('===============================================================\n');

  // 1. /api/config s2Configured flag
  {
    const prevKey = process.env.S2_API_KEY;
    delete process.env.S2_API_KEY;
    assert.strictEqual(configHandler.isS2Configured(), false, 's2Configured must be false when S2_API_KEY is unset');
    process.env.S2_API_KEY = 'test-s2-key';
    assert.strictEqual(configHandler.isS2Configured(), true, 's2Configured must be true when S2_API_KEY is set');
    if (prevKey !== undefined) process.env.S2_API_KEY = prevKey;
    else delete process.env.S2_API_KEY;
    console.log('  ✔ /api/config s2Configured flag verified');
  }

  // 2. Guideline queries include ESHRE good practice / add-ons & HFEA add-ons
  {
    const pmQ = glMod.buildPubMedGuidelineQuery('IVF[tiab]');
    const epQ = glMod.buildEpmcGuidelineQuery('TITLE_ABS:IVF');
    assert.ok(pmQ.includes('ESHRE') && pmQ.includes('HFEA') && pmQ.includes('add-ons'), 'PubMed guideline query must include ESHRE & HFEA add-ons');
    assert.ok(epQ.includes('ESHRE') && epQ.includes('HFEA') && epQ.includes('add-ons'), 'EPMC guideline query must include ESHRE & HFEA add-ons');
    console.log('  ✔ ESHRE good practice / add-ons & HFEA add-ons query builders verified');
  }

  // 3. fetchGuidelines uses clinical domain only (not AI AND IVF) & surfaces TRIPOD+AI, PROBAST, CONSORT-AI
  {
    const seenUrls = [];
    const { ctx } = await loadAppSandbox({
      mockFetch: async (url) => {
        const u = String(url);
        seenUrls.push(u);
        if (u.includes('/api/pubmed') && u.includes('endpoint=esearch')) {
          return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: [] } }) };
        }
        if (u.includes('ebi.ac.uk/europepmc')) {
          return { ok: true, status: 200, json: async () => ({ hitCount: 0, resultList: { result: [] } }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    const glRes = await ctx.fetchGuidelines('Are current AI models ready to predict IVF outcomes?', 5, null, ['pubmed', 'epmc']);
    assert.ok(seenUrls.some(u => u.includes('/api/pubmed')), 'PubMed guideline search must run');
    for (const u of seenUrls) {
      assert.ok(!decodeURIComponent(u).includes('"artificial intelligence"'), `Guideline query must use clinical domain only, not AI AND IVF: ${u}`);
    }
    const rsTitles = (glRes.reportingStandards || []).map(r => r.title);
    assert.ok(rsTitles.some(t => t.includes('TRIPOD+AI')), 'Must surface TRIPOD+AI as cited reporting standard');
    assert.ok(rsTitles.some(t => t.includes('PROBAST')), 'Must surface PROBAST as cited reporting standard');
    assert.ok(rsTitles.some(t => t.includes('CONSORT-AI')), 'Must surface CONSORT-AI as cited reporting standard');
    console.log('  ✔ Clinical-domain-only guideline search + TRIPOD+AI / PROBAST / CONSORT-AI verified');
  }

  // 4. Crossref biomedical filter drops CS/engineering papers while keeping clinical papers
  {
    const { ctx } = await loadAppSandbox({
      mockFetch: async (url) => {
        const u = String(url);
        if (u === '/api/config') {
          return { ok: true, status: 200, json: async () => ({ contactEmail: '', s2Configured: false }) };
        }
        if (u.includes('api.crossref.org/works')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              message: {
                'total-results': 3,
                items: [
                  {
                    title: ['Artificial Intelligence for VLSI Reliability: A Comprehensive Review'],
                    'container-title': ['International Journal of Artificial Intelligence and Machine Learning'],
                    DOI: '10.51483/vlsi.1',
                    type: 'journal-article'
                  },
                  {
                    title: ['Intelligent decision-making of shield tunneling machine using deep reinforcement learning'],
                    'container-title': ['Engineering Applications of Artificial Intelligence'],
                    DOI: '10.1016/j.engappai.1',
                    type: 'journal-article'
                  },
                  {
                    title: ['Machine learning prediction of clinical pregnancy in IVF cycles'],
                    'container-title': ['Fertility and Sterility'],
                    DOI: '10.1016/j.fertnstert.2025.001',
                    type: 'journal-article'
                  }
                ]
              }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    const crRes = await ctx.fetchCrossref('AI IVF prediction', 10, 5, null, {});
    assert.strictEqual(crRes.results.length, 1, 'Crossref must drop non-biomedical CS/engineering records');
    assert.ok(crRes.results[0].title.includes('IVF cycles'));
    console.log('  ✔ Crossref biomedical filter excluded CS/engineering records');
  }

  // 5. Semantic Scholar: skipped when s2Configured=false, and does NOT retry on 429
  {
    let s2FetchCount = 0;
    const { ctx, elements } = await loadAppSandbox({
      mockFetch: async (url) => {
        const u = String(url);
        if (u === '/api/config') {
          return { ok: true, status: 200, json: async () => ({ s2Configured: false, scholarConfigured: false }) };
        }
        if (u.includes('/api/s2') || u.includes('semanticscholar.org')) {
          s2FetchCount++;
          return { ok: false, status: 429, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    await ctx.ensureAppConfigLoaded(true);
    const skipRes = await ctx.fetchSemanticScholar('AI IVF', 10, 5, null, '', {});
    assert.strictEqual(skipRes.skipped, true, 'S2 must skip when s2Configured=false');
    assert.strictEqual(s2FetchCount, 0, 'S2 must make 0 HTTP calls when s2Configured=false');
    assert.strictEqual(elements.get('checkbox-source-s2').disabled, true, 'S2 checkbox must be disabled when unconfigured');
    assert.strictEqual(elements.get('s2-source-status').textContent, 'Skipped (no key)');

    // When configured, 429 must fail fast with NO retry loop
    ctx.APP_CONFIG.s2Configured = true;
    let err429 = null;
    try {
      await ctx.fetchSemanticScholar('AI IVF', 10, 5, null, '', {});
    } catch (e) {
      err429 = e;
    }
    assert.ok(err429 && err429.status === 429, 'S2 must throw 429 immediately');
    assert.strictEqual(s2FetchCount, 1, `S2 must not retry on 429 (expected 1 call, got ${s2FetchCount})`);
    console.log('  ✔ Semantic Scholar skips when unconfigured and fails fast on 429 without retrying\n');
  }

  console.log('===============================================================');
  console.log(' ALL P21 GUIDELINES & SOURCE GATING TESTS PASSED ✔');
  console.log('===============================================================');
})();
