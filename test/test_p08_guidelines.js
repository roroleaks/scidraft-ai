/**
 * test_p08_guidelines.js
 *
 * Tests Task P08 (Professional Guidelines source, registry & evidence tier):
 * 1. lib/guideline_bodies.json & lib/guidelines.js: specialty detection from P04 QueryPlan,
 *    presence of required Reproductive Medicine, AI Reporting & General bodies with search URLs,
 *    PubMed & Europe PMC guideline query builders, and currency checker (>5 yrs / superseded).
 * 2. Separate "Guideline / Consensus" tier in BOTH lib/core.js and index.html (never Level 1).
 * 3. Real index.html runPipeline() retrieval of PubMed + Europe PMC guidelines,
 *    Step 3 "Guidelines to check" panel, and PaperGenerator "Current recommendations" paragraph
 *    (both when guidelines are retrieved with citations and when none are retrieved).
 */

'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Core = require('../lib/core.js');
const QueryMod = require('../lib/query.js');
const GuidelinesMod = require('../lib/guidelines.js');

const GUIDELINE_REGISTRY = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'lib', 'guideline_bodies.json'), 'utf8')
);

const { loadAppSandbox } = require('./helpers/load_app');

async function createSandbox(mockFetch) {
  const { ctx, elements, getEl, getState, setState } = await loadAppSandbox({
    mockFetch,
    querySelectorAll: sel => {
      if (sel === 'input[name="searchengine"]' || sel === 'input[name="searchengine"]:checked') {
        return ['pubmed', 'epmc'].map(v => ({ value: v, checked: true, disabled: false }));
      }
      return [];
    }
  });
  getEl('topic-input').value = 'Are current AI models ready to predict IVF outcomes?';
  getEl('year-range').value = '5';
  getEl('page-size').value = '30';
  setState({ topic: 'Are current AI models ready to predict IVF outcomes?' });
  return { context: ctx, elements, getState };
}

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P08 PROFESSIONAL GUIDELINES & EVIDENCE TIER TESTS');
  console.log('===============================================================');

  // ── Phase 1: Registry completeness, specialty detection & query builders ──
  console.log('\n[Phase 1] Guideline registry, specialty detection, query builders & currency checks');
  {
    const benchPlan = QueryMod.buildQueryPlan('Are current AI models ready to predict IVF outcomes?');
    const groups = GuidelinesMod.getMatchingGuidelineBodies(benchPlan, benchPlan.rawTopic);
    const specIds = groups.map(g => g.id);
    assert.deepStrictEqual(specIds, ['reproductive_medicine', 'ai_reporting', 'general'],
      `Expected reproductive_medicine + ai_reporting + general, got ${JSON.stringify(specIds)}`);

    const allBodyNames = groups.flatMap(g => g.bodies.map(b => b.name));
    for (const reqBody of ['ESHRE', 'ASRM', 'ACOG', 'RCOG', 'FIGO', 'NICE', 'HFEA', 'WHO', 'ISAR', 'Middle East Fertility Society',
      'TRIPOD+AI', 'PROBAST(+AI)', 'CONSORT-AI', 'SPIRIT-AI', 'DECIDE-AI', 'STARD-AI', 'CLAIM', 'ICMJE', 'EQUATOR']) {
      assert.ok(allBodyNames.some(n => n.includes(reqBody)), `Missing required guideline body: ${reqBody}`);
    }
    assert.ok(groups[0].bodies[0].searchUrl.includes('eshre.eu/Search?q='), 'Body searchUrl template must encode topic');

    // Non-reproductive topic must NOT surface reproductive_medicine societies
    const oncPlan = QueryMod.buildQueryPlan('Deep learning prediction in lung cancer immunotherapy');
    const oncSpecIds = GuidelinesMod.detectSpecialties(oncPlan, oncPlan.rawTopic).map(s => s.id);
    assert.ok(!oncSpecIds.includes('reproductive_medicine'));
    assert.ok(oncSpecIds.includes('ai_reporting') && oncSpecIds.includes('general'));

    // Indexed source guideline query builders
    const pmQ = GuidelinesMod.buildPubMedGuidelineQuery(QueryMod.renderPubMedQuery(benchPlan));
    assert.ok(pmQ.includes('guideline[pt]') && pmQ.includes('practice guideline[pt]') &&
      pmQ.includes('consensus development conference[pt]') && pmQ.includes('"position statement"[ti]') &&
      pmQ.includes('"good practice recommendations"[ti]'), 'PubMed guideline query must include all specified tags');

    const epQ = GuidelinesMod.buildEpmcGuidelineQuery(QueryMod.renderEuropePMCQuery(benchPlan));
    assert.ok(epQ.includes('PUB_TYPE:"guideline"') && epQ.includes('PUB_TYPE:"practice guideline"'),
      'Europe PMC guideline query must use PUB_TYPE:"guideline" OR PUB_TYPE:"practice guideline"');

    // Currency checks (>5 years outdated & superseded)
    const curYear = new Date().getFullYear();
    const curRecent = GuidelinesMod.checkGuidelineCurrency({ title: 'ESHRE good practice recommendations 2025', year: curYear - 1 }, curYear);
    assert.strictEqual(curRecent.isCurrent, true);
    const curOld = GuidelinesMod.checkGuidelineCurrency({ title: 'Old IVF guideline', year: curYear - 7 }, curYear);
    assert.strictEqual(curOld.isOutdated, true);
    assert.strictEqual(curOld.isCurrent, false);
    const curSup = GuidelinesMod.checkGuidelineCurrency({ title: 'Archived superseded IVF guideline', year: curYear - 2 }, curYear);
    assert.strictEqual(curSup.isSuperseded, true);
    assert.strictEqual(curSup.isCurrent, false);

    assert.ok(Array.isArray(GUIDELINE_REGISTRY.specialties) && GUIDELINE_REGISTRY.specialties.length >= 3);
    console.log('  ✔ Registry bodies, specialty detection, PubMed/EPMC guideline queries & currency rules verified');
  }

  // ── Phase 2: Separate "Guideline / Consensus" tier (NOT Level 1!) ──
  console.log('\n[Phase 2] Separate "Guideline / Consensus" evidence tier in lib/core.js & index.html');
  {
    const { context } = await createSandbox(async () => ({ ok: true, json: async () => ({}) }));
    const sampleGuidelines = [
      { title: 'ESHRE good practice recommendations for time-lapse embryo monitoring', abstract: '', pubTypes: ['Guideline'] },
      { title: 'AI in reproductive medicine: an ASRM Practice Committee position statement', abstract: '', pubTypes: ['Practice Guideline'] },
      { title: 'International consensus statement on AI prediction models in IVF', abstract: '', pubTypes: ['Consensus Development Conference'] }
    ];
    for (const sample of sampleGuidelines) {
      const cCore = Core.classifyStudyDesign(sample);
      const cHtml = context.classifyStudyDesign(sample);
      assert.strictEqual(cCore.name, 'Guideline / Consensus', `lib/core.js must classify as Guideline / Consensus: ${sample.title}`);
      assert.strictEqual(cHtml.name, 'Guideline / Consensus', `index.html must classify as Guideline / Consensus: ${sample.title}`);
      assert.strictEqual(cCore.cebm.tier, 'Guideline / Consensus', 'Must NOT be Level 1');
      assert.strictEqual(cHtml.cebm.tier, 'Guideline / Consensus', 'Must NOT be Level 1');
      assert.strictEqual(cCore.level, null);
      assert.strictEqual(cHtml.level, null);
    }

    // Systematic reviews & meta-analyses stay Level 1
    assert.strictEqual(Core.getCEBMTier('Systematic Review and Meta-Analysis').level, 1);
    assert.strictEqual(context.getCEBMTier('Systematic Review and Meta-Analysis').level, 1);
    console.log('  ✔ Guidelines/consensus classified in standalone "Guideline / Consensus" tier (separate from Level 1 meta-analyses)');
  }

  // ── Phase 3: End-to-end guideline retrieval, Step 3 panel & "Current recommendations" paragraph ──
  console.log('\n[Phase 3] Guideline retrieval -> Step 3 panel -> Manuscript "Current recommendations"');
  {
    const curYear = new Date().getFullYear();
    const guidelineXml = `<PubmedArticleSet>
      <PubmedArticle>
        <MedlineCitation Status="MEDLINE">
          <PMID>91000001</PMID>
          <Article>
            <Journal><Title>Human Reproduction</Title><ISOAbbreviation>Hum Reprod</ISOAbbreviation><JournalIssue><Volume>40</Volume><Issue>2</Issue><PubDate><Year>${curYear - 1}</Year></PubDate></JournalIssue></Journal>
            <ArticleTitle>ESHRE good practice recommendations on artificial intelligence in embryology.</ArticleTitle>
            <Abstract><AbstractText>The ESHRE working group concluded that prospective clinical trials remain necessary before routine autonomous embryo selection in IVF.</AbstractText></Abstract>
            <AuthorList><Author><CollectiveName>ESHRE Working Group</CollectiveName></Author></AuthorList>
            <PublicationTypeList><PublicationType>Practice Guideline</PublicationType></PublicationTypeList>
          </Article>
        </MedlineCitation>
        <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1093/humrep/eshre-ai</ArticleId></ArticleIdList></PubmedData>
      </PubmedArticle>
    </PubmedArticleSet>`;

    const primaryXml = `<PubmedArticleSet>
      <PubmedArticle>
        <MedlineCitation Status="MEDLINE">
          <PMID>41513919</PMID>
          <Article>
            <Journal><Title>Journal of Assisted Reproduction and Genetics</Title><ISOAbbreviation>J Assist Reprod Genet</ISOAbbreviation><JournalIssue><Volume>43</Volume><Issue>3</Issue><PubDate><Year>2026</Year></PubDate></JournalIssue></Journal>
            <ArticleTitle>Study of comparative performance of general-purpose LLM-based systems in predicting IVF outcomes.</ArticleTitle>
            <Abstract><AbstractText>Large language models demonstrated moderate predictive accuracy in retrospective IVF evaluation.</AbstractText></Abstract>
            <AuthorList><Author><LastName>Dinç</LastName><Initials>C</Initials></Author></AuthorList>
            <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList>
          </Article>
        </MedlineCitation>
        <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1007/s10815-025-03793-y</ArticleId></ArticleIdList></PubmedData>
      </PubmedArticle>
    </PubmedArticleSet>`;

    const calledUrls = [];
    const mockFetchWithGuidelines = async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=esearch')) {
        const isGl = decodeURIComponent(u).includes('guideline[pt]');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            esearchresult: {
              count: '1',
              webenv: isGl ? 'WEB_GL' : 'WEB_MAIN',
              querykey: '1',
              idlist: [isGl ? '91000001' : '41513919']
            }
          })
        };
      }
      if (u.startsWith('/api/pubmed') && u.includes('endpoint=efetch')) {
        return { ok: true, status: 200, text: async () => (u.includes('WEB_GL') ? guidelineXml : primaryXml) };
      }
      if (u.includes('ebi.ac.uk/europepmc')) {
        const isGl = decodeURIComponent(u).includes('PUB_TYPE:"guideline"');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hitCount: isGl ? 1 : 0,
            resultList: {
              result: isGl ? [{
                title: 'Superseded 2016 NICE fertility AI position statement',
                authorString: 'NICE Panel',
                pubYear: String(curYear - 8),
                journalInfo: { journal: { title: 'NICE Guidance', isoabbreviation: 'NICE Guid' } },
                pubTypeList: { pubType: ['Guideline'] },
                pmid: '92000002',
                doi: '10.1000/nice-old-2016',
                abstractText: 'Superseded consensus position recommending manual morphological grading.'
              }] : []
            }
          })
        };
      }
      if (u.includes('api.crossref.org') || u.includes('api.openalex.org') || u.includes('/api/ncbi')) {
        return { ok: true, status: 200, json: async () => ({ message: { items: [] }, results: [], result: {}, esearchresult: { idlist: [] } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const { context, elements, getState } = await createSandbox(mockFetchWithGuidelines);
    await context.runPipeline();

    assert.ok(calledUrls.some(u => u.includes('/api/pubmed') && decodeURIComponent(u).includes('guideline[pt]')), 'Must run PubMed guideline query');
    assert.ok(calledUrls.some(u => u.includes('ebi.ac.uk/europepmc') && decodeURIComponent(u).includes('PUB_TYPE:"guideline"')), 'Must run Europe PMC guideline query');

    const panelHtml = elements.get('step3-guidelines-panel').innerHTML;
    assert.ok(panelHtml.includes('Guidelines to check'), 'Step 3 must show "Guidelines to check" panel');
    assert.ok(panelHtml.includes('ESHRE') && panelHtml.includes('ASRM') && panelHtml.includes('TRIPOD+AI') && panelHtml.includes('PROBAST(+AI)') && panelHtml.includes('CONSORT-AI'),
      'Panel must include reproductive-medicine bodies and AI reporting standards');
    assert.ok(panelHtml.includes('ESHRE good practice recommendations'), 'Panel must list retrieved PubMed guideline');
    // Guidelines obey the selected publication window: the 8-year-old statement is screened out (restorable), not cited.
    assert.ok(!panelHtml.includes('Superseded 2016 NICE'), 'Out-of-window guideline must not be listed as retrieved guidance');
    const oldGl = getState().papers.find(p => p && /Superseded 2016 NICE/.test(p.title || ''));
    assert.ok(oldGl && oldGl.excluded && oldGl.excludedByScreening && /publication window/.test(oldGl.excludedReason || ''), 'Out-of-window guideline must be excluded by screening with a stated reason');

    context.goToStep4();
    const state = getState();
    assert.ok(state.paper.discussion.includes('Current recommendations:'), 'Discussion must contain Current recommendations paragraph');
    assert.ok(state.paper.discussion.includes('prospective clinical trials remain necessary'), 'Must cite retrieved guideline finding');
    assert.ok(!state.paper.discussion.includes('Superseded 2016 NICE'), 'Out-of-window guideline must not be cited in Current recommendations');
    assert.strictEqual(state.paper.references.length, state.activePapers.length, 'Bibliographic reference count must match activePapers with guidelines cited');
    const mixCheck = state.auditResult.findings.find(f => f.name === 'Evidence Mix & Study Design');
    assert.ok(mixCheck && mixCheck.detail.includes('guideline'), 'Evidence Mix check must report guideline count');

    // Sub-test: No guidelines retrieved -> honest statement
    const { context: emptyCtx, getState: getEmptyState } = await createSandbox(async (u) => {
      const s = String(u);
      if (s.startsWith('/api/pubmed') && s.includes('endpoint=esearch')) {
        const isGl = decodeURIComponent(s).includes('guideline[pt]');
        return {
          ok: true,
          status: 200,
          json: async () => ({ esearchresult: { count: isGl ? '0' : '1', webenv: 'WEB_MAIN', querykey: '1', idlist: isGl ? [] : ['41513919'] } })
        };
      }
      if (s.startsWith('/api/pubmed') && s.includes('endpoint=efetch')) {
        return { ok: true, status: 200, text: async () => primaryXml };
      }
      return { ok: true, status: 200, json: async () => ({ resultList: { result: [] }, message: { items: [] }, results: [], result: {}, esearchresult: { idlist: [] } }) };
    });
    await emptyCtx.runPipeline();
    emptyCtx.goToStep4();
    const emptyState = getEmptyState();
    assert.ok(
      emptyState.paper.discussion.includes('No society guideline addressing this question was retrieved'),
      `Expected explicit no-guideline statement, got: ${emptyState.paper.discussion}`
    );
    console.log('  ✔ Step 3 panel, currency flagging, retrieved citations & empty-guideline fallback verified');
  }

  console.log('\n===============================================================');
  console.log(' ALL P08 PROFESSIONAL GUIDELINES & EVIDENCE TIER TESTS PASSED ✔');
  console.log('===============================================================');
})();
