const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'benchmark_30.json');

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

  ['topic-input', 'page-size', 'start-btn', 'review-banner-title', 'review-banner-sub', 'review-engine-report'].forEach(id => makeEl(id));
  const document = {
    getElementById(id) { return makeEl(id); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl(`__anon_${tag}_${Math.random()}`); }
  };
  return { document, elements };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function loadIndexHtmlSandbox() {
  const { ctx, elements, html, getState, setState } = await loadAppSandbox();
  return { context: ctx, elements, html, getState, setState };
}

function makeCleanPaper(idx = 1) {
  return {
    title: `Deep learning model predicting IVF live birth outcomes cohort ${idx}`,
    abstract: 'Machine learning applied to IVF embryos to predict clinical pregnancy.',
    authors: 'Dinç E',
    year: 2026,
    journal: 'J Assist Reprod Genet',
    volume: '43',
    issue: '3',
    pages: '731-739',
    pmid: `4151391${idx}`,
    doi: `10.1007/s10815-026-000${idx}`,
    pubTypes: ['Journal Article'],
    meshTerms: ['In Vitro Fertilization', 'Artificial Intelligence']
  };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P10 DRAFT QUALITY CHECKS TESTS');
  console.log('===============================================================\n');

  const { context, elements, html, setState } = await loadIndexHtmlSandbox();
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  // ── Phase 1: Forbidden certification strings removed ──
  console.log('[Phase 1] Zero "Publication-Ready", "Certified", "Publication-grade" in UI, exports & README');
  const forbidden = /(publication-ready|publication-grade|certified)/i;
  assert.ok(!forbidden.test(readme), 'README.md must not contain Publication-Ready, Certified, or Publication-grade');
  assert.ok(!forbidden.test(html), 'index.html must not contain Publication-Ready, Certified, or Publication-grade');
  assert.ok(html.includes('Draft quality checks'), 'index.html must rename panel to "Draft quality checks"');
  console.log('  ✔ Zero certification wording in index.html & README.md');

  // ── Phase 2: Benchmark_30 fails Relevance Check ──
  console.log('\n[Phase 2] benchmark_30.json triggers Relevance FAIL');
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  const mockManuscript = {
    title: 'Review',
    results: 'AI models predicted IVF outcomes in retrospective cohorts [1]. Other studies evaluated blastocyst ploidy [2].',
    discussion: 'Evidence remains heterogeneous across clinical cohorts [1,2].',
    references: fixture.papers.map((p, i) => ({ num: i + 1, text: `${i + 1}. ${p.title}` }))
  };
  setState({ guidelineRecords: [{ title: 'ESHRE AI Guideline', year: 2024 }], validations: [] });
  const benchAudit = context.PaperReviewEngine.audit(mockManuscript, fixture.papers, fixture.topic);
  const relCheck = benchAudit.findings.find(f => f.name === 'Relevance & Concept Coverage');
  assert.ok(relCheck, 'Relevance & Concept Coverage check must exist');
  assert.strictEqual(relCheck.status, 'FAIL', `Expected Relevance check to FAIL on benchmark_30, got ${relCheck.status}`);
  assert.ok(benchAudit.badgeText.includes('of 6 checks passed'), `Unexpected badgeText: ${benchAudit.badgeText}`);
  assert.ok(benchAudit.badgeText.includes('review required'), `Expected "review required" in badgeText, got ${benchAudit.badgeText}`);

  context.renderReviewTab(benchAudit);
  const bTitle = elements.get('review-banner-title').innerHTML;
  const repHtml = elements.get('review-engine-report').innerHTML;
  assert.ok(bTitle.includes('Draft quality checks'), 'Banner title must say Draft quality checks');
  assert.ok(repHtml.includes('Draft quality checks'), 'Report panel must say Draft quality checks');
  assert.ok(!forbidden.test(bTitle) && !forbidden.test(repHtml), 'Rendered review report must contain zero certification terms');
  console.log(`  ✔ benchmark_30 audit: "${benchAudit.badgeText}" (Relevance: ${relCheck.badge})`);

  // ── Phase 3: Every check can FAIL with a reason ──
  console.log('\n[Phase 3] Every individual check can FAIL with an explicit reason');
  const cleanPapers = [makeCleanPaper(1), makeCleanPaper(2)];
  const cleanPaper = {
    title: 'Clean synthesis',
    results: 'Deep learning predicted live birth in 1,473 IVF cycles [1]. External validation confirmed calibration [2].',
    discussion: 'Multicenter prospective validation is required prior to routine adoption [1,2].',
    references: cleanPapers.map((p, i) => ({ num: i + 1, text: `${i + 1}. ${p.title}` }))
  };
  const topic = 'Are current AI models ready to predict IVF outcomes?';
  const cleanAudit = context.PaperReviewEngine.audit(cleanPaper, cleanPapers, topic, { validations: [{ valid: true }, { valid: true }] });
  assert.strictEqual(cleanAudit.passCount, 6, `Expected clean 2-paper set to pass 6/6, got ${cleanAudit.passCount}/6: ${JSON.stringify(cleanAudit.findings.filter(f => f.status !== 'PASS'))}`);

  // 3b. Evidence mix FAIL (< 30% primary for clinical-readiness question)
  const reviewOnlyPapers = [
    { ...makeCleanPaper(1), pubTypes: ['Journal Article', 'Review'], title: 'AI in IVF outcomes prediction: a narrative review' },
    { ...makeCleanPaper(2), pubTypes: ['Journal Article', 'Review'], title: 'Machine learning predicting IVF success: review' },
    { ...makeCleanPaper(3), pubTypes: ['Journal Article', 'Review'], title: 'Deep learning IVF prediction: review' },
    makeCleanPaper(4) // 25% primary (< 30%)
  ];
  const mixAudit = context.PaperReviewEngine.audit(cleanPaper, reviewOnlyPapers, topic);
  assert.strictEqual(mixAudit.findings[1].status, 'FAIL', 'Evidence Mix must FAIL when < 30% primary');
  assert.ok(mixAudit.findings[1].detail.includes('guideline'), 'Evidence Mix detail must report guideline count');

  // 3c. Identifier integrity FAIL (missing PMID and DOI)
  const noIdPapers = [makeCleanPaper(1), { ...makeCleanPaper(2), pmid: '', doi: '' }];
  const idAudit = context.PaperReviewEngine.audit(cleanPaper, noIdPapers, topic);
  assert.strictEqual(idAudit.findings[2].status, 'FAIL', 'Identifier Integrity must FAIL when a reference lacks both PMID and DOI');

  // 3d. Bibliographic completeness FAIL (missing volume or pages)
  const noBibPapers = [makeCleanPaper(1), { ...makeCleanPaper(2), volume: '', pages: '' }];
  const bibAudit = context.PaperReviewEngine.audit(cleanPaper, noBibPapers, topic);
  assert.strictEqual(bibAudit.findings[3].status, 'FAIL', 'Bibliographic Completeness must FAIL when volume/pages are missing');

  // 3e. Retractions / expressions of concern FAIL
  const retPapers = [makeCleanPaper(1), { ...makeCleanPaper(2), hasExpressionOfConcern: true }];
  const retAudit = context.PaperReviewEngine.audit(cleanPaper, retPapers, topic);
  assert.strictEqual(retAudit.findings[4].status, 'FAIL', 'Retractions & Expressions of Concern must FAIL when flagged');

  // 3f. Claim grounding FAIL (< 80% cited sentences)
  const ungroundedPaper = {
    title: 'Ungrounded synthesis',
    results: 'AI models have been proposed for IVF embryo grading. Accuracy varies widely across clinics. External validation is often missing.',
    discussion: 'More prospective trials are needed before clinical deployment [1].',
    references: cleanPapers.map((p, i) => ({ num: i + 1, text: `${i + 1}. ${p.title}` }))
  };
  const groundAudit = context.PaperReviewEngine.audit(ungroundedPaper, cleanPapers, topic);
  assert.strictEqual(groundAudit.findings[5].status, 'FAIL', 'Claim Grounding must FAIL when < 80% sentences are cited');
  console.log('  ✔ All 6 checks independently fail with explicit reasons when criteria are unmet\n');

  console.log('===============================================================');
  console.log(' ALL P10 DRAFT QUALITY CHECKS TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P10 test failed:', err);
  process.exit(1);
});
