const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P15 DOCS, EXPLAINER & 3.0.0 RELEASE TESTS');
  console.log('===============================================================\n');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  assert.strictEqual(pkg.version, '3.0.0', 'package.json version must be 3.0.0');
  assert.ok(changelog.includes('## [3.0.0]'), 'CHANGELOG.md must have 3.0.0 entry');
  for (let i = 1; i <= 15; i++) {
    const code = `P${String(i).padStart(2, '0')}`;
    assert.ok(changelog.includes(code), `CHANGELOG.md must include ${code}`);
  }
  console.log('  ✔ package.json v3.0.0 and CHANGELOG.md (P01–P15) verified');

  assert.ok(readme.includes('## How Sources Are Verified'), 'README.md must include How Sources Are Verified section');
  assert.ok(readme.includes('## Limitations'), 'README.md must include Limitations section');
  assert.ok(!/100%\s*Parity|Publication-Grade|Published-Grade|4-Database/i.test(readme), 'README.md must not contain overstated v2 claims');
  console.log('  ✔ README.md sections and honest claims verified');

  assert.ok(!/Published-Grade|Publication-Grade/i.test(html), 'index.html must not contain Published-Grade or Publication-Grade');
  assert.ok(html.includes('v3.0'), 'index.html must show v3.0');
  assert.ok(html.includes('id="step1-explainer"'), 'Step 1 must include first-run explainer');
  assert.ok(html.includes('What it searches:') && html.includes('What the AI writes (and doesn\'t):') && html.includes('Expert verification required:'), 'Explainer must cover all 3 required points');
  console.log('  ✔ index.html title, header, v3.0 badge, and 3-point explainer verified\n');

  console.log('===============================================================');
  console.log(' ALL P15 DOCS, EXPLAINER & RELEASE TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests();
