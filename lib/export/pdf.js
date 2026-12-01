// Unicode PDF export (NotoSans TTF)
import { STATE } from '../state.js';
import { cleanHtmlText, esc } from '../parse/text.js';
import { getActiveDatabasesLabel } from '../parse/papers.js';
import { classifyStudyDesign } from '../score.js';
import { getFullTextInfo } from '../search/fetchers.js';
import { computeAuthorYearSuffixes, repositionAuthorDateCitations, repositionVancouverCitations, formatInTextCitation, toUnicodeSuperscript } from '../cite.js';

export function stripExportEmojis(str) {
  return String(str || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, '')
    .replace(/[✔✓✅⚠️❌🔬📄📚🛡️🌐🔍📊🚫]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function registerUnicodePdfFont(doc) {
  const fonts = (typeof SciDraftPdfFonts !== 'undefined' && SciDraftPdfFonts) ? SciDraftPdfFonts : null;
  if (fonts && fonts.regular && typeof doc.addFileToVFS === 'function' && typeof doc.addFont === 'function') {
    doc.addFileToVFS('NotoSans-Regular.ttf', fonts.regular);
    doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
    if (fonts.bold) {
      doc.addFileToVFS('NotoSans-Bold.ttf', fonts.bold);
      doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
    }
    return 'NotoSans';
  }
  return 'helvetica';
}

export function setPdfFont(doc, fontFamily, weight = 'normal') {
  const safeWeight = (weight === 'bold' || weight === 'bolditalic') ? 'bold' : 'normal';
  doc.setFont(fontFamily, safeWeight);
}

// ═══════════════════════════════════════════════════════════════
// PDF EXPORT — PAPER (UNICODE VECTOR STYLING — NOTO SANS)
// ═══════════════════════════════════════════════════════════════
export async function exportPaperPDF(){
  if(!STATE.paper) return;
  const s4Alert = document.getElementById('step4-alert');
  if(s4Alert) s4Alert.classList.add('hidden');

  try {
    const { jsPDF } = window.jspdf;
    if(!jsPDF) throw new Error('PDF generator library (jsPDF) is not loaded.');

    // 1-inch (72pt) margins on standard A4 (595.28 x 841.89 pt)
    const doc = new jsPDF('p', 'pt', 'a4');
    const pdfFont = registerUnicodePdfFont(doc);
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const margin = 72; // Exact 1-inch (72pt)
    const ml = margin, mr = margin, mt = margin, mb = margin;
    const cw = pw - ml - mr; // 451.28 pt content width
    let y = mt;

    const bodyFontSize = 10;
    const bodyLineHeight = bodyFontSize * 1.35; // 1.35 line spacing = 13.5pt

    const addPage = () => {
      doc.addPage();
      y = mt;
    };

    const checkSpace = (neededHeight) => {
      if (y + neededHeight > ph - mb) {
        addPage();
      }
    };

    const sHead = (txt) => {
      checkSpace(48);
      y += 8;
      doc.setFontSize(12);
      setPdfFont(doc, pdfFont, 'bold');
      doc.setTextColor(15, 107, 107);
      const ls = doc.splitTextToSize(stripExportEmojis(txt), cw);
      ls.forEach(l => {
        doc.text(l, ml, y);
        y += 15;
      });
      doc.setDrawColor(210, 225, 225);
      doc.setLineWidth(0.5);
      doc.line(ml, y - 2, pw - mr, y - 2);
      y += 6;
    };

    const subHead = (txt) => {
      checkSpace(42);
      y += 6;
      doc.setFontSize(10.5);
      setPdfFont(doc, pdfFont, 'bold');
      doc.setTextColor(35, 45, 55);
      const ls = doc.splitTextToSize(stripExportEmojis(txt), cw);
      ls.forEach(l => {
        doc.text(l, ml, y);
        y += 13.5;
      });
      y += 4;
    };

    const paper = STATE.paper, abs = paper.abstractObj;
    const activePapers = STATE.activePapers || STATE.papers;
    const style = STATE.citationStyle || 'vancouver';
    const citeStyleLabel = style === 'apa' ? 'APA (7th Edition)' : style === 'harvard' ? 'Harvard (Cite Them Right)' : 'Vancouver (ICMJE)';
    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const suffixMap = (style === 'apa' || style === 'harvard') ? computeAuthorYearSuffixes(activePapers) : null;

    // Title page header banner (wrapped strictly within content width)
    doc.setFillColor(15, 107, 107);
    doc.rect(0, 0, pw, 38, 'F');
    doc.setFontSize(8.5);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(255, 255, 255);
    const leftBanner = doc.splitTextToSize('SciDraft AI — Literature Review Draft', cw * 0.55)[0] || '';
    const rightBanner = doc.splitTextToSize(`Citation: ${citeStyleLabel}`, cw * 0.42)[0] || '';
    doc.text(leftBanner, ml, 24);
    doc.text(rightBanner, pw - mr, 24, { align: 'right' });

    y = mt + 8;
    doc.setFontSize(15);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(15, 45, 55);
    const tl = doc.splitTextToSize(stripExportEmojis(paper.title), cw);
    tl.forEach(l => {
      doc.text(l, pw / 2, y, { align: 'center' });
      y += 19;
    });
    y += 4;

    const srcLabel = getActiveDatabasesLabel(STATE.selectedSources);
    doc.setFontSize(8.5);
    setPdfFont(doc, pdfFont, 'normal');
    doc.setTextColor(70, 80, 90);
    const metaStr = stripExportEmojis(`Generated: ${today} | Sources: ${srcLabel} | Deduplication: ${STATE.duplicatesRemoved || 0} excluded | Filter: last ${STATE.yearRange < 99 ? STATE.yearRange + ' years' : 'all time'}`);
    doc.splitTextToSize(metaStr, cw).forEach(l => {
      doc.text(l, pw / 2, y, { align: 'center' });
      y += 12;
    });

    const styleStr = stripExportEmojis(`Citation Style: ${citeStyleLabel} | SciDraft AI`);
    doc.splitTextToSize(styleStr, cw).forEach(l => {
      doc.text(l, pw / 2, y, { align: 'center' });
      y += 12;
    });

    // Required verification header note (no certification claims)
    doc.setFontSize(8.5);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(15, 107, 107);
    doc.splitTextToSize('Draft generated with SciDraft. Verify all content before submission.', cw).forEach(l => {
      doc.text(l, pw / 2, y, { align: 'center' });
      y += 12;
    });

    y += 4;
    doc.setDrawColor(15, 107, 107);
    doc.setLineWidth(0.6);
    doc.line(ml, y, pw - mr, y);
    y += 16;

    // Structured Abstract Section
    sHead('STRUCTURED ABSTRACT');
    const absFields = [
      ['Background: ', abs.background],
      ['Objective: ', abs.objective],
      ['Methods: ', abs.methods],
      ['Results: ', abs.results],
      ['Conclusion: ', abs.conclusion]
    ];

    absFields.forEach(([lbl, txt]) => {
      checkSpace(32);
      doc.setFontSize(10);
      setPdfFont(doc, pdfFont, 'bold');
      doc.setTextColor(15, 45, 55);
      doc.text(lbl, ml, y);
      y += 12;

      let formatted = String(txt || '');
      if (style === 'apa' || style === 'harvard') {
        formatted = repositionAuthorDateCitations(formatted).replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, n) => {
          const parts = n.split(',').map(s => parseInt(s.trim(), 10)).filter(num => !isNaN(num));
          const zeroBased = parts.map(num => num - 1).filter(idx => idx >= 0 && idx < activePapers.length);
          return formatInTextCitation(zeroBased, style, activePapers, suffixMap);
        });
      } else {
        formatted = repositionVancouverCitations(formatted).replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, n) => {
          const parts = n.split(',').map(s => s.trim()).filter(Boolean);
          const cleanNums = [...new Set(parts)].join(',');
          return toUnicodeSuperscript(cleanNums);
        });
      }

      setPdfFont(doc, pdfFont, 'normal');
      doc.setFontSize(bodyFontSize);
      doc.setTextColor(35, 40, 45);
      const clean = stripExportEmojis(cleanHtmlText(formatted));
      const bl = doc.splitTextToSize(clean, cw);
      bl.forEach(l => {
        checkSpace(bodyLineHeight);
        doc.text(l, ml, y);
        y += bodyLineHeight;
      });
      y += 4;
    });

    y += 4;
    setPdfFont(doc, pdfFont, 'normal');
    doc.setFontSize(9);
    doc.setTextColor(70, 80, 90);
    const kwl = doc.splitTextToSize(stripExportEmojis('Keywords: ' + paper.keywords.join('; ')), cw);
    kwl.forEach(l => {
      checkSpace(12);
      doc.text(l, ml, y);
      y += 12;
    });
    doc.setDrawColor(210, 225, 225);
    doc.setLineWidth(0.5);
    y += 4;
    doc.line(ml, y, pw - mr, y);
    y += 12;

    const printParagraph = (paraText) => {
      const cleanPara = stripExportEmojis(cleanHtmlText(paraText.trim()));
      if(!cleanPara) return;
      if(/^\d+\.\d+\s/.test(cleanPara) && cleanPara.length < 120){
        subHead(cleanPara);
        return;
      }

      let renderedText = cleanPara;
      if (style === 'apa' || style === 'harvard') {
        renderedText = repositionAuthorDateCitations(cleanPara).replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, n) => {
          const parts = n.split(',').map(s => parseInt(s.trim(), 10)).filter(num => !isNaN(num));
          const zeroBased = parts.map(num => num - 1).filter(idx => idx >= 0 && idx < activePapers.length);
          return formatInTextCitation(zeroBased, style, activePapers, suffixMap);
        });
      } else {
        renderedText = repositionVancouverCitations(cleanPara).replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, n) => {
          const parts = n.split(',').map(s => s.trim()).filter(Boolean);
          const cleanNums = [...new Set(parts)].join(',');
          return toUnicodeSuperscript(cleanNums);
        });
      }

      setPdfFont(doc, pdfFont, 'normal');
      doc.setFontSize(bodyFontSize);
      doc.setTextColor(25, 25, 25);
      const ls = doc.splitTextToSize(renderedText, cw);
      ls.forEach(l => {
        checkSpace(bodyLineHeight);
        doc.text(l, ml, y);
        y += bodyLineHeight;
      });
      y += 6;
    };

    const SECTS = [
      ['1. INTRODUCTION', paper.intro],
      ['2. METHODS', paper.methods],
      ['3. RESULTS', paper.results],
      ['4. DISCUSSION', paper.discussion],
      ['5. CONCLUSION', paper.conclusion]
    ];

    SECTS.forEach(([heading, content]) => {
      sHead(heading);
      String(content || '').split('\n\n').forEach(p => printParagraph(p));
    });

    // REFERENCES Section
    addPage();
    sHead(`REFERENCES (${citeStyleLabel.toUpperCase()})`);
    setPdfFont(doc, pdfFont, 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(25, 25, 25);

    paper.references.forEach(r => {
      const cleanRef = stripExportEmojis(cleanHtmlText(r.text));
      const ls = doc.splitTextToSize(cleanRef, cw - 14);
      ls.forEach((l, li) => {
        checkSpace(12.5);
        doc.text(l, ml + (li > 0 ? 14 : 0), y);
        y += 12.5;
      });
      y += 5;
    });

    // Headers & Footers on every page
    const tot = doc.internal.getNumberOfPages();
    for(let i = 1; i <= tot; i++){
      doc.setPage(i);

      if (i > 1) {
        doc.setFontSize(8);
        setPdfFont(doc, pdfFont, 'normal');
        doc.setTextColor(100, 115, 125);
        const hdrLeft = doc.splitTextToSize('SciDraft AI · Draft (Verify before submission)', cw * 0.48)[0] || '';
        const hdrRight = doc.splitTextToSize(stripExportEmojis(paper.title), cw * 0.48)[0] || '';
        doc.text(hdrLeft, ml, 44);
        doc.text(hdrRight, pw - mr, 44, { align: 'right' });
        doc.setDrawColor(210, 225, 225);
        doc.setLineWidth(0.5);
        doc.line(ml, 49, pw - mr, 49);
      }

      doc.setDrawColor(210, 225, 225);
      doc.setLineWidth(0.5);
      doc.line(ml, ph - 48, pw - mr, ph - 48);
      doc.setFontSize(8);
      setPdfFont(doc, pdfFont, 'normal');
      doc.setTextColor(90, 105, 115);
      const ftrLeft = doc.splitTextToSize('SciDraft AI · Educational & Research Use Only', cw * 0.38)[0] || '';
      const ftrRight = doc.splitTextToSize('copyrights@Raouf Roshdy2026', cw * 0.34)[0] || '';
      doc.text(ftrLeft, ml, ph - 32);
      doc.text(`Page ${i} of ${tot}`, pw / 2, ph - 32, { align: 'center' });
      doc.text(ftrRight, pw - mr, ph - 32, { align: 'right' });
    }

    doc.save(`AI_Literature_Review_${STATE.topic.replace(/\s+/g, '_').substring(0, 32)}_${style}.pdf`);
  } catch(err){
    console.error('PDF Export Error:', err);
    if(s4Alert){
      s4Alert.className = 'alert-box alert-error';
      s4Alert.innerHTML = `
        <div class="alert-title">❌ Literature Review Draft PDF Export Failed</div>
        <div class="alert-reason"><strong>Reason:</strong> ${esc(err.message || 'Browser encountered an issue rendering the review draft PDF.')}</div>
        <div class="alert-advice">💡 Check browser permissions for downloading files, or try exporting the Word (.docx) document.</div>
        <div class="alert-actions">
          <button class="alert-btn alert-btn-primary" onclick="exportPaperPDF()">🔄 Retry Export</button>
          <button class="alert-btn alert-btn-secondary" onclick="document.getElementById('step4-alert').classList.add('hidden')">✕ Dismiss</button>
        </div>
      `;
      s4Alert.classList.remove('hidden');
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// PDF EXPORT — REFERENCES & VERIFICATION MATRIX (ACADEMIC TABLE)
// ═══════════════════════════════════════════════════════════════
export async function exportReferencesPDF(){
  if(!STATE.paper) return;
  const s4Alert = document.getElementById('step4-alert');
  if(s4Alert) s4Alert.classList.add('hidden');

  try {
    const { jsPDF } = window.jspdf;
    if(!jsPDF) throw new Error('PDF generator library (jsPDF) is not loaded.');

    // Academic grade vector tabular styling on A4 (595.28 x 841.89 pt)
    const doc = new jsPDF('p', 'pt', 'a4');
    const pdfFont = registerUnicodePdfFont(doc);
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const margin = 45; // Clean margins for multi-page tabular audit report
    const ml = margin, mr = margin, mt = 48, mb = 45;
    const cw = pw - ml - mr; // 505.28 pt
    let y = mt;

    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const style = STATE.citationStyle || 'vancouver';
    const citeStyleLabel = style === 'apa' ? 'APA (7th Edition)' : style === 'harvard' ? 'Harvard' : 'Vancouver (ICMJE)';

    // Fixed Column Widths (8%, 50%, 18%, 14%, 10%)
    const colWidths = [
      cw * 0.08, // Col 1: [#] (8%)
      cw * 0.50, // Col 2: Vancouver Citation (50%)
      cw * 0.18, // Col 3: Study Design (18%)
      cw * 0.14, // Col 4: Relevance Score & Badges (14%)
      cw * 0.10  // Col 5: Verification Status (10%)
    ];

    const colX = [
      ml,
      ml + colWidths[0],
      ml + colWidths[0] + colWidths[1],
      ml + colWidths[0] + colWidths[1] + colWidths[2],
      ml + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3]
    ];

    const headerHeight = 22;

    const renderTableHeader = (headerY) => {
      doc.setFillColor(227, 242, 242);
      doc.rect(ml, headerY, cw, headerHeight, 'F');
      doc.setDrawColor(15, 107, 107);
      doc.setLineWidth(0.6);
      doc.rect(ml, headerY, cw, headerHeight, 'S');

      // Grid dividers
      doc.setDrawColor(180, 215, 215);
      doc.setLineWidth(0.4);
      for (let c = 1; c < colX.length; c++) {
        doc.line(colX[c], headerY, colX[c], headerY + headerHeight);
      }

      doc.setFontSize(8.5);
      setPdfFont(doc, pdfFont, 'bold');
      doc.setTextColor(15, 107, 107);
      const textY = headerY + 14.5;
      doc.text(doc.splitTextToSize('#', colWidths[0] - 6)[0] || '#', colX[0] + 4, textY);
      doc.text(doc.splitTextToSize(`Reference (${citeStyleLabel})`, colWidths[1] - 6)[0] || 'Reference', colX[1] + 4, textY);
      doc.text(doc.splitTextToSize('Study Design', colWidths[2] - 6)[0] || 'Design', colX[2] + 4, textY);
      doc.text(doc.splitTextToSize('Score', colWidths[3] - 6)[0] || 'Score', colX[3] + 4, textY);
      doc.text(doc.splitTextToSize('Status', colWidths[4] - 6)[0] || 'Status', colX[4] + 4, textY);
    };

    // Top banner
    doc.setFillColor(15, 107, 107);
    doc.rect(0, 0, pw, 36, 'F');
    doc.setFontSize(8.5);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(255, 255, 255);
    doc.text(doc.splitTextToSize('SciDraft AI — References & Verification Report', cw * 0.62)[0] || '', ml, 22);
    doc.text(doc.splitTextToSize(`Format: ${citeStyleLabel}`, cw * 0.35)[0] || '', pw - mr, 22, { align: 'right' });

    y = mt + 8;
    doc.setFontSize(14);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(15, 45, 55);
    const hl = doc.splitTextToSize(stripExportEmojis(`Bibliographic References & Appraisal: ${STATE.topic}`), cw);
    hl.forEach(l => { doc.text(l, pw / 2, y, { align: 'center' }); y += 17; });
    y += 2;

    doc.setFontSize(8);
    setPdfFont(doc, pdfFont, 'normal');
    doc.setTextColor(90, 100, 110);
    const pdfSrc = getActiveDatabasesLabel(STATE.selectedSources);
    const refMeta = stripExportEmojis(`SciDraft AI | Citation Style: ${citeStyleLabel} | Generated: ${today} | Source: ${pdfSrc}`);
    doc.splitTextToSize(refMeta, cw).forEach(l => { doc.text(l, pw / 2, y, { align: 'center' }); y += 11; });

    doc.setFontSize(8);
    setPdfFont(doc, pdfFont, 'bold');
    doc.setTextColor(15, 107, 107);
    doc.splitTextToSize('Draft generated with SciDraft. Verify all content before submission.', cw).forEach(l => {
      doc.text(l, pw / 2, y, { align: 'center' });
      y += 11;
    });
    y += 4;
    doc.setDrawColor(15, 107, 107);
    doc.setLineWidth(0.5);
    doc.line(ml, y, pw - mr, y);
    y += 14;

    // Render initial table header
    renderTableHeader(y);
    y += headerHeight;

    const padX = 4;
    const padY = 5;
    const descenderSafety = 6; // Safety margin of at least 6pt per cell to accommodate descending letters (g, j, p, q, y)

    // Soft word-break helper for DOIs, URLs, and long unbroken sequences in table cells:
    const wrapLongStringForPdf = (str) => {
      if (!str || typeof str !== 'string') return '';
      return str.replace(/\S{28,}/g, (match) => {
        return match.replace(/([/\-])(?=[^\s])/g, '$1 ');
      });
    };

    STATE.paper.references.forEach((r, i) => {
      const origPaper = r.paper || STATE.papers[r.origIdx !== undefined ? r.origIdx : i];
      const pct = STATE.relevance[r.origIdx !== undefined ? r.origIdx : i] || 0;
      const val = STATE.validations[r.origIdx !== undefined ? r.origIdx : i] || {};
      const design = classifyStudyDesign(origPaper);
      const ft = getFullTextInfo(origPaper);

      // Col 1 text
      doc.setFontSize(8);
      setPdfFont(doc, pdfFont, 'bold');
      const numLabel = (r.num !== null && r.num !== undefined) ? `${r.num}.` : `${i + 1}.`;
      const lines1 = doc.splitTextToSize(numLabel, colWidths[0] - (2 * padX));

      // Col 2 text (citation text wrapping with soft breaks for long DOIs and URLs)
      doc.setFontSize(8);
      setPdfFont(doc, pdfFont, 'normal');
      const cleanRefText = wrapLongStringForPdf(stripExportEmojis(cleanHtmlText(r.text.replace(/^\d+\.\s*/, ''))));
      const lines2 = doc.splitTextToSize(cleanRefText, colWidths[1] - (2 * padX));

      // Col 3 text (Study design & access)
      doc.setFontSize(7.5);
      const designText = wrapLongStringForPdf(stripExportEmojis(`${design.name}\n(${ft.label})`));
      const lines3 = doc.splitTextToSize(designText, colWidths[2] - (2 * padX));

      // Col 4 text (Relevance score & badges)
      doc.setFontSize(7.5);
      const scoreBadgeText = wrapLongStringForPdf(stripExportEmojis(`${pct}%\n${origPaper?.badge === 'cross-verified' ? 'Cross-Verified' : (origPaper?.source || 'Verified')}`));
      const lines4 = doc.splitTextToSize(scoreBadgeText, colWidths[3] - (2 * padX));

      // Col 5 text (Verification status)
      doc.setFontSize(7.5);
      const statusText = wrapLongStringForPdf(stripExportEmojis(val.valid ? (val.status || 'PMID (source)') : (val.status || 'Unverified')));
      const lines5 = doc.splitTextToSize(statusText, colWidths[4] - (2 * padX));

      // Font metrics line heights (fontSize * 1.35)
      const lh8 = 8 * 1.35;    // 10.8pt
      const lh75 = 7.5 * 1.35; // 10.125pt

      // Compute exact bounding box using font metrics: lineCount * (fontSize * 1.35) + 2 * padY + descenderSafety (>= 6pt)
      const h1 = lines1.length * lh8;
      const h2 = lines2.length * lh8;
      const h3 = lines3.length * lh75;
      const h4 = lines4.length * lh75;
      const h5 = lines5.length * lh75;
      const maxContentH = Math.max(h1, h2, h3, h4, h5);
      const rowH = Math.max(20, Math.ceil(maxContentH + (2 * padY) + descenderSafety));

      // Row containment check: preserve full row across page breaks
      if (y + rowH > ph - mb) {
        doc.addPage();
        y = mt;
        renderTableHeader(y);
        y += headerHeight;
      }

      // Alternating row background
      if (i % 2 === 0) {
        doc.setFillColor(248, 252, 252);
        doc.rect(ml, y, cw, rowH, 'F');
      }

      // Cell borders
      doc.setDrawColor(215, 225, 225);
      doc.setLineWidth(0.4);
      doc.rect(ml, y, cw, rowH, 'S');
      for (let c = 1; c < colX.length; c++) {
        doc.line(colX[c], y, colX[c], y + rowH);
      }

      // Draw Col 1 text
      setPdfFont(doc, pdfFont, 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 107, 107);
      lines1.forEach((l, idx) => doc.text(l, colX[0] + padX, y + padY + 8 + (idx * lh8)));

      // Draw Col 2 text
      setPdfFont(doc, pdfFont, 'normal');
      doc.setFontSize(8);
      doc.setTextColor(25, 25, 25);
      lines2.forEach((l, idx) => doc.text(l, colX[1] + padX, y + padY + 8 + (idx * lh8)));

      // Clickable DOI/PMID link annotation over Column 2 reference cell
      const resolverUrl = origPaper?.doi
        ? (origPaper.doi.startsWith('http') ? origPaper.doi : `https://doi.org/${origPaper.doi.replace(/^doi:\s*/i, '')}`)
        : origPaper?.pmid
        ? `https://pubmed.ncbi.nlm.nih.gov/${origPaper.pmid}/`
        : null;

      if (resolverUrl && typeof doc.link === 'function') {
        doc.link(colX[1], y, colWidths[1], rowH, { url: resolverUrl });
      }

      // Draw Col 3 text
      setPdfFont(doc, pdfFont, 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(45, 55, 65);
      lines3.forEach((l, idx) => doc.text(l, colX[2] + padX, y + padY + 7.5 + (idx * lh75)));

      // Draw Col 4 text
      setPdfFont(doc, pdfFont, 'bold');
      doc.setFontSize(8);
      const scoreColor = pct >= 70 ? [34, 150, 90] : pct >= 45 ? [200, 140, 0] : [200, 50, 50];
      doc.setTextColor(...scoreColor);
      lines4.forEach((l, idx) => {
        if (idx > 0) {
          setPdfFont(doc, pdfFont, 'normal');
          doc.setFontSize(7);
          doc.setTextColor(80, 90, 100);
        }
        doc.text(l, colX[3] + padX, y + padY + 7.5 + (idx * lh75));
      });

      // Draw Col 5 text
      setPdfFont(doc, pdfFont, val.valid ? 'bold' : 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(val.valid ? 15 : 180, val.valid ? 107 : 60, val.valid ? 107 : 60);
      lines5.forEach((l, idx) => doc.text(l, colX[4] + padX, y + padY + 7.5 + (idx * lh75)));

      y += rowH;
    });

    const tot = doc.internal.getNumberOfPages();
    for(let i = 1; i <= tot; i++){
      doc.setPage(i);
      if (i > 1) {
        doc.setFontSize(7.5);
        setPdfFont(doc, pdfFont, 'normal');
        doc.setTextColor(100, 115, 125);
        doc.text(doc.splitTextToSize('SciDraft AI · References Report', cw * 0.48)[0] || '', ml, 34);
        doc.text(doc.splitTextToSize(stripExportEmojis(STATE.topic), cw * 0.48)[0] || '', pw - mr, 34, { align: 'right' });
        doc.setDrawColor(210, 225, 225);
        doc.setLineWidth(0.4);
        doc.line(ml, 38, pw - mr, 38);
      }
      doc.setDrawColor(210, 225, 225);
      doc.setLineWidth(0.4);
      doc.line(ml, ph - 34, pw - mr, ph - 34);
      doc.setFontSize(7.5);
      setPdfFont(doc, pdfFont, 'normal');
      doc.setTextColor(90, 105, 115);
      doc.text(doc.splitTextToSize('SciDraft AI · References Appraisal Matrix', cw * 0.38)[0] || '', ml, ph - 22);
      doc.text(`Page ${i} of ${tot}`, pw / 2, ph - 22, { align: 'center' });
      doc.text(doc.splitTextToSize('copyrights@Raouf Roshdy2026', cw * 0.34)[0] || '', pw - mr, ph - 22, { align: 'right' });
    }
    doc.save(`AI_Review_References_${STATE.topic.replace(/\s+/g, '_').substring(0, 30)}_${style}.pdf`);
  } catch(err){
    console.error('References PDF Export Error:', err);
    if(s4Alert){
      s4Alert.className = 'alert-box alert-error';
      s4Alert.innerHTML = `
        <div class="alert-title">❌ References PDF Export Failed</div>
        <div class="alert-reason"><strong>Reason:</strong> ${esc(err.message || 'Browser encountered an issue rendering the references PDF.')}</div>
        <div class="alert-advice">💡 Check browser permissions for downloading files and try again.</div>
        <div class="alert-actions">
          <button class="alert-btn alert-btn-primary" onclick="exportReferencesPDF()">🔄 Retry Export</button>
          <button class="alert-btn alert-btn-secondary" onclick="document.getElementById('step4-alert').classList.add('hidden')">✕ Dismiss</button>
        </div>
      `;
      s4Alert.classList.remove('hidden');
    }
  }
}
