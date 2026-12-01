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
});
