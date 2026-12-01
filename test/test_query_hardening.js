// test_query_hardening.js
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

async function runTests() {
  const {
    escapeLuceneQuery,
    sanitizeTitleForLucene,
    canonicalTitleFingerprint
  } = await import(pathToFileURL(path.join(__dirname, '../lib/parse/text.js')).href);

  console.log('--- STARTING QUERY STRING & UNICODE HARDENING TESTS ---');

  // Test 1: Lucene Query Escaping
  {
    console.log('\n[Test 1] Lucene Query Escaping for Special Characters');
    const specialChars = '+ - && || ! ( ) { } [ ] ^ " ~ * ? : \\ /';
    const escaped = escapeLuceneQuery(specialChars);
    console.log('  Original:', specialChars);
    console.log('  Escaped: ', escaped);

    assert(escaped.includes('\\+'));
    assert(escaped.includes('\\-'));
    assert(escaped.includes('\\&&'));
    assert(escaped.includes('\\||'));
    assert(escaped.includes('\\!'));
    assert(escaped.includes('\\('));
    assert(escaped.includes('\\)'));
    assert(escaped.includes('\\{'));
    assert(escaped.includes('\\}'));
    assert(escaped.includes('\\['));
    assert(escaped.includes('\\]'));
    assert(escaped.includes('\\^'));
    assert(escaped.includes('\\"'));
    assert(escaped.includes('\\~'));
    assert(escaped.includes('\\*'));
    assert(escaped.includes('\\?'));
    assert(escaped.includes('\\:'));
    assert(escaped.includes('\\\\'));
    assert(escaped.includes('\\/'));

    const realQuery = 'COVID-19: SARS-CoV-2 & AI (2024) [RCT] "Efficacy" + Safety';
    const escapedReal = escapeLuceneQuery(realQuery);
    console.log('  Real Query Escaped:', escapedReal);
    assert(!escapedReal.includes('COVID-19:'), 'Colon and hyphen must be escaped');
    assert(escapedReal.includes('COVID\\-19\\:'));
    assert(escapedReal.includes('\\(2024\\)'));
    assert(escapedReal.includes('\\[RCT\\]'));
    assert(escapedReal.includes('\\"Efficacy\\"'));
    assert(escapedReal.includes('\\+ Safety'));

    console.log('  ✔ All special Lucene characters properly escaped');
  }

  // Test 2: Fallback Title Sanitization
  {
    console.log('\n[Test 2] Fallback Title Sanitization & Truncation');
    const htmlTitle = '<b>Role of <i>&alpha;-Synuclein</i>: A "Novel" Approach in Parkinson\'s Disease\\Model &amp; Therapy</b>';
    const sanitized = sanitizeTitleForLucene(htmlTitle);
    console.log('  Raw HTML Title:', htmlTitle);
    console.log('  Sanitized:     ', sanitized);

    assert(!sanitized.includes('<b>'));
    assert(!sanitized.includes('<i>'));
    assert(!sanitized.includes('"'));
    assert(!sanitized.includes('\\'));
    assert(!sanitized.includes(':'));
    assert(sanitized.length <= 60, `Length must be <= 60 chars, got ${sanitized.length}`);
    assert(!sanitized.endsWith(' '), 'Should not have trailing whitespace');

    console.log('  ✔ HTML tags, quotes, colons, backslashes stripped and truncated cleanly at word boundary');
  }

  // Test 3: Canonical Title Fingerprinting
  {
    console.log('\n[Test 3] Canonical Title Fingerprinting & Cross-Engine Deduplication');

    const titleA = '<i>Effect of &amp;Role</i> — of\u00A0"β\u200B-Carotene" & \u2018Vitamin C\u2019 in Type–2 Diabetes (2024)!';
    const titleB = 'Effect of and Role - of "beta-Carotene" and \'Vitamin C\' in Type-2 Diabetes 2024';

    const fpA = canonicalTitleFingerprint(titleA);
    const fpB = canonicalTitleFingerprint(titleB);

    console.log('  Title A (PubMed/EPMC):', titleA);
    console.log('  Title B (S2/Clean):   ', titleB);
    console.log('  Fingerprint A:', fpA);
    console.log('  Fingerprint B:', fpB);

    assert.strictEqual(fpA, fpB, 'Fingerprints across diverse encodings/punctuation must match identically');
    assert.strictEqual(fpA, 'effect of and role of beta carotene and vitamin c in type 2 diabetes 2024');

    const greek1 = 'Efficacy of α-Lipoic Acid & Β-Carotene';
    const greek2 = 'Efficacy of alpha-Lipoic Acid and beta-Carotene';
    const fpGreek1 = canonicalTitleFingerprint(greek1);
    const fpGreek2 = canonicalTitleFingerprint(greek2);

    console.log('  Greek Title 1:  ', greek1);
    console.log('  Greek Title 2:  ', greek2);
    console.log('  FP Greek 1:     ', fpGreek1);
    console.log('  FP Greek 2:     ', fpGreek2);

    assert.strictEqual(fpGreek1, fpGreek2, 'Greek letters and spelled-out names must produce identical fingerprint');
    assert.strictEqual(fpGreek1, 'efficacy of alpha lipoic acid and beta carotene');

    console.log('  ✔ Zero-width chars, non-breaking spaces, and typographic quotes normalized');
    console.log('  ✔ Greek letters accurately translated to phonetic equivalents');
    console.log('  ✔ Deterministic fingerprint parity verified across engines');
  }

  console.log('\n=============================================================');
  console.log(' ALL QUERY HARDENING & UNICODE NORMALIZATION TESTS PASSED ✔');
  console.log('=============================================================');
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
