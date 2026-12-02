// e2e/scidraft.spec.js
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBMED_XML = fs.readFileSync(path.join(ROOT, 'test/fixtures/pubmed_efetch_sample.xml'), 'utf8');
const EPMC_JSON = fs.readFileSync(path.join(ROOT, 'test/fixtures/epmc_core_sample.json'), 'utf8');

async function mockApiRoutes(page, mode = 'ok') {
  await page.route('**/api/config', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        contactEmail: 'ci@scidraft.org',
        scholarConfigured: false,
        llmConfigured: false,
        llmProvider: ''
      })
    });
  });

  await page.route('**/api/pubmed**', async route => {
    const url = route.request().url();
    if (mode === 'all-down') {
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Upstream down' }) });
    }
    if (mode === 'zero') {
      if (url.includes('endpoint=esearch')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ esearchresult: { count: '0', idlist: [] } }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/xml', body: '<PubmedArticleSet></PubmedArticleSet>' });
    }
    if (url.includes('endpoint=esearch')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ esearchresult: { count: '3', idlist: ['41513919', '43100738', '43057256'], webenv: 'MCID_CI', querykey: '1' } })
      });
    }
    if (url.includes('endpoint=efetch')) {
      return route.fulfill({ status: 200, contentType: 'application/xml', body: PUBMED_XML });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: {} }) });
  });

  await page.route('https://www.ebi.ac.uk/europepmc/**', async route => {
    if (mode === 'all-down') {
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    }
    if (mode === 'epmc-timeout') {
      return route.abort('timedout');
    }
    if (mode === 'zero') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hitCount: 0, resultList: { result: [] } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: EPMC_JSON });
  });

  await page.route('https://api.crossref.org/**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ message: { items: [] } }) });
  });

  await page.route('https://api.openalex.org/**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) });
  });

  await page.route('https://api.semanticscholar.org/**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
}

test.describe('SciDraft AI E2E', () => {
  test('1. Benchmark topic -> Step 3 -> Step 4 -> three exports', async ({ page }, testInfo) => {
    test.setTimeout(30000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

    await mockApiRoutes(page, 'ok');
    await page.goto('/');

    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');

    await expect(page.locator('#step-3')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#banner-count')).toContainText('Completed in', { timeout: 15000 });
    await expect(page.locator('#paper-cards .paper-card').first()).toBeVisible();

    await page.click('#step3-actions .btn-sticky-cta');
    await expect(page.locator('#step-4')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#paper-preview')).not.toBeEmpty();
    await expect(page.locator('#review-engine-report')).toContainText('of 6 checks passed');

    // Trigger all 3 exports sequentially, awaiting each download with a unique filename before the next click
    const [dlReviewPdf] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('#step-4 button:has-text("Download Review Draft PDF")').first().click()
    ]);
    const reviewPdfOut = testInfo.outputPath(`export-1-${dlReviewPdf.suggestedFilename()}`);
    await dlReviewPdf.saveAs(reviewPdfOut);
    expect(dlReviewPdf.suggestedFilename()).toMatch(/\.pdf$/i);
    expect(fs.statSync(reviewPdfOut).size).toBeGreaterThan(1000);

    const [dlRefsPdf] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('#step-4 button:has-text("References PDF")').first().click()
    ]);
    const refsPdfOut = testInfo.outputPath(`export-2-${dlRefsPdf.suggestedFilename()}`);
    await dlRefsPdf.saveAs(refsPdfOut);
    expect(dlRefsPdf.suggestedFilename()).toMatch(/\.pdf$/i);
    expect(fs.statSync(refsPdfOut).size).toBeGreaterThan(1000);

    const [dlWord] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('#step-4 button:has-text("Download Word (.docx)")').first().click()
    ]);
    const wordOut = testInfo.outputPath(`export-3-${dlWord.suggestedFilename()}`);
    await dlWord.saveAs(wordOut);
    expect(dlWord.suggestedFilename()).toMatch(/\.docx$/i);
    expect(fs.statSync(wordOut).size).toBeGreaterThan(1000);

    expect(new Set([
      dlWord.suggestedFilename(),
      dlReviewPdf.suggestedFilename(),
      dlRefsPdf.suggestedFilename()
    ]).size).toBe(3);
    expect(errors).toEqual([]);
  });

  test('2. All sources down -> shows Step 2 error card', async ({ page }) => {
    await mockApiRoutes(page, 'all-down');
    await page.goto('/');

    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');

    await expect(page.locator('#step2-error-box')).toBeVisible({ timeout: 15000 });
  });

  test('3. One source times out -> run completes and names it', async ({ page }) => {
    await mockApiRoutes(page, 'epmc-timeout');
    await page.goto('/');

    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');

    await expect(page.locator('#step-3')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#step3-source-chips')).toContainText('Europe PMC');
    await expect(page.locator('#step3-source-banner')).toContainText('Europe PMC');
  });

  test('4. Zero results -> helpful empty state', async ({ page }) => {
    await mockApiRoutes(page, 'zero');
    await page.goto('/');

    await page.fill('#topic-input', 'xyznonexistentbiomedicalquery12345');
    await page.click('#start-btn');

    await expect(page.locator('#step2-error-box')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#step2-error-box')).toContainText(/No Publications Found|zero matching records/i);
  });

  test('5. Mobile 390px viewport -> no horizontal overflow and sticky bar <= 25% viewport height', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApiRoutes(page, 'ok');
    await page.goto('/');

    const overflowStep1 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflowStep1).toBe(false);

    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');

    await expect(page.locator('#step-3')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#banner-count')).toContainText('Completed in', { timeout: 15000 });
    const step3Metrics = await page.evaluate(() => {
      const bar = document.getElementById('step3-actions');
      const rect = bar ? bar.getBoundingClientRect() : { height: 0 };
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        barHeight: rect.height,
        maxAllowed: window.innerHeight * 0.25
      };
    });
    expect(step3Metrics.overflow).toBe(false);
    expect(step3Metrics.barHeight).toBeGreaterThan(0);
    expect(step3Metrics.barHeight).toBeLessThanOrEqual(step3Metrics.maxAllowed);

    await page.click('#step3-actions .btn-sticky-cta');
    await expect(page.locator('#step-4')).toBeVisible({ timeout: 15000 });
    const step4Metrics = await page.evaluate(() => {
      const bar = document.getElementById('step4-actions');
      const rect = bar ? bar.getBoundingClientRect() : { height: 0 };
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        barHeight: rect.height,
        maxAllowed: window.innerHeight * 0.25
      };
    });
    expect(step4Metrics.overflow).toBe(false);
    expect(step4Metrics.barHeight).toBeGreaterThan(0);
    expect(step4Metrics.barHeight).toBeLessThanOrEqual(step4Metrics.maxAllowed);
  });
  test('6. AI provider rate limit -> truthful banner (not "no key") and working Retry', async ({ page }) => {
    test.setTimeout(60000);
    await mockApiRoutes(page, 'ok');
    // Routes registered later take precedence: report an LLM as configured.
    await page.route('**/api/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llmConfigured: true, llmProvider: 'openai_compatible', scholarConfigured: false }) }));
    let generateCalls = 0;
    let recover = false;
    await page.route('**/api/generate', async route => {
      generateCalls++;
      const body = JSON.parse(route.request().postData() || '{}');
      if (!recover) {
        return route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, contentType: 'application/json', body: JSON.stringify({ error: 'LLM provider HTTP 429', reason: 'provider_rate_limited', retryAfterSec: 1 }) });
      }
      if (body.mode === 'extract') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ extractions: body.papers.map((p, i) => ({ refId: i + 1, design: 'Retrospective cohort', authors_conclusion: 'Moderate accuracy.' })) }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        synthesis: { title: 'AI prediction in IVF: not yet ready', thesis: 'x', abstractObj: { background: 'b', objective: 'o', results: 'r', conclusion: 'c' }, intro: 'Intro text about the clinical question [1].', results: 'Models showed moderate accuracy [1].', discussion: 'Current recommendations: none retrieved.', conclusion: 'Not ready [1].' },
        grounding: { passed: true, groundedCount: 3, totalCount: 3, invalidCitations: [], numericMismatches: [], ungroundedSentences: [] },
        regenerated: false
      }) });
    });

    await page.goto('/');
    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');
    await expect(page.locator('#banner-count')).toContainText('Completed in', { timeout: 15000 });
    await page.click('#step3-actions .btn-sticky-cta');

    const preview = page.locator('#paper-preview');
    await expect(preview).toContainText('AI synthesis unavailable', { timeout: 45000 });
    await expect(preview).toContainText('rate limit');
    await expect(preview).not.toContainText('No LLM Key Configured');
    await expect(page.locator('#draft-meta-subtitle')).toContainText('AI synthesis unavailable');
    expect(generateCalls).toBeGreaterThan(1); // the client retried before giving up

    recover = true;
    await preview.locator('button:has-text("Retry AI synthesis")').click();
    await expect(preview).toContainText('AI prediction in IVF: not yet ready', { timeout: 30000 });
    await expect(preview).not.toContainText('AI synthesis unavailable');
  });

  test('7. Draft that fails source verification -> flagged sentences shown and check #6 fails', async ({ page }) => {
    test.setTimeout(45000);
    await mockApiRoutes(page, 'ok');
    await page.route('**/api/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llmConfigured: true, llmProvider: 'openai_compatible', scholarConfigured: false }) }));
    const bad = 'Infertility affects an estimated 10-15% of couples worldwide [1].';
    await page.route('**/api/generate', async route => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.mode === 'extract') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ extractions: body.papers.map((p, i) => ({ refId: i + 1, design: 'Retrospective cohort' })) }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        synthesis: { title: 'Flagged draft', abstractObj: { background: 'b', objective: 'o', results: 'r', conclusion: 'c' }, intro: bad, results: 'Models showed moderate accuracy [1].', discussion: 'Current recommendations: none retrieved.', conclusion: 'Not ready [1].' },
        grounding: { passed: false, groundedCount: 2, totalCount: 3, invalidCitations: [], numericMismatches: [{ sentence: bad, missingNumbers: ['10', '15'], citedIds: [1] }], ungroundedSentences: [bad] },
        regenerated: true, regenerationError: null
      }) });
    });
    await page.goto('/');
    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');
    await expect(page.locator('#banner-count')).toContainText('Completed in', { timeout: 15000 });
    await page.click('#step3-actions .btn-sticky-cta');
    const preview = page.locator('#paper-preview');
    await expect(preview).toContainText('failed source verification', { timeout: 20000 });
    await expect(preview.locator('mark.ungrounded-claim')).toHaveCount(1);
    await expect(page.locator('#review-engine-report')).toContainText('Unverified Claim');
  });
  test('8. Emoji replaced by line icons; Step 4 shows the waiting animation and expands a short draft', async ({ page }) => {
    test.setTimeout(45000);
    await mockApiRoutes(page, 'ok');
    await page.route('**/api/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llmConfigured: true, llmProvider: 'openai_compatible', scholarConfigured: false }) }));
    const modes = [];
    const longText = Array.from({ length: 120 }, () => 'This paragraph interprets the same evidence in more depth [1].').join(' ');
    await page.route('**/api/generate', async route => {
      const body = JSON.parse(route.request().postData() || '{}');
      modes.push(body.mode);
      await new Promise(r => setTimeout(r, 1500));
      if (body.mode === 'extract') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ extractions: body.papers.map((p, i) => ({ refId: i + 1, design: 'Retrospective cohort' })) }) });
      }
      const base = { title: 'Short draft', thesis: 't', abstractObj: { background: 'b', objective: 'o', results: 'r', conclusion: 'c' }, intro: 'Intro [1].', results: 'Results [1].', discussion: 'Current recommendations: No society guideline addressing this question was retrieved.', conclusion: 'Not ready.' };
      const grounding = { passed: true, groundedCount: 3, totalCount: 3, invalidCitations: [], numericMismatches: [], ungroundedSentences: [], claimMismatches: [], plausibilityOmissions: [] };
      if (body.mode === 'synthesize') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ synthesis: base, grounding, regenerated: false, expanded: false, bodyWords: 12 }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ synthesis: { ...base, title: 'Expanded draft', results: longText }, grounding, expanded: true, bodyWords: 980 }) });
    });

    await page.goto('/');
    const leftover = await page.evaluate(() => {
      const re = /[\u{1F300}-\u{1FAFF}\u2600-\u26FF\u2705\u274C\u2B55]/u;
      return [...document.querySelectorAll('body *')].filter(el => el.offsetParent !== null && [...el.childNodes].some(n => n.nodeType === 3 && re.test(n.nodeValue))).map(el => el.textContent.trim().slice(0, 40));
    });
    expect(leftover).toEqual([]);
    expect(await page.locator('svg.ic').count()).toBeGreaterThan(5);

    await page.fill('#topic-input', 'Are current AI models ready to predict IVF outcomes?');
    await page.click('#start-btn');
    await expect(page.locator('#banner-count')).toContainText('Completed in', { timeout: 15000 });
    await page.click('#step3-actions .btn-sticky-cta');
    await expect(page.locator('.gen-progress')).toBeVisible();
    await expect(page.locator('.gen-steps li')).toHaveCount(4);
    await expect(page.locator('.gen-steps li.active')).toHaveCount(1);
    await expect(page.locator('#paper-preview')).toContainText('Expanded draft', { timeout: 30000 });
    expect(modes).toContain('expand');
  });
});
