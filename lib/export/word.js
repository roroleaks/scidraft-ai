// Word (.docx) export
import { STATE } from '../state.js';
import { cleanHtmlText, esc } from '../parse/text.js';
import { parseAuthorsList } from '../parse/authors.js';
import { getActiveDatabasesLabel } from '../parse/papers.js';
import { classifyStudyDesign } from '../score.js';
import { parseParagraphTokens } from '../cite.js';
import { PaperGenerator } from '../generate.js';

export async function exportPaperWord(){
  if(!STATE.paper) return;
  const s4Alert = document.getElementById('step4-alert');
  if(s4Alert) s4Alert.classList.add('hidden');

  try {
    const docxLib = window.docx;
    if(!docxLib) throw new Error('Microsoft Word generator library (docx) is not loaded.');

    const {
      Document, Paragraph, TextRun, Table, TableRow, TableCell,
      WidthType, BorderStyle, ShadingType, PageNumber, Header, Footer, AlignmentType, HeadingLevel
    } = docxLib;

    const paper = STATE.paper;
    const activePapers = STATE.activePapers || STATE.papers;
    const abs = paper.abstractObj;
    const style = STATE.citationStyle || 'vancouver';
    const styleLabel = style === 'apa' ? 'APA (7th Edition)' : style === 'harvard' ? 'Harvard' : 'Vancouver (ICMJE Pure Superscript)';
    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const srcLabel = getActiveDatabasesLabel(STATE.selectedSources);

    const createParagraphRuns = (text) => {
      const tokens = parseParagraphTokens(text, style, activePapers);
      return tokens.map(tok => {
        if(tok.type === 'citation'){
          if(style === 'vancouver'){
            // Vancouver — uppercase / superscript number with NO brackets
            return new TextRun({
              text: tok.cleanNums,
              superScript: true,
              bold: true,
              font: "Noto Sans",
              size: 16,
              color: "0D9488"
            });
          } else {
            return new TextRun({
              text: tok.text,
              font: "Noto Sans",
              size: 21,
              color: "0D9488",
              bold: false
            });
          }
        }
        return new TextRun({
          text: tok.text,
          font: "Noto Sans",
          size: 21,
          color: "334155"
        });
      });
    };

    const docChildren = [];

    // Title
    docChildren.push(new Paragraph({
      alignment: AlignmentType.LEFT,
      spacing: { before: 0, after: 120, line: 260, lineRule: "auto" },
      children: [
        new TextRun({
          text: paper.title,
          font: "Noto Sans",
          size: 40,
          bold: true,
          color: "0F172A"
        })
      ]
    }));

    // Metadata Subtitle
    docChildren.push(new Paragraph({
      spacing: { before: 0, after: 180, line: 240, lineRule: "auto" },
      children: [
        new TextRun({
          text: `SciDraft AI v2.0 Literature Review Draft · Generated on ${today} · Data Source: ${srcLabel} · Citation Style: ${styleLabel} · Deduplicated (${STATE.duplicatesRemoved || 0} excluded)`,
          font: "Noto Sans",
          size: 18,
          italics: true,
          color: "64748B"
        })
      ]
    }));

    // Draft Quality Checks Summary Box
    const checkSummary = STATE.auditResult ? STATE.auditResult.badgeText : `${activePapers.length} studies included – review required`;
    docChildren.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        left: { style: BorderStyle.SINGLE, size: 36, color: "0D9488" }
      },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              shading: { fill: "F0FDFA", type: ShadingType.CLEAR },
              margins: { top: 140, bottom: 140, left: 180, right: 180 },
              children: [
                new Paragraph({
                  spacing: { after: 40 },
                  children: [
                    new TextRun({
                      text: `Draft quality checks: ${checkSummary}`,
                      bold: true,
                      font: "Noto Sans",
                      size: 19,
                      color: "0D9488"
                    })
                  ]
                }),
                new Paragraph({
                  spacing: { after: 0 },
                  children: [
                    new TextRun({
                      text: `${activePapers.length} included studies · Automated relevance, evidence mix, identifier, metadata, retraction, and claim grounding checks`,
                      font: "Noto Sans",
                      size: 17,
                      color: "334155"
                    })
                  ]
                })
              ]
            })
          ]
        })
      ]
    }));

    docChildren.push(new Paragraph({ spacing: { after: 180 } }));

    // Structured Abstract Heading
    docChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 200, after: 100 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "0D9488", space: 4 } },
      children: [
        new TextRun({ text: "STRUCTURED ABSTRACT", font: "Noto Sans", size: 26, bold: true, color: "0F172A" })
      ]
    }));

    const absLabels = [
      { label: "Background: ", text: abs.background },
      { label: "Objective: ", text: abs.objective },
      { label: "Methods: ", text: abs.methods },
      { label: "Results: ", text: abs.results },
      { label: "Conclusion: ", text: abs.conclusion }
    ];

    const absCellParas = absLabels.map(item => {
      const runs = [
        new TextRun({ text: item.label, bold: true, font: "Noto Sans", size: 20, color: "0F172A" }),
        ...createParagraphRuns(item.text)
      ];
      return new Paragraph({
        spacing: { before: 40, after: 80, line: 260, lineRule: "auto" },
        children: runs
      });
    });

    absCellParas.push(new Paragraph({
      spacing: { before: 80, after: 40 },
      children: [
        new TextRun({ text: "Keywords: ", bold: true, font: "Noto Sans", size: 18, color: "0F172A" }),
        new TextRun({ text: paper.keywords.join('; '), italics: true, font: "Noto Sans", size: 18, color: "64748B" })
      ]
    }));

    docChildren.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        left: { style: BorderStyle.SINGLE, size: 28, color: "0D9488" }
      },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              shading: { fill: "F8FAFC", type: ShadingType.CLEAR },
              margins: { top: 140, bottom: 140, left: 180, right: 180 },
              children: absCellParas
            })
          ]
        })
      ]
    }));

    docChildren.push(new Paragraph({ spacing: { after: 200 } }));

    // Evidence Summary Table
    docChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 200, after: 100 },
      children: [
        new TextRun({ text: `Table 1: Evidence Synthesis Matrix (${activePapers.length} Included Investigations)`, font: "Noto Sans", size: 24, bold: true, color: "0D9488" })
      ]
    }));

    const tableRows = [];
    tableRows.push(new TableRow({
      tableHeader: true,
      children: [
        new TableCell({
          width: { size: 8, type: WidthType.PERCENTAGE },
          shading: { fill: "0F172A", type: ShadingType.CLEAR },
          margins: { top: 120, bottom: 120, left: 100, right: 100 },
          children: [new Paragraph({ children: [new TextRun({ text: "#", bold: true, font: "Noto Sans", size: 18, color: "FFFFFF" })] })]
        }),
        new TableCell({
          width: { size: 24, type: WidthType.PERCENTAGE },
          shading: { fill: "0F172A", type: ShadingType.CLEAR },
          margins: { top: 120, bottom: 120, left: 100, right: 100 },
          children: [new Paragraph({ children: [new TextRun({ text: "First Author & Year", bold: true, font: "Noto Sans", size: 18, color: "FFFFFF" })] })]
        }),
        new TableCell({
          width: { size: 28, type: WidthType.PERCENTAGE },
          shading: { fill: "0F172A", type: ShadingType.CLEAR },
          margins: { top: 120, bottom: 120, left: 100, right: 100 },
          children: [new Paragraph({ children: [new TextRun({ text: "Study Design (40-Type)", bold: true, font: "Noto Sans", size: 18, color: "FFFFFF" })] })]
        }),
        new TableCell({
          width: { size: 40, type: WidthType.PERCENTAGE },
          shading: { fill: "0F172A", type: ShadingType.CLEAR },
          margins: { top: 120, bottom: 120, left: 100, right: 100 },
          children: [new Paragraph({ children: [new TextRun({ text: "Key Clinical Dimension / Finding", bold: true, font: "Noto Sans", size: 18, color: "FFFFFF" })] })]
        })
      ]
    }));

    const gen = new PaperGenerator(STATE.topic, activePapers);
    activePapers.forEach((p, idx) => {
      const parsed = parseAuthorsList(p.authors);
      const authStr = `${parsed[0]?.surname || 'Author'} (${p.year || 'n.d.'})`;
      const design = classifyStudyDesign(p);
      const ext = Array.isArray(paper.extractions) ? paper.extractions[idx] : null;
      const finding = ext?.supporting_passage || ext?.outcome || gen.extractExplicitConclusion(p) || gen.extractVerbatimSentence(p.abstract) || p.title;
      const isAlt = idx % 2 === 1;

      tableRows.push(new TableRow({
        children: [
          new TableCell({
            width: { size: 8, type: WidthType.PERCENTAGE },
            shading: { fill: isAlt ? "F8FAFC" : "FFFFFF", type: ShadingType.CLEAR },
            margins: { top: 100, bottom: 100, left: 100, right: 100 },
            children: [new Paragraph({ children: [new TextRun({ text: String(idx + 1), bold: true, font: "Noto Sans", size: 17, color: "0F172A" })] })]
          }),
          new TableCell({
            width: { size: 24, type: WidthType.PERCENTAGE },
            shading: { fill: isAlt ? "F8FAFC" : "FFFFFF", type: ShadingType.CLEAR },
            margins: { top: 100, bottom: 100, left: 100, right: 100 },
            children: [new Paragraph({ children: [new TextRun({ text: authStr, font: "Noto Sans", size: 17, color: "334155" })] })]
          }),
          new TableCell({
            width: { size: 28, type: WidthType.PERCENTAGE },
            shading: { fill: isAlt ? "F8FAFC" : "FFFFFF", type: ShadingType.CLEAR },
            margins: { top: 100, bottom: 100, left: 100, right: 100 },
            children: [new Paragraph({ children: [new TextRun({ text: design.name, bold: true, font: "Noto Sans", size: 17, color: "0D9488" })] })]
          }),
          new TableCell({
            width: { size: 40, type: WidthType.PERCENTAGE },
            shading: { fill: isAlt ? "F8FAFC" : "FFFFFF", type: ShadingType.CLEAR },
            margins: { top: 100, bottom: 100, left: 100, right: 100 },
            children: [new Paragraph({ children: [new TextRun({ text: finding.substring(0, 180) + (finding.length > 180 ? '…' : ''), font: "Noto Sans", size: 17, color: "334155" })] })]
          })
        ]
      }));
    });

    docChildren.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" },
        right: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" },
        left: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" }
      },
      rows: tableRows
    }));

    docChildren.push(new Paragraph({ spacing: { after: 240 } }));

    // IMRaD Sections
    const SECTS = [
      ['1. INTRODUCTION', paper.intro],
      ['2. METHODS', paper.methods],
      ['3. RESULTS', paper.results],
      ['4. DISCUSSION', paper.discussion],
      ['5. CONCLUSION', paper.conclusion]
    ];

    SECTS.forEach(([sectHeading, content]) => {
      docChildren.push(new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 260, after: 100 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "0D9488", space: 4 } },
        children: [
          new TextRun({ text: sectHeading, font: "Noto Sans", size: 26, bold: true, color: "0F172A" })
        ]
      }));

      content.split('\n\n').forEach(para => {
        const cleanPara = cleanHtmlText(para.trim());
        if(!cleanPara) return;
        if(/^\d+\.\d+\s/.test(cleanPara) && cleanPara.length < 120){
          docChildren.push(new Paragraph({
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 160, after: 80 },
            children: [
              new TextRun({ text: cleanPara, font: "Noto Sans", size: 22, bold: true, color: "0D9488" })
            ]
          }));
          return;
        }
        docChildren.push(new Paragraph({
          spacing: { before: 40, after: 120, line: 276, lineRule: "auto" },
          alignment: AlignmentType.JUSTIFIED,
          children: createParagraphRuns(cleanPara)
        }));
      });
    });

    // REFERENCES Section
    docChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 320, after: 140 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "0D9488", space: 4 } },
      children: [
        new TextRun({ text: `REFERENCES (${styleLabel.toUpperCase()})`, font: "Noto Sans", size: 26, bold: true, color: "0F172A" })
      ]
    }));

    const buildWordRefRuns = (refHtmlOrText) => {
      const strippedLinks = String(refHtmlOrText || '').replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1');
      const parts = strippedLinks.split(/(<em>[\s\S]*?<\/em>)/gi).filter(Boolean);
      return parts.map(part => {
        const emMatch = part.match(/^<em>([\s\S]*?)<\/em>$/i);
        const text = cleanHtmlText(emMatch ? emMatch[1] : part);
        return new TextRun({ text, italics: Boolean(emMatch), font: "Noto Sans", size: 19, color: "334155" });
      });
    };

    paper.references.forEach((r) => {
      const isNum = style === 'vancouver' && r.num !== null && r.num !== undefined;
      const rawBody = (r.html || r.text || '').replace(/^\d+\.\s*/, '');
      docChildren.push(new Paragraph({
        indent: { left: 720, hanging: 720 },
        spacing: { before: 40, after: 100, line: 240, lineRule: "auto" },
        children: [
          ...(isNum ? [new TextRun({ text: `${r.num}. `, bold: true, font: "Noto Sans", size: 19, color: "0D9488" })] : []),
          ...buildWordRefRuns(rawBody)
        ]
      }));
    });

    const doc = new Document({
      sections: [{
        properties: {
          page: {
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
          },
          titlePage: true
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 4 } },
                children: [
                  new TextRun({
                    text: `SciDraft AI · Clinical Evidence Commentary · ${STATE.topic.substring(0, 45)}…`,
                    font: "Noto Sans",
                    size: 17,
                    italics: true,
                    color: "64748B"
                  })
                ]
              })
            ]
          }),
          first: new Header({ children: [] })
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 4 } },
                children: [
                  new TextRun({ text: "SciDraft AI · Educational & Research Use Only        ", font: "Noto Sans", size: 16, color: "64748B" }),
                  new TextRun({ text: "copyrights@Raouf Roshdy2026        ", font: "Noto Sans", size: 16, bold: true, color: "0D9488" }),
                  new TextRun({ text: "Page ", font: "Noto Sans", size: 16, color: "64748B" }),
                  new TextRun({ children: [PageNumber.CURRENT], font: "Noto Sans", size: 16, bold: true, color: "0F172A" }),
                  new TextRun({ text: " of ", font: "Noto Sans", size: 16, color: "64748B" }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], font: "Noto Sans", size: 16, bold: true, color: "0F172A" })
                ]
              })
            ]
          }),
          first: new Footer({
            children: [
              new Paragraph({
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 4 } },
                children: [
                  new TextRun({ text: "SciDraft AI · Educational & Research Use Only        ", font: "Noto Sans", size: 16, color: "64748B" }),
                  new TextRun({ text: "copyrights@Raouf Roshdy2026        ", font: "Noto Sans", size: 16, bold: true, color: "0D9488" }),
                  new TextRun({ text: "Page 1 of ", font: "Noto Sans", size: 16, color: "64748B" }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], font: "Noto Sans", size: 16, bold: true, color: "0F172A" })
                ]
              })
            ]
          })
        },
        children: docChildren
      }]
    });

    const blob = await docxLib.Packer.toBlob(doc);
    const fileName = `SciDraft_Manuscript_${STATE.topic.replace(/\s+/g, '_').substring(0, 35)}_${style}.docx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 2000);

  } catch(err){
    console.error('Word Export Error:', err);
    if(s4Alert){
      s4Alert.className = 'alert-box alert-error';
      s4Alert.innerHTML = `
        <div class="alert-title">❌ Microsoft Word (.docx) Export Failed</div>
        <div class="alert-reason"><strong>Reason:</strong> ${esc(err.message || 'Browser encountered an issue assembling the Word document.')}</div>
        <div class="alert-advice">💡 Check browser permissions for file downloads, or try exporting as PDF.</div>
        <div class="alert-actions">
          <button class="alert-btn alert-btn-primary" onclick="exportPaperWord()">🔄 Retry Word Export</button>
          <button class="alert-btn alert-btn-secondary" onclick="document.getElementById('step4-alert').classList.add('hidden')">✕ Dismiss</button>
        </div>
      `;
      s4Alert.classList.remove('hidden');
    }
  }
}
