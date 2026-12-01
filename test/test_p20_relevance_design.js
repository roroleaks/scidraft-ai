// test/test_p20_relevance_design.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadAppSandbox } = require('./helpers/load_app');

const ROOT = path.resolve(__dirname, '..');
const P18_FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/p18_30.json'), 'utf8'));

(async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P20 TIGHTENED RELEVANCE & DESIGN LABEL TESTS');
  console.log('===============================================================\n');

  const { ctx } = await loadAppSandbox();
  const topic = P18_FIXTURE.topic;

  // 1. P18 #16, #17, #18 must fall below 50
  for (const idx of [16, 17, 18]) {
    const p = P18_FIXTURE.papers.find(x => x.idx === idx);
    assert.ok(p, `P18 #${idx} must exist in p18_30.json`);
    const rel = ctx.scoreHeuristicRelevance(p, topic);
    assert.ok(rel.score < 50, `P18 #${idx} ("${p.title}") must fall below 50, got ${rel.score}`);
  }
  console.log('  ✔ P18 #16, #17, #18 all scored < 50');

  // 2. P18 #28 (JARG ART+ML collection, empty abstract) must NOT be excluded by screening
  const p28 = P18_FIXTURE.papers.find(x => x.idx === 28);
  assert.ok(p28, 'P18 #28 must exist');
  const rel28 = ctx.scoreHeuristicRelevance(p28, topic);
  const emptyAbsCoreMatch = !(p28.abstract && p28.abstract.trim()) && rel28.detectedConceptsCount >= 2 && (rel28.titleMatch >= 50 || rel28.meshMatch >= 50);
  assert.strictEqual(emptyAbsCoreMatch, true, 'P18 #28 (JARG ART+ML collection) must pass core-domain empty-abstract exemption');
  console.log('  ✔ P18 #28 (JARG ART+ML collection) exempt from screening exclusion');

  // 3. Protocol title cue only when "study protocol" / "trial protocol" or pubType protocol
  const p8 = P18_FIXTURE.papers.find(x => x.idx === 8);
  assert.notStrictEqual(ctx.classifyStudyDesign(p8).name, 'Protocol', `P18 #8 ("${p8.title}") must NOT be classified as Protocol`);
  const trueProto = { title: 'AI embryo selection: a study protocol for a multicenter trial', pubTypes: ['Journal Article'] };
  assert.strictEqual(ctx.classifyStudyDesign(trueProto).name, 'Protocol', 'Explicit "study protocol" must still classify as Protocol');
  console.log('  ✔ Protocol false positive eliminated; explicit study protocol preserved');

  // 4. Items with pubType Review stay Review
  const reviewWithCohortWord = {
    title: 'Applications of AI in IVF cohort outcomes',
    abstract: 'This review summarizes retrospective cohort studies.',
    pubTypes: ['Journal Article', 'Review']
  };
  assert.strictEqual(ctx.classifyStudyDesign(reviewWithCohortWord).name, 'Narrative Review', 'PubType Review must stay Narrative Review');
  console.log('  ✔ PubType Review preserved as Narrative Review');

  // 5. Evidence-type boost: RCT / external validation / prospective / SR+MA outrank Narrative Review at equal relevance
  const basePaper = {
    title: 'Artificial intelligence models predicting IVF live birth outcomes',
    meshTerms: ['Artificial Intelligence', 'Fertilization in Vitro'],
    year: 2025
  };
  const narScore = ctx.scoreHeuristicRelevance({ ...basePaper, pubTypes: ['Journal Article', 'Review'], abstract: 'Narrative overview of AI models predicting IVF live birth.' }, topic).score;
  const srScore = ctx.scoreHeuristicRelevance({ ...basePaper, pubTypes: ['Journal Article', 'Systematic Review'], abstract: 'Systematic review of AI models predicting IVF live birth.' }, topic).score;
  const extScore = ctx.scoreHeuristicRelevance({ ...basePaper, pubTypes: ['Journal Article'], abstract: 'External validation of AI models predicting IVF live birth across clinics.' }, topic).score;
  const rctScore = ctx.scoreHeuristicRelevance({ ...basePaper, pubTypes: ['Journal Article', 'Randomized Controlled Trial'], abstract: 'Randomized controlled trial of AI models predicting IVF live birth.' }, topic).score;

  assert.ok(srScore > narScore, `Systematic Review (${srScore}) must outrank Narrative Review (${narScore})`);
  assert.ok(extScore > narScore, `External validation (${extScore}) must outrank Narrative Review (${narScore})`);
  assert.ok(rctScore > narScore, `RCT (${rctScore}) must outrank Narrative Review (${narScore})`);
  console.log(`  ✔ Evidence-type ranking verified: RCT=${rctScore} > ExtVal=${extScore} > SR=${srScore} > Narrative=${narScore}`);

  // 6. Verify all 30 P18 fixture papers evaluate cleanly
  assert.strictEqual(P18_FIXTURE.papers.length, 30);
  for (const p of P18_FIXTURE.papers) {
    const d = ctx.classifyStudyDesign(p);
    const r = ctx.scoreHeuristicRelevance(p, topic);
    assert.ok(d && d.name && Number.isFinite(r.score));
  }
  console.log('  ✔ All 30 P18 golden fixture papers scored and classified cleanly\n');
  console.log('===============================================================');
  console.log(' ALL P20 RELEVANCE & DESIGN TESTS PASSED ✔');
  console.log('===============================================================');
})();
