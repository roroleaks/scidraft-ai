const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pdfFonts = require('../lib/pdf_fonts.js');

const ROOT = path.join(__dirname, '..');

function createInstrumentedJsPdf(marginPt) {
  const calls = [];
  const vfs = new Map();
  const fonts = [];

  class MockJsPDF {
    constructor() {
      this._pw = 595.28;
      this._ph = 841.89;
      this._fontSize = 10;
      this._fontName = 'helvetica';
      this._fontStyle = 'normal';
      this._pages = [1];
      this._curPage = 1;
      this.internal = {
        pageSize: {
          getWidth: () => this._pw,
          getHeight: () => this._ph
        },
        getNumberOfPages: () => this._pages.length
      };
    }
    addFileToVFS(name, b64) { vfs.set(name, b64); }
    addFont(file, family, style) { fonts.push({ file, family, style }); }
    setFont(name, style) { this._fontName = name; this._fontStyle = style || 'normal'; }
    setFontSize(sz) { this._fontSize = Number(sz) || 10; }
    setTextColor() {}
    setFillColor() {}
    setDrawColor() {}
    setLineWidth() {}
    rect() {}
    line() {}
    link() {}
    addPage() { this._pages.push(this._pages.length + 1); this._curPage = this._pages.length; }
    setPage(n) { this._curPage = n; }
    save() {}
    _measureWidth(str) {
      // Conservative NotoSans average advance (~0.52 * fontSize per char, slightly wider for uppercase/bold)
      const factor = this._fontStyle === 'bold' ? 0.55 : 0.50;
      return String(str || '').length * this._fontSize * factor;
    }
    splitTextToSize(text, maxWidth) {
      const paragraphs = String(text || '').split('\n');
      const out = [];
      for (const para of paragraphs) {
        const words = para.split(/\s+/).filter(Boolean);
        if (!words.length) { out.push(''); continue; }
        let cur = '';
        for (const w of words) {
          const cand = cur ? `${cur} ${w}` : w;
          if (this._measureWidth(cand) <= maxWidth) {
            cur = cand;
          } else {
            if (cur) out.push(cur);
            if (this._measureWidth(w) > maxWidth) {
              // Break overly long token cleanly within maxWidth
              let chunk = '';
              for (const ch of w) {
                if (this._measureWidth(chunk + ch) > maxWidth && chunk) {
                  out.push(chunk);
                  chunk = ch;
                } else {
                  chunk += ch;
                }
              }
              cur = chunk;
            } else {
              cur = w;
            }
          }
        }
        if (cur) out.push(cur);
      }
      return out.length ? out : [''];
    }
    text(str, x, y, opts = {}) {
      const s = String(str || '');
      const w = this._measureWidth(s);
      const align = opts?.align || 'left';
      let leftX = x;
      let rightX = x + w;
      if (align === 'center') {
        leftX = x - w / 2;
        rightX = x + w / 2;
      } else if (align === 'right') {
        leftX = x - w;
        rightX = x;
      }
      calls.push({
        page: this._curPage,
        text: s,
        x,
        y,
        align,
        width: w,
        leftX,
        rightX,
        fontName: this._fontName,
        fontStyle: this._fontStyle,
        fontSize: this._fontSize,
        margin: marginPt,
        pageWidth: this._pw
      });
    }
  }

  return { MockJsPDF, calls, vfs, fonts };
}

const { loadAppSandbox } = require('./helpers/load_app');

async function loadSandbox(MockJsPDF) {
  const { ctx, html, setState } = await loadAppSandbox({ jspdf: { jsPDF: MockJsPDF } });
  return { context: ctx, html, setState };
}

async function runTests() {
  console.log('===============================================================');
  console.log(' STARTING P13 UNICODE PDF & TYPOGRAPHY BOUNDS TESTS');
  console.log('===============================================================\n');

  // ── Phase 1: Bundled NotoSans TTF & unified Word/PDF font family ──
  console.log('[Phase 1] Bundled NotoSans TTF & Word/PDF typeface alignment');
  assert.strictEqual(pdfFonts.family, 'NotoSans');
  assert.ok(pdfFonts.regular && pdfFonts.regular.length > 10000, 'NotoSans-Regular base64 must be bundled');
  assert.ok(pdfFonts.bold && pdfFonts.bold.length > 10000, 'NotoSans-Bold base64 must be bundled');
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'fonts', 'NotoSans-Regular.ttf')));
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'fonts', 'NotoSans-Bold.ttf')));

  const { MockJsPDF, calls, vfs, fonts } = createInstrumentedJsPdf(72);
  const { context, html, setState } = await loadSandbox(MockJsPDF);

  const wordSrc = fs.readFileSync(path.join(ROOT, 'lib/export/word.js'), 'utf8');
  const pdfSrc = fs.readFileSync(path.join(ROOT, 'lib/export/pdf.js'), 'utf8');
  assert.ok(html.includes('lib/pdf_fonts.js'), 'index.html must load lib/pdf_fonts.js');
  assert.ok(wordSrc.includes('font: "Noto Sans"'), 'Word export must use Noto Sans to match PDF');
  assert.ok(!pdfSrc.includes("doc.setFont('times'"), 'PDF exports must not use WinAnsi Times font');
  console.log('  ✔ NotoSans Regular/Bold TTFs bundled and aligned with Word export');

  // ── Phase 2: Headless PDF generation & strict margin/bounds + Unicode check ──
  console.log('\n[Phase 2] Headless exportPaperPDF() & exportReferencesPDF() bounds + Unicode check');
  const unicodePapers = [
    {
      title: 'Comparative performance of LLM-based systems in predicting IVF outcomes',
      authors: 'Dinç C, Öz ÖF, Doğan S, Mendilcioğlu İ, İnanç K',
      journal: 'Journal of Assisted Reproduction and Genetics',
      journalAbbrev: 'J Assist Reprod Genet',
      year: 2026,
      volume: '43',
      issue: '3',
      pages: '731-739',
      doi: '10.1007/s10815-025-03793-y',
      pmid: '41513919',
      abstract: 'Across 1,473 cycles, AUC was 0.68-0.71 for predicting live birth outcomes.'
    }
  ];

  const topicStr = 'Are current AI models ready to predict IVF outcomes across Doğan, Mendilcioğlu, and İnanç cohorts?';
  const genPaper = new context.PaperGenerator(topicStr, unicodePapers, { articleType: 'commentary' }).generate();
  setState({
    topic: topicStr,
    selectedSources: ['pubmed'],
    papers: unicodePapers,
    activePapers: unicodePapers,
    validations: [{ valid: true, status: 'MEDLINE' }],
    relevance: [95],
    paper: genPaper
  });

  // 2a. Review Draft PDF (72pt margin)
  await context.exportPaperPDF();
  assert.ok(vfs.has('NotoSans-Regular.ttf') && vfs.has('NotoSans-Bold.ttf'), 'Both NotoSans TTFs must be registered in jsPDF VFS');
  assert.ok(fonts.some(f => f.family === 'NotoSans' && f.style === 'normal'));
  assert.ok(fonts.some(f => f.family === 'NotoSans' && f.style === 'bold'));

  const paperPdfCalls = calls.splice(0, calls.length);
  assert.ok(paperPdfCalls.length > 10, 'exportPaperPDF must render content');
  assert.ok(paperPdfCalls.some(c => c.text.includes('Draft generated with SciDraft. Verify all content before submission.')), 'Header note must be present in Review PDF');
  assert.ok(paperPdfCalls.every(c => !/Scientific Review Engine Certified|Publication-Ready/i.test(c.text)), 'No certification line allowed in Review PDF');
  assert.ok(paperPdfCalls.some(c => c.text.includes('Doğan') || c.text.includes('Mendilcioğlu') || c.text.includes('İnanç')), 'Turkish Unicode names must be preserved in Review PDF');

  for (const c of paperPdfCalls) {
    assert.ok(!/[✔✓✅⚠️❌🔬📄📚🛡️]/.test(c.text), `Emoji/glyph leaked into Review PDF: "${c.text}"`);
    assert.strictEqual(c.fontName, 'NotoSans', `All Review PDF text must use NotoSans, got ${c.fontName} on "${c.text}"`);
    assert.ok(c.leftX >= 72 - 0.5, `Review PDF text exceeded left margin (${c.leftX} < 72): "${c.text}"`);
    assert.ok(c.rightX <= c.pageWidth - 72 + 0.5, `Review PDF text exceeded right margin (${c.rightX} > ${c.pageWidth - 72}): "${c.text}"`);
  }
  console.log(`  ✔ exportPaperPDF: ${paperPdfCalls.length} text calls verified strictly within [72, ${(595.28 - 72).toFixed(2)}] pt bounds`);

  // 2b. References PDF (45pt margin)
  await context.exportReferencesPDF();
  const refPdfCalls = calls.splice(0, calls.length);
  assert.ok(refPdfCalls.length > 5, 'exportReferencesPDF must render content');
  assert.ok(refPdfCalls.some(c => c.text.includes('Draft generated with SciDraft. Verify all content before submission.')), 'Header note must be present in References PDF');
  assert.ok(refPdfCalls.some(c => c.text.includes('Mendilcioğlu') && c.text.includes('İnanç')), 'Turkish Unicode authors must render in References PDF');

  for (const c of refPdfCalls) {
    assert.ok(!/[✔✓✅⚠️❌🔬📄📚🛡️]/.test(c.text), `Emoji/glyph leaked into References PDF: "${c.text}"`);
    assert.strictEqual(c.fontName, 'NotoSans', `All References PDF text must use NotoSans`);
    assert.ok(c.leftX >= 45 - 0.5, `References PDF text exceeded left margin (${c.leftX} < 45): "${c.text}"`);
    assert.ok(c.rightX <= c.pageWidth - 45 + 0.5, `References PDF text exceeded right margin (${c.rightX} > ${c.pageWidth - 45}): "${c.text}"`);
  }
  console.log(`  ✔ exportReferencesPDF: ${refPdfCalls.length} text calls verified strictly within [45, ${(595.28 - 45).toFixed(2)}] pt bounds\n`);

  console.log('===============================================================');
  console.log(' ALL P13 UNICODE PDF & TYPOGRAPHY BOUNDS TESTS PASSED ✔');
  console.log('===============================================================');
}

runTests().catch(err => {
  console.error('❌ P13 test failed:', err);
  process.exit(1);
});
