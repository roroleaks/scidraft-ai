const assert = require('assert');
const core = require('../lib/core.js');
const { loadAppSandbox } = require('./helpers/load_app');

async function loadIndexHtmlFormatters() {
  const { ctx, elements } = await loadAppSandbox();
  return { context: ctx, elements };
}

// 5-record fixture covering:
// 1. Non-ASCII author + >6 authors + abbreviated page range (731-739 -> 731-9)
// 2. Same first author & year (2026a/2026b disambiguation) + e-locator
// 3. Corporate author
// 4. Supplement issue + spaced initials ("Taha, A. G. E.")
// 5. No-author record (title first, never "Anonymous")
const FIXTURE_5 = [
  {
    authors: 'Dinç C, Öz ÖF, Arıkan SB, Doğan S, Özekinci M, Doğan NU, Üner M',
    title: 'Comparative performance of LLM-based systems in predicting IVF outcomes',
    journal: 'Journal of Assisted Reproduction and Genetics',
    journalAbbrev: 'J Assist Reprod Genet',
    year: 2026,
    volume: '43',
    issue: '3',
    pages: '731-739',
    doi: '10.1007/s10815-025-03793-y',
    pmid: '41513919'
  },
  {
    authors: 'Dinç C, Öz ÖF, Arıkan SB',
    title: 'External calibration of clinical LLM prompts in reproductive endocrinology',
    journal: 'Human Reproduction',
    journalAbbrev: 'Hum Reprod',
    year: 2026,
    volume: '41',
    pages: 'e0123456',
    doi: '10.1093/humrep/deae999',
    pmid: '42999999'
  },
  {
    authors: '',
    institution: 'European Society of Human Reproduction and Embryology (ESHRE)',
    title: 'Good practice recommendations on artificial intelligence in embryology',
    journal: 'Human Reproduction Open',
    journalAbbrev: 'Hum Reprod Open',
    year: 2025,
    volume: '2025',
    issue: '2',
    pages: 'hoaf001',
    doi: '10.1093/hropen/hoaf001',
    pmid: '40111111'
  },
  {
    authors: 'Taha AGE, Smith J',
    title: 'Time-lapse morphokinetics in blastocyst selection',
    journal: 'Fertility and Sterility',
    journalAbbrev: 'Fertil Steril',
    year: 2025,
    volume: '124',
    issue: '4 Suppl 1',
    pages: 'S12-S18',
    doi: '10.1016/j.fertnstert.2025.01.001',
    pmid: '40222222'
  },
  {
    authors: 'Unknown Authors',
    title: 'Global consensus statement on clinical AI validation',
    journal: 'Nature Medicine',
    journalAbbrev: 'Nat Med',
    year: 2024,
    volume: '30',
    pages: '100-108',
    doi: '10.1038/s41591-024-00001-x',
    pmid: '39000001'
  }
];

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P12 CITATION FORMATTERS & SNAPSHOT TESTS');
  console.log('===============================================================\n');

  const { context } = await loadIndexHtmlFormatters();

  // ── Phase 1: Vancouver (NLM) snapshots & parity between core.js and index.html ──
  console.log('[Phase 1] Vancouver (NLM) snapshots on 5 fixture records');
  const expectedVan = [
    '1. Dinç C, Öz ÖF, Arıkan SB, Doğan S, Özekinci M, Doğan NU, et al. Comparative performance of LLM-based systems in predicting IVF outcomes. J Assist Reprod Genet. 2026;43(3):731-9. doi:10.1007/s10815-025-03793-y. PMID: 41513919.',
    '2. Dinç C, Öz ÖF, Arıkan SB. External calibration of clinical LLM prompts in reproductive endocrinology. Hum Reprod. 2026;41:e0123456. doi:10.1093/humrep/deae999. PMID: 42999999.',
    '3. European Society of Human Reproduction and Embryology (ESHRE). Good practice recommendations on artificial intelligence in embryology. Hum Reprod Open. 2025;2025(2):hoaf001. doi:10.1093/hropen/hoaf001. PMID: 40111111.',
    '4. Taha AGE, Smith J. Time-lapse morphokinetics in blastocyst selection. Fertil Steril. 2025;124(4 Suppl 1):S12-S18. doi:10.1016/j.fertnstert.2025.01.001. PMID: 40222222.',
    '5. Global consensus statement on clinical AI validation. Nat Med. 2024;30:100-8. doi:10.1038/s41591-024-00001-x. PMID: 39000001.'
  ];
  FIXTURE_5.forEach((p, idx) => {
    const cOut = core.formatVancouver(p, idx + 1);
    const uOut = context.formatVancouver(p, idx + 1);
    assert.strictEqual(cOut, expectedVan[idx], `core.js Vancouver snapshot mismatch #${idx + 1}`);
    assert.strictEqual(uOut, expectedVan[idx], `index.html Vancouver snapshot mismatch #${idx + 1}`);
    assert.ok(!cOut.includes('Anonymous'), 'No-author item must NEVER use Anonymous');
  });
  console.log('  ✔ All 5 Vancouver snapshots matched identically in core.js & index.html');

  // ── Phase 2: APA 7 unnumbered, sorted, italic journal/volume, spaced initials, 2026a/b & space before '(' ──
  console.log('\n[Phase 2] APA 7 unnumbered snapshots, spaced initials & 2026a/b disambiguation');
  const apaRefs = context.formatPaperReferences(FIXTURE_5, 'apa');
  assert.strictEqual(apaRefs.length, 5);
  apaRefs.forEach(r => {
    assert.strictEqual(r.num, null, 'APA 7 references must be unnumbered');
    assert.ok(!/^\d+\.\s/.test(r.text), `APA 7 text must not start with number: ${r.text}`);
  });
  // Verify alphabetical sort: Dinç -> European Society -> Global consensus -> Taha
  assert.ok(apaRefs[0].text.startsWith('Dinç, C.'), `Expected Dinç first, got: ${apaRefs[0].text}`);
  assert.ok(apaRefs[0].text.includes('(2026a).') && apaRefs[1].text.includes('(2026b).'), 'Same-author-year must disambiguate 2026a / 2026b');
  assert.ok(apaRefs[0].html.includes('<em>Journal of Assisted Reproduction and Genetics</em>, <em>43</em>(3)'), `APA 7 HTML must italicize journal and volume: ${apaRefs[0].html}`);
  const tahaApa = apaRefs.find(r => r.text.includes('Taha, A. G. E., & Smith, J.'));
  assert.ok(tahaApa, 'APA 7 must format spaced initials "Taha, A. G. E., & Smith, J."');

  // Verify in-text APA disambiguation & space before parenthesis
  const inText0 = core.formatInTextCitation([0], 'apa', FIXTURE_5);
  const inText1 = core.formatInTextCitation([1], 'apa', FIXTURE_5);
  assert.strictEqual(inText0, '(Dinç et al., 2026a)');
  assert.strictEqual(inText1, '(Dinç et al., 2026b)');
  const tokens = core.parseParagraphTokens('Trials showed mixed performance.[1]', 'apa', FIXTURE_5);
  assert.strictEqual(tokens[0].text, 'Trials showed mixed performance ');
  assert.strictEqual(tokens[1].text, '(Dinç et al., 2026a)');
  assert.strictEqual(tokens[2].text, '.');
  console.log('  ✔ APA 7 unnumbered list, spaced initials, italic journal/volume, 2026a/b & spacing verified');

  // ── Phase 3: Harvard (Cite Them Right) unnumbered snapshots ──
  console.log('\n[Phase 3] Harvard (Cite Them Right) unnumbered snapshots');
  const harvardRefs = context.formatPaperReferences(FIXTURE_5, 'harvard');
  harvardRefs.forEach(r => {
    assert.strictEqual(r.num, null, 'Harvard references must be unnumbered');
    assert.ok(!/^\d+\.\s/.test(r.text), `Harvard text must not start with number: ${r.text}`);
  });
  const tahaHarv = harvardRefs.find(r => r.text.startsWith('Taha, A. G. E. and Smith, J. (2025)'));
  assert.ok(tahaHarv, 'Harvard Cite Them Right must format "Taha, A. G. E. and Smith, J. (2025)"');
  assert.ok(tahaHarv.html.includes('<em>Fertility and Sterility</em>, 124(4 Suppl 1), pp. S12-S18.'), `Harvard HTML mismatch: ${tahaHarv.html}`);
  console.log('  ✔ Harvard (Cite Them Right) unnumbered snapshots verified');

  // ── Phase 4: Only cited papers appear in reference list (no forced 100% parity) ──
  console.log('\n[Phase 4] Only cited papers appear in reference list (no uncited-paper error)');
  const proc = context.InTextNumberingEngine.process({
    title: 'Focused commentary',
    abstractObj: { background: 'Bg.', results: 'Dinç reported AUC [1].', conclusion: 'Not ready.' },
    intro: 'Intro [1].',
    methods: 'Methods.',
    results: 'Results [4].',
    discussion: 'Discussion.',
    conclusion: 'Conclusion.'
  }, FIXTURE_5);
  assert.strictEqual(proc.orderedReferences.length, 2, 'Only the 2 cited papers (#1 and #4) may appear in orderedReferences');
  assert.strictEqual(proc.uncitedReferences.length, 0, 'Must not flag uncited pool candidates as errors');
  assert.strictEqual(proc.warnings.length, 0, 'Must emit zero uncited-reference warnings');
  console.log('  ✔ Only cited records included in reference list (2/5 cited -> 2 references, 0 warnings)\n');

  console.log('===============================================================');
  console.log(' ALL P12 CITATION FORMATTER SNAPSHOT TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P12 test failed:', err);
  process.exit(1);
});
