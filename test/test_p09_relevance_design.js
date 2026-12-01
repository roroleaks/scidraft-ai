const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const core = require('../lib/core.js');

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

  makeEl('topic-input', { value: 'Are current AI models ready to predict IVF outcomes?' });
  makeEl('page-size', { value: '30' });
  makeEl('start-btn');
  makeEl('step1-alert-box', { classes: ['hidden'] });
  makeEl('step2-error-box', { classes: ['hidden'] });
  makeEl('proc-cancel-wrapper');
  makeEl('proc-anim');
  makeEl('proc-msg');
  makeEl('proc-sub');
  makeEl('prog-bar');
  makeEl('step3-remove-notice', { classes: ['hidden'] });
  makeEl('step3-source-banner', { classes: ['hidden'] });
  makeEl('step3-prisma-banner', { classes: ['hidden'] });
  makeEl('step3-screening-drawer', { classes: ['hidden'] });
  makeEl('step3-guidelines-panel', { classes: ['hidden'] });
  makeEl('partial-validation-alert', { classes: ['hidden'] });
  makeEl('banner-count');
  makeEl('summary-stats');
  makeEl('paper-cards');
  makeEl('count-filter-all');
  makeEl('count-filter-inc');
  makeEl('count-filter-exc');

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
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({ mockFetch });
  getEl('topic-input').value = 'Are current AI models ready to predict IVF outcomes?';
  getEl('page-size').value = '30';
  setState({ topic: 'Are current AI models ready to predict IVF outcomes?' });
  return { context: ctx, elements, getState, setState };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P09 RELEVANCE, DESIGN & SCREENING GOLDEN BENCHMARK');
  console.log('===============================================================\n');

  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  assert.strictEqual(fixture.papers.length, 30, 'benchmark_30.json must contain 30 papers');
  const topic = fixture.topic;

  const { context, elements, getState } = await loadIndexHtmlSandbox(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => ''
  }));

  // ── Phase 1: Golden 30-paper relevance & design parity (core.js & index.html) ──
  console.log('[Phase 1] Golden 30-paper Relevance & Study Design Accuracy');
  let designMatches = 0;
  for (const paper of fixture.papers) {
    const uiRel = context.scoreHeuristicRelevance(paper, topic);

    if (paper.grade === 'A' || paper.grade === 'B') {
      assert.ok(
        uiRel.score >= 60,
        `Grade ${paper.grade} paper [${paper.pmid}] "${paper.title}" must score >= 60, got ${uiRel.score}`
      );
    }
    if (paper.grade === 'E') {
      assert.ok(
        uiRel.score <= 35,
        `Grade E off-topic paper [${paper.pmid}] "${paper.title}" must score <= 35, got ${uiRel.score}`
      );
    }

    const coreDesign = core.classifyStudyDesign(paper);
    const uiDesign = context.classifyStudyDesign(paper);
    assert.strictEqual(coreDesign.name, uiDesign.name, `Design parity mismatch for PMID ${paper.pmid}`);
    if (paper.expectedDesignAny.includes(coreDesign.name)) {
      designMatches++;
    }
  }

  const designAcc = designMatches / fixture.papers.length;
  console.log(`  Design accuracy vs PubMed pubTypes/true designs: ${designMatches}/30 (${Math.round(designAcc * 100)}%)`);
  assert.ok(designAcc >= 0.90, `Design accuracy must be >= 90%, got ${Math.round(designAcc * 100)}%`);

  // Specific Dinç 2026 (PMID 41513919) check
  const dinc = fixture.papers.find(p => p.pmid === '41513919');
  const dincRel = core.scoreHeuristicRelevance(dinc, topic);
  const dincDesign = core.classifyStudyDesign(dinc);
  const dincTier = core.getCEBMTier(dincDesign.name);
  assert.ok(dincRel.score >= 60, `Dinç 2026 must score >= 60, got ${dincRel.score}`);
  assert.notStrictEqual(dincDesign.name, 'In Vitro Study', 'Dinç 2026 must NOT be In Vitro Study');
  assert.ok(dincTier.level !== 5, `Dinç 2026 must NOT be Level 5, got Level ${dincTier.level}`);
  console.log(`  ✔ Dinç 2026 (41513919): score=${dincRel.score}%, design="${dincDesign.name}", ${dincTier.tier} (${dincTier.questionType})`);

  // ── Phase 2: Negated Review, Background RCT & Diagnostic/Prognostic OCEBM Tiers ──
  console.log('\n[Phase 2] Negated Review, Background RCT & OCEBM 2011 Question-Type Levels');
  const kosinska = {
    title: 'Artificial intelligence in reproductive medicine: a narrative overview',
    abstract: 'This article is not a systematic review and does not perform a meta-analysis. Previous RCTs and cohort studies are summarized.',
    pubTypes: ['Journal Article', 'Review'],
    meshTerms: []
  };
  const kosDesign = core.classifyStudyDesign(kosinska);
  assert.strictEqual(kosDesign.name, 'Narrative Review', `Expected Narrative Review for non-systematic review, got ${kosDesign.name}`);
  assert.strictEqual(context.classifyStudyDesign(kosinska).name, 'Narrative Review');

  const yuyingReview = {
    title: 'Ovarian stimulation strategies in IVF: clinical review',
    abstract: 'Several randomized controlled trials have evaluated GnRH antagonists in ovarian stimulation.',
    pubTypes: ['Journal Article', 'Review'],
    meshTerms: []
  };
  assert.strictEqual(core.classifyStudyDesign(yuyingReview).name, 'Narrative Review');

  assert.strictEqual(core.getCEBMTier('Diagnostic Accuracy Study').level, 2);
  assert.strictEqual(core.getCEBMTier('Diagnostic Accuracy Study').questionType, 'Diagnosis');
  assert.strictEqual(core.getCEBMTier('Prediction Model Study').level, 2);
  assert.strictEqual(core.getCEBMTier('Prediction Model Study').questionType, 'Prognosis');
  assert.strictEqual(core.getCEBMTier('Randomized Controlled Trial').level, 2);
  assert.strictEqual(core.getCEBMTier('Randomized Controlled Trial').questionType, 'Therapy');
  assert.strictEqual(core.getCEBMTier('Retrospective Cohort Study').level, 3);
  assert.strictEqual(core.getCEBMTier('Guideline / Consensus').level, null);
  console.log('  ✔ Negated/background cues ignored; OCEBM 2011 Diagnosis/Prognosis/Therapy levels verified');

  // ── Phase 3: Badge Threshold Accuracy & Recency Tie-Breaker Cap ──
  console.log('\n[Phase 3] Badge Threshold Accuracy & Recency Cap');
  const lowTitlePaper = {
    title: 'Artificial intelligence in clinical medicine',
    abstract: 'Machine learning models for IVF embryo selection and predicting live birth outcomes.',
    year: new Date().getFullYear(),
    meshTerms: []
  };
  const lowTitleRel = core.scoreHeuristicRelevance(lowTitlePaper, topic);
  assert.ok(lowTitleRel.titleMatch < 75, `Expected titleMatch < 75, got ${lowTitleRel.titleMatch}`);
  assert.ok(!lowTitleRel.explanations.includes('High title match'), 'High title match badge MUST NOT appear when titleMatch < 75%');
  assert.ok(lowTitleRel.recencyPts <= 5, `Recency tie-breaker must be <= 5 pts, got ${lowTitleRel.recencyPts}`);
  console.log(`  ✔ titleMatch=${lowTitleRel.titleMatch}% -> no "High title match" badge; recencyPts=${lowTitleRel.recencyPts} <= 5`);

  // ── Phase 4: Two-Stage Screening Drawer, PRISMA Banner & Restore in runPipeline() ──
  console.log('\n[Phase 4] Two-Stage Screening Drawer, PRISMA Flow & Restore');
  const dincPaper = fixture.papers.find(p => p.pmid === '41513919');
  const sepsisPaper = fixture.papers.find(p => p.pmid === '42635922');
  const exoPaper = fixture.papers.find(p => p.pmid === '38487766');

  const efetchXml = `<?xml version="1.0" encoding="UTF-8"?>
<PubmedArticleSet>
${[dincPaper, sepsisPaper, exoPaper].map(p => `  <PubmedArticle>
    <MedlineCitation Status="MEDLINE">
      <PMID Version="1">${p.pmid}</PMID>
      <Article PubModel="Print">
        <Journal><JournalIssue><PubDate><Year>${p.year}</Year></PubDate></JournalIssue><ISOAbbreviation>${p.journal}</ISOAbbreviation></Journal>
        <ArticleTitle>${p.title}</ArticleTitle>
        <Abstract><AbstractText>${p.abstract}</AbstractText></Abstract>
        <AuthorList><Author><LastName>Test</LastName><Initials>A</Initials></Author></AuthorList>
        <PublicationTypeList>${(p.pubTypes || []).map(pt => `<PublicationType>${pt}</PublicationType>`).join('')}</PublicationTypeList>
      </Article>
    </MedlineCitation>
  </PubmedArticle>`).join('\n')}
</PubmedArticleSet>`;

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('/api/config')) {
      return { ok: true, status: 200, json: async () => ({ contactEmail: 'test@scidraft.local', scholarConfigured: false }) };
    }
    if (u.includes('/api/pubmed') && u.includes('esearch')) {
      return { ok: true, status: 200, json: async () => ({ esearchresult: { count: '3', idlist: [dincPaper.pmid, sepsisPaper.pmid, exoPaper.pmid] } }) };
    }
    if (u.includes('/api/pubmed') && u.includes('efetch')) {
      return { ok: true, status: 200, text: async () => efetchXml };
    }
    if (u.includes('ebi.ac.uk/europepmc')) {
      return { ok: true, status: 200, json: async () => ({ hitCount: 0, resultList: { result: [] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ message: { items: [] }, results: [] }) };
  };

  const pipe = await loadIndexHtmlSandbox(mockFetch);
  pipe.setState({ selectedSources: ['pubmed'] });
  await pipe.context.runPipeline();

  const st = pipe.getState();
  assert.strictEqual(st.papers.length, 3);
  assert.strictEqual(st.papers[0].pmid, '41513919', 'Included Dinç 2026 must be ranked first');
  assert.ok(!st.papers[0].excluded, 'Dinç 2026 must remain included');
  const excludedCount = st.papers.filter(p => p.excludedByScreening).length;
  assert.strictEqual(excludedCount, 2, 'Both off-topic records must be auto-excluded by concept screening');

  const prismaEl = pipe.elements.get('step3-prisma-banner');
  assert.ok(!prismaEl.classList.contains('hidden'), 'PRISMA banner must be visible');
  assert.ok(prismaEl.innerHTML.includes('3 identified') && prismaEl.innerHTML.includes('1 included'), `Unexpected PRISMA banner: ${prismaEl.innerHTML}`);

  const drawerEl = pipe.elements.get('step3-screening-drawer');
  assert.ok(!drawerEl.classList.contains('hidden'), 'Screening drawer must be visible when records are excluded');
  assert.ok(drawerEl.innerHTML.includes('Excluded by screening (2)'), 'Drawer header must show Excluded by screening (2)');
  assert.ok(drawerEl.innerHTML.includes('Missing required concept(s)'), 'Drawer must explain missing concepts');

  // Restore one screened-out record
  pipe.context.restoreFromScreening(1);
  assert.strictEqual(st.papers.filter(p => !p.excluded).length, 2, 'Restoring must bring included count to 2');
  assert.ok(drawerEl.innerHTML.includes('Excluded by screening (1)'), 'Drawer must update to Excluded by screening (1)');
  assert.ok(prismaEl.innerHTML.includes('2 included'), 'PRISMA banner must update to 2 included');
  console.log('  ✔ Screening drawer, PRISMA flow banner, and Restore action verified\n');

  console.log('===============================================================');
  console.log(' ALL P09 RELEVANCE, DESIGN & SCREENING TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P09 test failed:', err);
  process.exit(1);
});
