const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const generateHandler = require('../api/generate.js');
const configHandler = require('../api/config.js');
const serverHandler = require('../server.js');

const ROOT = path.join(__dirname, '..');

function makeRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) { if (chunk) body += chunk; this._body = body; },
    get json() { return JSON.parse(this._body || '{}'); }
  };
}

function createDomShim() {
  const elements = new Map();
  function makeEl(id, opts = {}) {
    if (elements.has(id)) return elements.get(id);
    const classes = new Set(opts.classes || []);
    const el = {
      id,
      value: opts.value !== undefined ? opts.value : '',
      checked: Boolean(opts.checked),
      disabled: Boolean(opts.disabled),
      innerHTML: '',
      textContent: '',
      title: '',
      open: false,
      style: {},
      children: [],
      listeners: {},
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c); else classes.add(c);
          } else if (force) classes.add(c); else classes.delete(c);
        },
        contains(c) { return classes.has(c); }
      },
      set className(val) {
        classes.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      },
      get className() { return Array.from(classes).join(' '); },
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
      removeEventListener() {},
      focus() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild(c) { this.children.push(c); return c; }
    };
    elements.set(id, el);
    return el;
  }

  ['topic-input', 'page-size', 'start-btn', 'draft-title-label', 'review-banner-title', 'review-banner-sub', 'review-engine-report', 'paper-preview', 'refs-list', 'rel-table', 'step4-alert'].forEach(id => makeEl(id));
  const document = {
    getElementById(id) { return makeEl(id); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl(`__anon_${tag}_${Math.random()}`); }
  };
  return { document, elements };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function loadIndexHtmlSandbox(mockFetch) {
  const { ctx, elements, html, getState, setState } = await loadAppSandbox({ mockFetch });
  return { context: ctx, elements, html, getState, setState };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P11 GROUNDED GENERATION & EXTRACTION TESTS');
  console.log('===============================================================\n');

  // ── Phase 1: Forbidden hard-coded evaluative sentences removed ──
  console.log('[Phase 1] Zero hard-coded evaluative filler sentences in index.html');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const forbiddenProse = [
    'substantive physiological and clinical effects',
    'Interventional studies demonstrated consistent treatment effects',
    'scientifically significant therapeutic area',
    'clarified key therapeutic targets',
    'An AI-Assisted Literature Review Draft of Current Evidence, Mechanistic Insights, and Emerging Perspectives'
  ];
  for (const phrase of forbiddenProse) {
    assert.ok(!html.includes(phrase), `index.html must not contain hard-coded phrase: "${phrase}"`);
  }
  console.log('  ✔ All hard-coded evaluative filler sentences removed');

  // ── Phase 2: api/generate.js origin allowlist, 503 when unconfigured, /api/config flag, server routing ──
  console.log('\n[Phase 2] api/generate.js security, no-key 503 & grounding verification');
  {
    const res403 = makeRes();
    await generateHandler({ method: 'POST', headers: { origin: 'https://evil.example.com' }, body: {} }, res403, { env: { LLM_API_KEY: 'test' } });
    assert.strictEqual(res403.statusCode, 403);

    const res503 = makeRes();
    await generateHandler({ method: 'POST', headers: { origin: 'http://localhost:3000' }, body: { mode: 'extract', papers: [{ title: 'Test' }] } }, res503, { env: {} });
    assert.strictEqual(res503.statusCode, 503);
    assert.strictEqual(res503.json.configured, false);

    const cfgRes = makeRes();
    const prevKey = process.env.LLM_API_KEY;
    delete process.env.LLM_API_KEY;
    await configHandler({ method: 'GET', headers: {} }, cfgRes);
    assert.strictEqual(cfgRes.json.llmConfigured, false);
    if (prevKey !== undefined) process.env.LLM_API_KEY = prevKey;

    assert.ok(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').includes('/api/generate'));
  }

  // Test verifySynthesisGrounding catches nonexistent citation IDs & unverified numbers + triggers regeneration
  {
    const extractions = [
      { refId: 1, design: 'Retrospective Cohort Study', n: '1473 cycles', key_metric_with_ci: 'AUC 0.68-0.71', authors_conclusion: 'Not fit for autonomous decision support.', verbatim_supporting_sentence: 'LLMs achieved AUC 0.68-0.71 across 1,473 IVF cycles.' },
      { refId: 2, design: 'Diagnostic Accuracy Study', n: '200 cases', key_metric_with_ci: '15-18.5% hallucination', authors_conclusion: 'Hallucination rates limit clinical readiness.', verbatim_supporting_sentence: 'Clinical hallucination rates ranged from 15% to 18.5%.' }
    ];

    const badSynthesis = {
      title: 'Ungrounded Draft',
      abstractObj: { background: 'Bg.', results: 'LLMs reached AUC 0.99 [99].', conclusion: 'Ready [1].' },
      intro: 'AI in IVF is studied [1].',
      results: 'LLMs achieved AUC 0.68-0.71 [1], while hallucination was 15-18.5% [2].',
      discussion: 'Another study showed 88.4% cure [1].',
      conclusion: 'Not ready [1,2].'
    };
    const badCheck = generateHandler.verifySynthesisGrounding(badSynthesis, extractions);
    assert.strictEqual(badCheck.passed, false);
    assert.ok(badCheck.invalidCitations.length >= 1, 'Must flag invalid citation [99]');
    assert.ok(badCheck.numericMismatches.length >= 1, 'Must flag unverified numeric claim 88.4%');

    // Handler regenerates once when grounding fails
    let callCount = 0;
    const mockCallLLM = async () => {
      callCount++;
      if (callCount === 1) return JSON.stringify(badSynthesis);
      return JSON.stringify({
        title: 'Current AI models are not yet ready for autonomous IVF clinical decision-making',
        thesis: 'Despite promising retrospective metrics, moderate discrimination, hallucinations, and mixed RCT evidence preclude autonomous deployment.',
        abstractObj: {
          background: 'Large language and machine learning models are being tested for IVF decision support [1,2].',
          objective: 'To evaluate clinical readiness for IVF outcome prediction.',
          results: 'Across 1,473 cycles, LLM pregnancy prediction achieved AUC 0.68-0.71 [1], while clinical hallucination rates were 15-18.5% [2].',
          conclusion: 'Current models are not yet ready for autonomous clinical decision support [1,2].'
        },
        intro: 'Evaluating whether AI models can predict IVF outcomes requires balancing discrimination with safety [1,2].',
        results: 'Dinç et al. reported AUC 0.68-0.71 across 1,473 cycles [1]. However, Liu et al. observed 15-18.5% hallucination rates [2].',
        discussion: 'Methodological limitations include lack of external validation and PROBAST risk of bias [1,2].',
        conclusion: 'Current AI models are not ready for unsupervised IVF decision support [1,2].'
      });
    };

    const res200 = makeRes();
    await generateHandler({
      method: 'POST',
      headers: { origin: 'http://localhost:3000' },
      body: { mode: 'synthesize', topic: 'Are current AI models ready to predict IVF outcomes?', articleType: 'commentary', extractions }
    }, res200, { env: { LLM_API_KEY: 'test-key' }, callLLM: mockCallLLM });

    assert.strictEqual(res200.statusCode, 200);
    assert.strictEqual(callCount, 2, 'Must regenerate once after grounding failure');
    assert.strictEqual(res200.json.regenerated, true);
    assert.strictEqual(res200.json.grounding.passed, true);
    console.log('  ✔ Post-check caught invalid citation + unverified number and regenerated cleanly');
  }

  // ── Phase 3: No-key mode (Evidence Table + Outline only), Year Range, OA & MeSH Keywords ──
  console.log('\n[Phase 3] No-key Evidence Table + Outline, exact Year Range, OA count & MeSH Keywords');
  {
    const sb = await loadIndexHtmlSandbox(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const papers2025_2026 = [
      {
        title: 'LLM IVF outcome prediction',
        authors: 'Dinç C',
        year: 2026,
        journal: 'J Assist Reprod Genet',
        volume: '43',
        pages: '731-739',
        pmid: '41513919',
        pmcid: 'PMC123456',
        isOpenAccess: false, // PMC free text != OA license
        abstract: 'RESULTS: Across 1,473 cycles, AUC was 0.68-0.71 for predicting live birth.',
        meshTerms: ['Fertilization in Vitro', 'Artificial Intelligence', 'Pregnancy Outcome', 'Humans']
      },
      {
        title: 'AI embryo selection validation',
        authors: 'Smith A',
        year: 2025,
        journal: 'Hum Reprod',
        volume: '40',
        pages: '100-110',
        pmid: '42000001',
        isOpenAccess: true,
        abstract: 'CONCLUSIONS: External validation demonstrated moderate calibration.',
        meshTerms: ['Fertilization in Vitro', 'Blastocyst', 'Deep Learning', 'Embryo Transfer']
      }
    ];

    sb.context.APP_CONFIG.llmConfigured = false;
    sb.setState({
      topic: 'Are current AI models ready to predict IVF outcomes?',
      selectedSources: ['pubmed'],
      papers: papers2025_2026,
      validations: [{ valid: true }, { valid: true }],
      prismaCounts: { identified: 25, deduplicated: 12, excludedByScreening: 10, included: 2 }
    });

    assert.strictEqual(sb.context.getDefaultArticleType('Are current AI models ready to predict IVF outcomes?'), 'commentary');
    sb.context.goToStep4();
    const st = sb.getState();

    assert.strictEqual(st.paper.isOutlineOnly, true, 'No-key mode must produce outline + evidence table only');
    assert.strictEqual(st.paper.articleType, 'commentary');
    assert.ok(st.paper.methods.includes('2025–2026'), `Year range must be exact 2025–2026, got: ${st.paper.methods}`);
    assert.ok(!st.paper.methods.includes('2000–') && !st.paper.methods.includes('2010–'), 'Must never invent 2000/2010 year floor');
    assert.ok(st.paper.methods.includes('1 of 2 records (50%)'), `OA count must NOT inflate pmcid-only records as OA: ${st.paper.methods}`);
    assert.ok(st.paper.keywords.length <= 6 && !st.paper.keywords.includes('are') && !st.paper.keywords.includes('current'), `Keywords must be MeSH-based max 6, got: ${st.paper.keywords}`);
    assert.ok(sb.elements.get('paper-preview').innerHTML.includes('Evidence Table &amp; Structured Outline Only'), 'Preview must clearly label no-key outline mode');
    assert.ok(sb.elements.get('paper-preview').innerHTML.includes('Evidence Extraction Table'), 'Preview must render extraction table');
    console.log('  ✔ No-key mode, exact 2025–2026 year bounds, 50% OA (no pmcid inflation), and MeSH keywords verified');
  }

  // ── Phase 4: LLM mode end-to-end via mocked /api/generate ──
  console.log('\n[Phase 4] End-to-end LLM Commentary synthesis via goToStep4()');
  {
    const mockFetch = async (url, opts) => {
      const u = String(url);
      if (u === '/api/generate') {
        const body = JSON.parse(opts.body);
        if (body.mode === 'extract') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              extractions: [
                {
                  refId: 1,
                  design: 'Retrospective Cohort Study',
                  population_setting: '1,473 IVF cycles',
                  n: '1473',
                  model_type: 'LLM',
                  validation_type: 'Internal',
                  outcome: 'Live birth',
                  key_metric_with_ci: 'AUC 0.68-0.71',
                  risk_of_bias_notes: 'Single-center retrospective',
                  authors_conclusion: 'Not fit for autonomous decision support.',
                  verbatim_supporting_sentence: 'LLM pregnancy AUC was 0.68-0.71 across 1,473 cycles.'
                },
                {
                  refId: 2,
                  design: 'Diagnostic Accuracy Study',
                  population_setting: 'Clinical prompts',
                  n: '200',
                  model_type: 'LLM',
                  validation_type: 'External',
                  outcome: 'Factual accuracy',
                  key_metric_with_ci: '15-18.5% hallucination',
                  risk_of_bias_notes: 'Prompt sensitivity',
                  authors_conclusion: 'Hallucinations limit clinical use.',
                  verbatim_supporting_sentence: 'Hallucination rates ranged between 15% and 18.5%.'
                }
              ]
            })
          };
        }
        if (body.mode === 'synthesize') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              synthesis: {
                title: 'Current AI models are not yet ready for autonomous IVF outcome prediction',
                thesis: 'Moderate discrimination and hallucination risks preclude unsupervised clinical deployment.',
                abstractObj: {
                  background: 'AI tools are increasingly tested for IVF outcome prediction [1,2].',
                  objective: 'Assess clinical readiness.',
                  results: 'LLM pregnancy prediction achieved AUC 0.68-0.71 [1], with 15-18.5% hallucination [2].',
                  conclusion: 'Models are not ready for autonomous clinical decision support [1,2].'
                },
                intro: 'Whether AI models are ready to predict IVF outcomes remains unresolved [1,2].',
                results: 'Dinç et al. reported AUC 0.68-0.71 across 1,473 cycles [1]. Liu et al. documented 15-18.5% hallucination [2].',
                discussion: 'External validation, calibration, and PROBAST appraisal remain limited [1,2].',
                conclusion: 'Current AI models are not ready for autonomous IVF clinical decision support [1,2].'
              },
              grounding: { passed: true, groundedCount: 6, totalCount: 6, invalidCitations: [], numericMismatches: [], ungroundedSentences: [] }
            })
          };
        }
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const sb = await loadIndexHtmlSandbox(mockFetch);
    sb.context.APP_CONFIG.llmConfigured = true;
    sb.setState({
      topic: 'Are current AI models ready to predict IVF outcomes?',
      selectedSources: ['pubmed'],
      papers: [
        { title: 'LLM IVF', authors: 'Dinç C', year: 2026, journal: 'J Assist Reprod Genet', volume: '43', pages: '731-739', pmid: '41513919', meshTerms: ['Fertilization in Vitro'] },
        { title: 'LLM Hallucination', authors: 'Liu Y', year: 2026, journal: 'Hum Reprod', volume: '41', pages: '10-20', pmid: '42000002', meshTerms: ['Artificial Intelligence'] }
      ],
      validations: [{ valid: true }, { valid: true }]
    });

    await sb.context.goToStep4();
    const st = sb.getState();
    assert.strictEqual(st.paper.isOutlineOnly, false);
    assert.strictEqual(st.paper.title, 'Current AI models are not yet ready for autonomous IVF outcome prediction');
    assert.strictEqual(st.paper.isFullyGrounded, true, 'All references must be cited with zero uncited claims');
    assert.strictEqual(st.auditResult.findings[5].status, 'PASS', 'P10 Claim Grounding check must PASS when grounding.passed is true');
    console.log('  ✔ End-to-end LLM extraction + grounded commentary synthesis + P10 grounding check verified\n');
  }

  console.log('===============================================================');
  console.log(' ALL P11 GROUNDED GENERATION & EXTRACTION TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P11 test failed:', err);
  process.exit(1);
});
