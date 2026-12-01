const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P14 DESIGN TOKENS, MOBILE & ACCESSIBILITY TESTS');
  console.log('===============================================================\n');

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  // ── Phase 1: Design tokens, typography scale & colors ──
  console.log('[Phase 1] CSS design tokens, type scale & color palette');
  const requiredTokens = [
    '--text-xs:      12px', '--text-sm:      14px', '--text-base:    16px',
    '--text-lg:      18px', '--text-xl:      22px', '--text-2xl:     28px',
    '--font-ui:', '--font-serif:',
    '--space-1:      4px', '--space-2:      8px', '--space-3:      12px',
    '--space-4:      16px', '--space-6:      24px', '--space-8:      32px', '--space-12:     48px',
    '--radius-sm:    6px', '--radius-md:    10px',
    '#1a2332', '#5a6a7e', '#0f6b6b', '#e3f2f2', '#15803d', '#b45309', '#b91c1c', '#d8dee6', '#f6f8fa'
  ];
  for (const tok of requiredTokens) {
    assert.ok(html.includes(tok), `Missing CSS token or color: ${tok}`);
  }
  assert.ok(html.includes('max-width: 72ch'), 'Manuscript preview must have max-width: 72ch');
  assert.ok(html.includes('font-size: 17px'), 'Manuscript preview body must be 17px');
  console.log('  ✔ Design tokens, type scale, palette & 72ch/17px serif preview verified');

  // ── Phase 2: Mobile header, sticky More menu, scrollable tabs, no emoji in headings ──
  console.log('\n[Phase 2] Mobile layout, Step 2 timings, and emoji-free headings');
  assert.ok(html.includes('.hdr-center, .hdr-right { display: none; }'), 'Mobile must use compact header');
  assert.ok(html.includes('id="step3-more-menu"') && html.includes('id="step4-more-menu"'), 'Step 3 & 4 sticky bars must provide a More menu');
  assert.ok(html.includes('id="step2-stage-timings"') && html.includes('id="step2-source-chips"'), 'Step 2 must show per-source chips and stage timings');
  assert.ok(!html.includes('class="processing-animation-wrapper"'), 'Decorative Step 2 SVG animation must be removed');

  const headings = [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(m => m[1]);
  for (const h of headings) {
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(h), `Heading must not contain emoji: ${h}`);
  }
  console.log('  ✔ Compact mobile header, More menus, Step 2 stage timings, and emoji-free headings verified');

  // ── Phase 3: Accessibility (labels, :focus-visible, aria-live, <a> cite links, modal Esc/Tab trap) ──
  console.log('\n[Phase 3] Accessibility & Modal Keyboard Trap');
  assert.ok(html.includes('<label for="topic-input"'), 'Topic textarea must have an associated <label>');
  assert.ok(html.includes('aria-label="Research Topic"'), 'Topic textarea must have aria-label');
  assert.ok(html.includes(':focus-visible'), ':focus-visible outline must be defined');
  assert.ok(html.includes('aria-live="polite"'), 'Progress messages must use aria-live="polite"');
  assert.ok(html.includes('role="dialog" aria-modal="true"'), 'Evaluation modal must have dialog ARIA attributes');
  assert.ok(!html.includes('<span class="cite-author-date"'), 'Citation links must be real <a> elements, not <span onclick>');

  // Test modal Escape close + renderStep2StageTimings via ES modules
  const { loadAppSandbox } = require('./helpers/load_app');
  const { ctx: context, elements, getEl, setState } = await loadAppSandbox();
  const listeners = {};
  const openerBtn = getEl('__opener');
  let focusCalled = false;
  openerBtn.focus = () => { focusCalled = true; };
  globalThis.document.activeElement = openerBtn;
  globalThis.document.addEventListener = (ev, fn) => { listeners[ev] = fn; };
  globalThis.document.removeEventListener = ev => { delete listeners[ev]; };
  const modalBackdrop = getEl('eval-modal-backdrop');
  modalBackdrop.querySelector = sel => sel === '.eval-modal-close' ? getEl('__closeBtn') : null;

  context.renderStep2StageTimings({ searchMs: 1200, dedupeMs: 40, enrichMs: 500, scoreMs: 30 });
  const timingHtml = elements.get('step2-stage-timings').innerHTML;
  assert.ok(timingHtml.includes('1.20s') && timingHtml.includes('0.50s'), `Stage timings must render cleanly: ${timingHtml}`);

  setState({ papers: [{ title: 'Test', authors: 'Dinç C', year: 2026 }], validations: [{ valid: true }], relevance: [80] });
  context.openPaperEvaluationModal(0);
  const modal = elements.get('eval-modal-backdrop');
  assert.ok(!modal.classList.contains('hidden'), 'Modal must open');
  assert.ok(typeof listeners.keydown === 'function', 'Keydown listener must be attached for Esc/Tab trap');
  listeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.ok(modal.classList.contains('hidden'), 'Escape must close modal');
  assert.strictEqual(focusCalled, true, 'Closing modal must restore focus to opener');
  console.log('  ✔ Accessibility attributes, stage timings, modal Esc close & focus restore verified\n');

  console.log('===============================================================');
  console.log(' ALL P14 DESIGN TOKENS, MOBILE & A11Y TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P14 test failed:', err);
  process.exit(1);
});
