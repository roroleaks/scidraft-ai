// Regression tests for the three urgent audit fixes:
// (1) LLM rate-limit resilience & truthful failure, (2) guideline screening, (3) extraction fidelity & grounding.
const test = require('node:test');
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const generateHandler = require('../api/generate.js');

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk) { this._body = chunk || ''; },
    get json() { return JSON.parse(this._body || '{}'); }
  };
}

const req = body => ({ method: 'POST', headers: { origin: 'http://localhost:3000' }, body });
const env = { LLM_API_KEY: 'test-key' };

const extractions = [
  { refId: 1, citationLabel: 'Kaya Y (2026)', design: 'Retrospective cohort', n: 145, key_metric_with_ci: 'ROC-AUC 0.712; accuracy 65.2%' },
  { refId: 2, citationLabel: 'Huo WJ (2025)', design: 'Model development', key_metric_with_ci: 'R2 0.673-0.676 vs 0.587' }
];

test('verifier: numbers must appear in the cited row, not anywhere in search metadata', () => {
  const synthesis = {
    abstractObj: {},
    intro: 'Infertility affects an estimated 10-15% of reproductive-age couples worldwide [2].',
    results: 'The best model reached an ROC-AUC of 0.712 in 145 couples [1].',
    discussion: '',
    conclusion: ''
  };
  const g = generateHandler.verifySynthesisGrounding(synthesis, extractions, { included: 10, identified: 15 });
  assert.strictEqual(g.passed, false);
  assert.strictEqual(g.numericMismatches.length, 1, 'Only the epidemiology sentence must be flagged');
  assert.ok(/10-15%/.test(g.numericMismatches[0].sentence));
});

test('verifier: comma-grouped and trailing-zero numbers still match', () => {
  const g = generateHandler.verifySynthesisGrounding({
    abstractObj: {}, intro: '', discussion: '', conclusion: '',
    results: 'The cohort included 1,473 cycles with an AUC of 0.70 [1].'
  }, [{ refId: 1, n: '1473 cycles', key_metric_with_ci: 'AUC 0.7' }]);
  assert.strictEqual(g.numericMismatches.length, 0);
});

test('synthesize: a failed repair call keeps the first draft instead of returning 502', async () => {
  let calls = 0;
  const first = { title: 'T', abstractObj: {}, intro: 'Intro text here.', results: 'Accuracy was 99% in the cohort [1].', discussion: 'Discussion text here.', conclusion: 'Conclusion text here.' };
  const callLLM = async () => {
    calls++;
    if (calls === 1) return JSON.stringify(first);
    const err = new Error('LLM provider HTTP 429'); err.status = 429; err.providerStatus = 429; throw err;
  };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', extractions }), res, { env, callLLM });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.json.synthesis.title, 'T');
  assert.strictEqual(res.json.grounding.passed, false);
  assert.ok(/429/.test(res.json.regenerationError));
});

test('synthesize: uncited-only failures do not spend a second provider call', async () => {
  let calls = 0;
  const callLLM = async () => { calls++; return JSON.stringify({ title: 'T', abstractObj: {}, intro: 'Intro text here.', results: 'A retrospective cohort reported moderate discrimination.', discussion: 'Discussion text here.', conclusion: 'Conclusion text here.' }); };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', extractions }), res, { env, callLLM, requestBudgetMs: 20000 });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls, 1);
  assert.strictEqual(res.json.grounding.passed, false);
});

test('provider 429 is reported as 429 with retryAfterSec (not a generic 502)', async () => {
  const callLLM = async () => { const e = new Error('LLM provider HTTP 429'); e.status = 429; e.providerStatus = 429; e.retryAfterSec = 7; throw e; };
  const res = makeRes();
  await generateHandler(req({ mode: 'extract', papers: [{ title: 'x' }] }), res, { env, callLLM });
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.json.reason, 'provider_rate_limited');
  assert.strictEqual(res.json.retryAfterSec, 7);
  assert.strictEqual(res.headers['retry-after'], '7');
});

test('callLLMProvider retries a provider 429 honouring Retry-After, then succeeds', async () => {
  let n = 0;
  const waits = [];
  const fetchImpl = async () => {
    n++;
    if (n === 1) return { ok: false, status: 429, headers: { get: k => (k === 'retry-after' ? '2' : null) } };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
  };
  const out = await generateHandler.callLLMProvider('s', 'u', { env: { LLM_API_KEY: 'k', LLM_PROVIDER: 'openai_compatible' }, fetchImpl, sleep: async ms => { waits.push(ms); } });
  assert.strictEqual(out, '{"ok":true}');
  assert.strictEqual(n, 2);
  assert.ok(waits[0] >= 2000 && waits[0] <= 3000);
});

test('extraction helpers keep decimals intact and never treat the word "or" as an odds ratio', async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'generate.js')).href);
  const abs = 'OBJECTIVE: To predict pregnancy after fresh or frozen-thawed embryo transfer between 2023 and 2025. METHODS: Model performance was assessed using AUC. RESULTS: Based on the area under the ROC curve, the ExtraTrees model demonstrated optimal performance on the test set (AUC: 0.831, 95% CI 0.76-0.89). CONCLUSIONS: The model may support counselling but requires external validation.';
  const sents = mod.splitSentences(abs);
  assert.ok(sents.some(x => x.includes('AUC: 0.831')), 'Decimal must not split the sentence');
  const metric = mod.extractKeyMetricSentence(abs);
  assert.ok(metric.includes('0.831'), `metric sentence should carry the value, got: ${metric}`);
  assert.ok(!/frozen-thawed/.test(metric), 'The word "or" must not be read as an odds ratio');
  assert.strictEqual(mod.extractKeyMetricSentence('Patients receiving fresh or frozen embryo transfer were included between 2020 and 2024.'), '');

  const gen = new mod.PaperGenerator('AI in IVF', [{ title: 'T', authors: 'Xie J', year: 2026, abstract: abs }]);
  const verbatim = gen.extractVerbatimSentence(abs);
  assert.ok(verbatim.includes('0.831') || /external validation/.test(verbatim), `verbatim should be a findings sentence, got: ${verbatim}`);
  assert.ok(!/was assessed using/.test(verbatim));
});

test('compactAbstractForLLM keeps RESULTS and CONCLUSIONS when shortening', async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'generate.js')).href);
  const longMethods = 'METHODS: ' + 'Data were collected from many centres and processed carefully. '.repeat(40);
  const abs = 'BACKGROUND: Prediction is hard. ' + longMethods + 'RESULTS: The LGBM model achieved a test-set ROC-AUC of 0.712. CONCLUSIONS: These findings are exploratory.';
  const out = mod.compactAbstractForLLM(abs, 600);
  assert.ok(out.includes('0.712'));
  assert.ok(out.includes('exploratory'));
  assert.ok(out.length < abs.length);
});

test('synthesize: repair pass is skipped when the request deadline is too close (no 504)', async () => {
  let calls = 0;
  const callLLM = async () => { calls++; return JSON.stringify({ title: 'T', abstractObj: {}, intro: 'Intro text here.', results: 'Accuracy was 99% in the cohort [1].', discussion: 'Discussion text here.', conclusion: 'Conclusion text here.' }); };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', extractions }), res, { env, callLLM, requestBudgetMs: 10000 });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls, 1);
  assert.ok(/Skipped repair pass/.test(res.json.regenerationError));
});

test('verifier: a coincidental integer match no longer verifies a percentage claim', () => {
  const rows = [{ refId: 1, key_metric_with_ci: 'Pregnancy grading: Level IV (Total Score 15-16), 0.55; Level I (Total Score 4-10), 0.07' }];
  const g = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: 'Infertility affects an estimated 10–15% of couples worldwide [1].', results: '', discussion: '', conclusion: '' }, rows);
  assert.strictEqual(g.numericMismatches.length, 1);
});

test('verifier: proportion-to-percentage conversion is accepted', () => {
  const rows = [{ refId: 1, key_metric_with_ci: 'clinical pregnancy increased from 0.452 to 0.512' }];
  const g = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', results: 'Clinical pregnancy rose from 45.2% to 51.2% with decision support [1].', discussion: '', conclusion: '' }, rows);
  assert.strictEqual(g.numericMismatches.length, 0);
});

test('verifier: a figure attributed to the wrong metric is flagged', () => {
  const rows = [{ refId: 1, key_metric_with_ci: 'Random Forest achieved the highest accuracy (0.83), AUROC (0.95)' }];
  const ok = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', results: 'The Random Forest model reached an AUROC of 0.95 and accuracy of 0.83 [1].', discussion: '', conclusion: '' }, rows);
  assert.strictEqual(ok.numericMismatches.length, 0, JSON.stringify(ok.numericMismatches));
  const bad = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', results: 'The Random Forest model reached an accuracy of 0.95 in external validation [1].', discussion: '', conclusion: '' }, rows);
  assert.strictEqual(bad.numericMismatches.length, 1);
});

test('prompt: commentary is argument-led and forbids invented guideline claims when none were retrieved', () => {
  const { systemPrompt } = generateHandler.buildSynthesisPrompt('Are AI models ready?', 'commentary', [{ refId: 1 }], []);
  assert.ok(/not imitate IMRaD/i.test(systemPrompt));
  assert.ok(/No society guideline addressing this question was retrieved/.test(systemPrompt));
  assert.ok(/Do NOT include fixed template headings/.test(systemPrompt));
  assert.ok(/strongest contradictory/.test(systemPrompt));
});

test('query plan: free-text leftovers are optional and study-type concepts are not screen-required', () => {
  const Q = require('../lib/query.js');
  const plan = Q.buildQueryPlan('Artificial Intelligence in Assisted Reproduction: Are Current Prediction Models Ready for Clinical Decision-Making?');
  const leftover = plan.concepts.find(c => !c.fromPack);
  assert.ok(leftover && leftover.optional, 'decision-making must be optional');
  const pred = plan.concepts.find(c => /prediction/.test(c.id));
  assert.ok(pred && pred.screenOptional && !pred.optional, 'prediction stays in the query but is not screen-required');
  const pm = Q.renderPubMedQuery(plan, { yearRange: 5 });
  assert.ok(!/decision-making/i.test(pm), 'optional concept must not be ANDed into the PubMed query');
  assert.deepStrictEqual(Q.screeningConcepts(plan).map(c => c.id).sort(), ['ai_ml', 'reproductive_medicine'].sort());
});

test('pool selection: decisive designs are kept and guidelines are capped before screening', async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'parse', 'papers.js')).href);
  const mk = (i, extra = {}) => ({ title: `Paper ${i}`, pmid: String(1000 + i), source: 'pubmed', sources: ['PubMed'], year: 2025, citedBy: i, ...extra });
  const pool = [
    ...Array.from({ length: 40 }, (_, i) => mk(i)),
    ...Array.from({ length: 10 }, (_, i) => mk(100 + i, { isGuideline: true })),
    mk(200, { priorityDesign: true, citedBy: 0 })
  ];
  const { selected } = mod.balanceAndCapRatio(pool, 30, ['pubmed', 'epmc']);
  assert.ok(selected.some(p => p.pmid === '1200'), 'RCT/SR priority record must be selected');
  assert.ok(selected.filter(p => p.isGuideline).length <= 5, 'guidelines capped at 5');
});

test('verifier: space-grouped thousands match and uncited argument sentences are not flagged', () => {
  const rows = [{ refId: 1, design: 'Systematic review and meta-analysis', key_metric_with_ci: 'AUC 0.80 across 6,879 embryos' }];
  const g = generateHandler.verifySynthesisGrounding({
    abstractObj: {}, discussion: '', conclusion: '',
    intro: 'We contend that the evidence base, dominated by retrospective studies, does not yet justify routine use.',
    results: 'A meta-analysis reported an AUC of 0.80 across 6 879 embryos [1]. Only one randomized trial found no benefit over morphology.'
  }, rows);
  assert.strictEqual(g.numericMismatches.length, 0, JSON.stringify(g.numericMismatches));
  assert.deepStrictEqual(g.ungroundedSentences, ['Only one randomized trial found no benefit over morphology.']);
});

test('verifier: counts written as words are checked', () => {
  const rows = [{ refId: 1, design: 'Systematic review', key_metric_with_ci: '20 articles included; median accuracy 75.5%' }];
  const bad = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'A review of seven embryo-morphology studies found a median accuracy of 75.5% [1].' }, rows);
  assert.strictEqual(bad.numericMismatches.length, 1);
  const ok = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'A review of twenty studies found a median accuracy of 75.5% [1].' }, rows);
  assert.strictEqual(ok.numericMismatches.length, 0);
});

test('verifier: unsupported design/evaluative wording is flagged, hedged wording is not', () => {
  const rows = [{ refId: 1, design: 'Retrospective cohort', validation_type: 'Temporal validation', key_metric_with_ci: 'AUC 0.84' }];
  const g = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '',
    results: 'Prospective validation in a temporal cohort confirmed accurate discrimination [1]. These models should be prospectively and externally validated before use [1].' }, rows);
  assert.strictEqual(g.claimMismatches.length, 1);
  assert.deepStrictEqual(g.claimMismatches[0].terms.sort(), ['accurate', 'prospective']);
});

test('verifier: implausibly high metrics require an explicit caution', () => {
  const rows = [{ refId: 1, design: 'Retrospective cohort', key_metric_with_ci: 'XGBoost validated AUC of 0.999 (95% CI 0.999-1.000)' }];
  const bad = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'An XGBoost model reached an AUC of 0.999 for pregnancy prediction [1].' }, rows);
  assert.strictEqual(bad.plausibilityOmissions.length, 1);
  const ok = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'An XGBoost model reported an AUC of 0.999, a value that suggests overfitting or data leakage [1].' }, rows);
  assert.strictEqual(ok.plausibilityOmissions.length, 0);
  const rct = [{ refId: 1, design: 'Randomized controlled trial', key_metric_with_ci: 'accuracy 0.97' }];
  assert.strictEqual(generateHandler.plausibilityFlagForRow(rct[0]), '');
});

test('synthesize: short commentary gets one expansion pass that is kept only if it verifies', async () => {
  const short = { title: 'T', abstractObj: {}, intro: 'Short intro.', results: 'The best model reached an ROC-AUC of 0.712 in 145 couples [1].', discussion: 'Brief discussion.', conclusion: 'Not ready.' };
  const long = { ...short, discussion: Array.from({ length: 60 }, () => 'This argument interprets the same evidence in more depth without new facts.').join(' ') };
  let calls = 0;
  const callLLM = async () => { calls++; return JSON.stringify(calls === 1 ? short : long); };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', articleType: 'commentary', extractions }), res, { env, callLLM });
  assert.strictEqual(calls, 2);
  assert.strictEqual(res.json.expanded, true);
  assert.ok(res.json.bodyWords > 500);
});

test('verifier: SciDraft plausibility cautions must not be attributed to the study authors', () => {
  const rows = [{ refId: 1, design: 'Retrospective cohort', key_metric_with_ci: 'XGBoost validated AUC of 0.999', plausibility_flag: 'Very high performance (0.999): possible overfitting, data leakage or spectrum bias.' }];
  const bad = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'An XGBoost model reported an AUC of 0.999; the authors flagged possible overfitting or data leakage [1].' }, rows);
  assert.strictEqual(bad.claimMismatches.length, 1);
  const ok = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'An XGBoost model reported an AUC of 0.999, a value this high suggests possible overfitting or data leakage [1].' }, rows);
  assert.strictEqual(ok.claimMismatches.length, 0);
  assert.strictEqual(ok.plausibilityOmissions.length, 0);
});

test('verifier: "non-randomised" is not read as a claim of randomization', () => {
  const rows = [{ refId: 1, design: 'Observational study', key_metric_with_ci: 'clinical pregnancy increased from 0.452 to 0.512 (p < 0.001)' }];
  const g = generateHandler.verifySynthesisGrounding({ abstractObj: {}, intro: '', discussion: '', conclusion: '', results: 'An observational study reported that pregnancy rose from 0.452 to 0.512 (p < 0.001), despite its non‑randomised design [1].' }, rows);
  assert.strictEqual(g.claimMismatches.length, 0, JSON.stringify(g.claimMismatches));
});

test('expand mode: returns the longer draft only when it verifies no worse', async () => {
  const short = { title: 'T', abstractObj: {}, intro: 'Short intro.', results: 'The best model reached an ROC-AUC of 0.712 in 145 couples [1].', discussion: 'Brief discussion.', conclusion: 'Not ready.' };
  const long = { ...short, discussion: Array.from({ length: 160 }, () => 'This argument interprets the same evidence in more depth without new facts.').join(' ') };
  const res = makeRes();
  await generateHandler(req({ mode: 'expand', topic: 'AI in IVF', articleType: 'commentary', extractions, synthesis: short }), res, { env, callLLM: async () => JSON.stringify(long) });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.json.expanded, true);
  assert.ok(res.json.bodyWords >= 950);
  const bad = { ...long, results: 'The model reached an AUC of 0.99 in 145 couples [1].' };
  const res2 = makeRes();
  await generateHandler(req({ mode: 'expand', topic: 'AI in IVF', articleType: 'commentary', extractions, synthesis: short }), res2, { env, callLLM: async () => JSON.stringify({ ...bad, intro: 'Accuracy was 99% [2].' }) });
  assert.strictEqual(res2.json.expanded, false);
  assert.strictEqual(res2.json.synthesis.title, 'T');
});

test('synthesize: a repair pass that drops body sections never replaces the complete draft', async () => {
  const full = { title: 'Full', abstractObj: {}, intro: 'Intro text here.', results: 'Accuracy was 99% in the cohort [1].', discussion: 'Discussion text here.', conclusion: 'Conclusion text here.' };
  const truncated = { title: 'Truncated', thesis: 't', abstractObj: { background: 'b' } };
  let calls = 0;
  const callLLM = async () => { calls++; return JSON.stringify(calls === 1 ? full : truncated); };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', articleType: 'narrative', extractions }), res, { env, callLLM });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.json.synthesis.title, 'Full');
});

test('synthesize: an incomplete first draft is retried, then reported as invalid output', async () => {
  const truncated = { title: 'Truncated', abstractObj: {} };
  const res = makeRes();
  await generateHandler(req({ mode: 'synthesize', topic: 'AI in IVF', extractions }), res, { env, callLLM: async () => JSON.stringify(truncated) });
  assert.strictEqual(res.statusCode, 502);
  assert.strictEqual(res.json.reason, 'invalid_model_output');
});

test('expand mode: unverified sentences added by the expansion are dropped and the longer draft is kept', async () => {
  const short = { title: 'T', abstractObj: {}, intro: 'Short intro.', results: 'The best model reached an ROC-AUC of 0.712 in 145 couples [1].', discussion: 'Brief discussion.', conclusion: 'Not ready.' };
  const filler = Array.from({ length: 160 }, () => 'This argument interprets the same evidence in more depth without new facts.').join(' ');
  const long = { ...short, discussion: filler + ' One model reached 99% accuracy in a cohort [1]. Another reached an AUC of 0.98 [2].' };
  const res = makeRes();
  await generateHandler(req({ mode: 'expand', topic: 'AI in IVF', articleType: 'commentary', extractions, synthesis: short }), res, { env, callLLM: async () => JSON.stringify(long) });
  assert.strictEqual(res.json.expanded, true);
  assert.ok(!/99% accuracy|0\.98/.test(res.json.synthesis.discussion), 'new unverified claims must be removed');
  assert.ok(res.json.bodyWords >= 950);
});
