// Grounded synthesis, extraction table, outline mode & 6-point Draft quality checks
import { STATE, fetchWithTimeout } from './state.js';
import { cleanHtmlText, cap, isEditorialNotice, normalizeDoi } from './parse/text.js';
import { getActiveDatabasesLabel } from './parse/papers.js';
import { classifyStudyDesign, scoreHeuristicRelevance } from './score.js';
import { repositionVancouverCitations, InTextNumberingEngine, formatPaperReferences } from './cite.js';

export function getDefaultArticleType(topic) {
  const t = String(topic || '').trim();
  if (/^(are|is|can|could|should|do|does|will|what|how|why|when|which)\b|\?$/i.test(t)) {
    return 'commentary';
  }
  return 'narrative';
}

export function setArticleType(type) {
  const valid = ['commentary', 'narrative', 'rapid'].includes(type) ? type : 'commentary';
  STATE.articleType = valid;
  ['commentary', 'narrative', 'rapid'].forEach(t => {
    const card = document.getElementById(`card-article-${t}`);
    const radio = document.querySelector(`input[name="article_type"][value="${t}"]`);
    if (card) {
      card.style.border = t === valid ? '2px solid var(--accent)' : '1px solid var(--border)';
      card.style.background = t === valid ? '#f0fdfa' : '#fff';
    }
    if (radio) radio.checked = (t === valid);
  });
}

export class PaperGenerator {
  constructor(topic, papers, options = {}) {
    this.topic = String(topic || '').trim();
    this.papers = Array.isArray(papers) ? papers : [];
    this.articleType = ['commentary', 'narrative', 'rapid'].includes(options.articleType)
      ? options.articleType
      : (STATE.articleType || getDefaultArticleType(this.topic));
    this.citMap = {};
    this.papers.forEach((p, idx) => {
      this.citMap[idx] = idx + 1;
    });
  }

  cite(...indices) {
    const nums = indices
      .filter(i => i >= 0 && i < this.papers.length)
      .map(i => this.citMap[i]);
    return nums.length ? '[' + [...new Set(nums)].join(',') + ']' : '';
  }

  extractVerbatimSentence(abstract) {
    const clean = cleanHtmlText(abstract || '');
    if (!clean) return '';
    const sentences = clean.match(/[^.!?]{20,}[.!?]/g) || [];
    const findingPats = [
      /\b(auc|auroc|sensitivity|specificity|accuracy|c-statistic|odds ratio|hazard ratio|relative risk|ci\b|95%|hallucinat|outperform|inferior|superior|demonstrated|showed|revealed|found|observed|reported|associated with|significantly|concluded)\b/i
    ];
    for (const pat of findingPats) {
      for (const s of sentences) {
        const trimmed = cleanHtmlText(s.trim());
        if (/^(background|objective|aim|methods|patients were|we aimed|to evaluate|to determine)\b/i.test(trimmed)) continue;
        if (pat.test(trimmed) && trimmed.length >= 25 && trimmed.length <= 280) {
          return trimmed;
        }
      }
    }
    const nonHeader = sentences.find(s => !/^(background|objective|methods)\b/i.test(s.trim()));
    return nonHeader ? cleanHtmlText(nonHeader.trim()).slice(0, 260) : '';
  }

  extractExplicitConclusion(paper) {
    if (paper?.structuredSections && typeof paper.structuredSections === 'object') {
      for (const [k, v] of Object.entries(paper.structuredSections)) {
        if (/conclusion/i.test(k) && v && String(v).trim().length > 15) {
          return cleanHtmlText(String(v).trim()).slice(0, 260);
        }
      }
    }
    const clean = cleanHtmlText(paper?.abstract || '');
    const m = clean.match(/\bCONCLUSION[S]?:\s*([\s\S]{20,260}?)(?:\s+(?:TRIAL REGISTRATION|FUNDING|$)|$)/i);
    if (m && m[1]) return cleanHtmlText(m[1].trim());
    return '';
  }

  buildDeterministicExtractions() {
    return this.papers.map((pp, idx) => {
      const des = classifyStudyDesign(pp).name;
      const verbatim = this.extractVerbatimSentence(pp.abstract);
      const concl = this.extractExplicitConclusion(pp);
      const metricMatch = cleanHtmlText(pp.abstract || '').match(/\b(?:AUC|AUROC|sensitivity|specificity|accuracy|OR|HR|RR)[^.;]{0,55}/i);
      const nMatch = cleanHtmlText(pp.abstract || '').match(/\b(?:n\s*=\s*|total of\s+|including\s+)(\d[\d,]*)\s*(?:patients|cycles|embryos|oocytes|women|participants|cases|studies)?/i);
      return {
        refId: idx + 1,
        pmid: pp.pmid || '',
        doi: pp.doi || '',
        citationLabel: `${(pp.authors || 'Unknown').split(',')[0].trim()} (${pp.year || 'n.d.'})`,
        design: des,
        population_setting: pp.journalAbbrev || pp.journal || 'Not specified in abstract',
        n: nMatch ? nMatch[0].trim() : 'Not stated in abstract',
        model_type: /\b(llm|large language model|gpt|chatgpt|deep learning|cnn|neural network|machine learning|random forest)\b/i.test(`${pp.title} ${pp.abstract}`)
          ? (pp.title + ' ' + pp.abstract).match(/\b(large language models?|llms?|gpt-?\d*|chatgpt|deep learning|convolutional neural networks?|machine learning|random forest)\b/i)[0]
          : 'Not specified',
        validation_type: /\bexternal validation\b/i.test(pp.abstract || '')
          ? 'External validation'
          : (/\bprospective\b/i.test(pp.abstract || '') ? 'Prospective' : (/\bretrospective\b/i.test(pp.abstract || '') ? 'Retrospective' : 'Not stated')),
        outcome: (pp.meshTerms && pp.meshTerms.length) ? pp.meshTerms.slice(0, 2).join('; ') : 'See source record',
        key_metric_with_ci: metricMatch ? metricMatch[0].trim() : 'Not extracted without LLM',
        risk_of_bias_notes: pp.isRetracted ? 'Retracted' : (!pp.abstract ? 'No abstract available' : 'Requires manual PROBAST/RoB appraisal'),
        authors_conclusion: concl || (verbatim ? 'See verbatim sentence' : 'Not explicitly stated in abstract'),
        verbatim_supporting_sentence: verbatim || 'No abstract available for this record.'
      };
    });
  }

  getYearBounds() {
    const years = this.papers
      .map(pp => Number(pp && pp.year))
      .filter(y => Number.isFinite(y) && y >= 1900 && y <= new Date().getFullYear() + 1);
    if (!years.length) return { minY: 'n.d.', maxY: 'n.d.', avgY: 'n.d.' };
    return {
      minY: Math.min(...years),
      maxY: Math.max(...years),
      avgY: Math.round(years.reduce((a, b) => a + b, 0) / years.length)
    };
  }

  getOpenAccessCount() {
    return this.papers.filter(pp => Boolean(pp && pp.isOpenAccess)).length;
  }

  generateTitle() {
    const cleanTopic = this.topic.replace(/\?+$/, '').trim();
    const typeLabel = this.articleType === 'commentary'
      ? 'Evidence-Based Commentary Outline'
      : this.articleType === 'rapid'
        ? 'Rapid Review Evidence Outline'
        : 'Narrative Review Evidence Outline';
    return `${cap(cleanTopic)}: ${typeLabel} (${this.papers.length} Included Studies)`;
  }

  generateKeywords() {
    const meshCounts = new Map();
    const meshDisplay = new Map();
    this.papers.forEach(p => {
      (p.meshTerms || []).forEach(term => {
        const clean = cleanHtmlText(String(term || '')).replace(/\*$/, '').trim();
        if (!clean || clean.length < 3) return;
        const key = clean.toLowerCase();
        if (/^(humans?|female|male|adult|animals?)$/i.test(key)) return;
        meshCounts.set(key, (meshCounts.get(key) || 0) + 1);
        if (!meshDisplay.has(key)) meshDisplay.set(key, clean);
      });
    });

    const rankedMesh = Array.from(meshCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => meshDisplay.get(k))
      .slice(0, 6);

    if (rankedMesh.length >= 3) return rankedMesh;

    const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
    const fallback = [];
    if (qp) {
      const plan = qp.buildQueryPlan(this.topic);
      (plan.concepts || []).forEach(c => {
        if (c.mesh && c.mesh.length) {
          c.mesh.forEach(m => { if (!rankedMesh.some(x => x.toLowerCase() === m.toLowerCase())) fallback.push(m); });
        } else if (c.label) {
          fallback.push(c.label);
        }
      });
    }
    return Array.from(new Set([...rankedMesh, ...fallback])).slice(0, 6);
  }

  generateMethods() {
    const p = this.papers, n = p.length;
    const { minY, maxY } = this.getYearBounds();
    const oaCount = this.getOpenAccessCount();
    const dups = STATE.duplicatesRemoved || 0;
    const pc = STATE.prismaCounts || {};
    const identified = typeof pc.identified === 'number' ? pc.identified : n;
    const deduplicated = typeof pc.deduplicated === 'number' ? pc.deduplicated : n;
    const screenedExc = typeof pc.excludedByScreening === 'number' ? pc.excludedByScreening : 0;

    const dbListLabel = getActiveDatabasesLabel(STATE.selectedSources);
    const dbName = getActiveDatabasesLabel(STATE.selectedSources, { prose: true });
    const yearFilter = STATE.yearRange < 99
      ? `Publication dates were limited to the last ${STATE.yearRange} years (${new Date().getFullYear() - STATE.yearRange}–${new Date().getFullYear()}).`
      : 'No publication-year limit was applied.';

    const qp = STATE.queryPlan;
    const conceptDesc = (qp && Array.isArray(qp.concepts) && qp.concepts.length > 0)
      ? ` Fielded boolean concept blocks (${qp.concepts.map(c => c.label).join(' AND ')}) were executed per source.`
      : '';
    const customQ = STATE.customQueries || {};
    const customNote = Object.keys(customQ).some(k => customQ[k])
      ? ' Custom user-edited query overrides were applied for selected sources.'
      : '';

    const designs = {};
    p.forEach(pp => {
      const d = classifyStudyDesign(pp).name;
      designs[d] = (designs[d] || 0) + 1;
    });
    const designSummary = Object.entries(designs).map(([k, v]) => `${k} (n=${v})`).join(', ') || 'None';

    const p1 = `2.1 Search Sources, Query Execution & Screening\n\nSearches were executed across ${dbName} for the topic "${this.topic}".${conceptDesc}${customNote} ${yearFilter} Across queried databases, ${identified} candidate records were identified (${dups} duplicates excluded; ${STATE.retractedExcludedCount || 0} retracted record(s) removed prior to screening), leaving ${deduplicated} unique records. Concept-coverage screening excluded ${screenedExc} off-topic record(s), yielding ${n} included records spanning ${minY}–${maxY}.`;
    const p2 = `2.2 Study Design Classification & Accessibility\n\nIncluded records comprised: ${designSummary}. Open-access status (verified via source open-access license metadata) was confirmed for ${oaCount} of ${n} records (${Math.round(oaCount / (n || 1) * 100)}%). Identifier verification was performed against ${dbListLabel} and Crossref DOI metadata.`;
    return [p1, p2].join('\n\n');
  }

  generateCurrentRecommendationsParagraph() {
    const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
    const guidelineEntries = [];
    this.papers.forEach((pp, idx) => {
      if (!pp) return;
      const isGl = pp.isGuideline || classifyStudyDesign(pp).name === 'Guideline / Consensus';
      if (isGl) guidelineEntries.push({ paper: pp, idx });
    });

    if (guidelineEntries.length === 0) {
      return 'Current recommendations: No society guideline addressing this question was retrieved.';
    }

    const statements = guidelineEntries.map(({ paper, idx }) => {
      const auth = paper.authors ? paper.authors.split(',')[0].trim() : 'The authoring body';
      const cur = paper.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(paper) : null);
      const currencyNote = cur && cur.isSuperseded
        ? ' [Note: flagged as superseded]'
        : (cur && cur.isOutdated ? ` [Note: published ${paper.year}; >5 years old — verify currency]` : '');
      const cleanTitle = cleanHtmlText(paper.title || '').replace(/\.$/, '');
      const recSentence = this.extractVerbatimSentence(paper.abstract);
      if (recSentence && recSentence.length > 25) {
        return `${auth} (${paper.year || 'n.d.'}) in "${cleanTitle}" noted: "${recSentence.replace(/\.$/, '')}"${currencyNote} ${this.cite(idx)}.`;
      }
      return `${auth} (${paper.year || 'n.d.'}) published "${cleanTitle}" (${paper.journal || 'society publication'})${currencyNote} ${this.cite(idx)}.`;
    });

    return `Current recommendations: ${statements.join(' ')}`;
  }

  generateAbstractObj(extractions) {
    const n = this.papers.length;
    const { minY, maxY } = this.getYearBounds();
    const oaCount = this.getOpenAccessCount();
    const dbLabel = getActiveDatabasesLabel(STATE.selectedSources, { prose: true });
    const pc = STATE.prismaCounts || {};
    const screenedExc = typeof pc.excludedByScreening === 'number' ? pc.excludedByScreening : 0;

    return {
      background: `Evidence Table & Structured Outline Only (No LLM key configured on server). Question: "${this.topic}".`,
      objective: `To compile a source-traced evidence table and structured ${this.articleType} outline from ${n} retrieved records without ungrounded narrative synthesis.`,
      methods: `${dbLabel} were queried (${minY}–${maxY}; ${STATE.duplicatesRemoved || 0} duplicates excluded; ${screenedExc} excluded by concept screening), yielding ${n} unique records (${oaCount} verified open-access).`,
      results: `Structured per-paper metadata and verbatim supporting sentences were extracted for all ${extractions.length} included records ${this.cite(...this.papers.map((_, i) => i))}.`,
      conclusion: `LLM prose synthesis requires a server-side LLM_API_KEY; human appraisal of the extracted evidence table and retrieved guidelines is required to formulate final conclusions.`
    };
  }

  generateOutlineSections(extractions) {
    const n = this.papers.length;
    const currentRecs = this.generateCurrentRecommendationsParagraph();

    const evidenceBullets = extractions.map((ex, i) => {
      return `• ${ex.citationLabel} ${this.cite(i)} [${ex.design}; ${ex.validation_type}]: "${ex.verbatim_supporting_sentence}"`;
    }).join('\n\n');

    if (this.articleType === 'commentary') {
      const intro = [
        `1.1 Opening Problem Statement\n\n[Outline — LLM required for prose] Define the clinical problem raised by "${this.topic}" across the ${n} retrieved studies.`,
        `1.2 Central Thesis\n\n[Outline — LLM required for prose] State the evidence-grounded position supported by the primary studies and guidelines in the Evidence Table.`
      ].join('\n\n');

      const results = [
        `3.1 Evidence Supporting and Challenging Readiness (Extracted Records)\n\n${evidenceBullets}`
      ].join('\n\n');

      const discussion = [
        currentRecs,
        `4.2 Methodological Limitations\n\n[Outline — appraise per-study external validation, calibration, PROBAST risk of bias, and availability of prospective/RCT evidence from the Evidence Table above.]`,
        `4.3 Implications & Research Agenda\n\n[Outline — summarize clinical governance, reporting standards (TRIPOD+AI / CONSORT-AI / DECIDE-AI), and prospective trial priorities.]`
      ].join('\n\n');

      const conclusion = `[Outline — No LLM key configured] Answer "${this.topic}" directly using only verified metrics and limitations from the ${n} extracted records.`;
      return { intro, results, discussion, conclusion };
    }

    const intro = `1.1 Scope & Rationale\n\n[Outline — No LLM key configured] Scope of ${this.articleType} addressing "${this.topic}" across ${n} included records.`;
    const results = `3.1 Extracted Evidence Summary\n\n${evidenceBullets}`;
    const discussion = `${currentRecs}\n\n4.2 Methodological Limitations & Evidence Gaps\n\n[Outline — appraise study designs, validation scope, and risk of bias from the extracted records above.]`;
    const conclusion = `[Outline — No LLM key configured] Synthesize key takeaways strictly from the ${n} extracted records once reviewed or generated with a configured LLM.`;
    return { intro, results, discussion, conclusion };
  }

  generate() {
    const extractions = this.buildDeterministicExtractions();
    const outline = this.generateOutlineSections(extractions);
    const rawDraft = {
      isOutlineOnly: true,
      articleType: this.articleType,
      title: this.generateTitle(),
      thesis: '',
      extractions,
      abstractObj: this.generateAbstractObj(extractions),
      keywords: this.generateKeywords(),
      intro: outline.intro,
      methods: this.generateMethods(),
      results: outline.results,
      discussion: outline.discussion,
      conclusion: outline.conclusion,
      references: formatPaperReferences(this.papers, STATE.citationStyle || 'vancouver')
    };
    return this._finalizeDraft(rawDraft);
  }

  async generateWithLLM(signal) {
    const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
    const guidelinesPayload = (this.papers || [])
      .filter(pp => pp && (pp.isGuideline || classifyStudyDesign(pp).name === 'Guideline / Consensus'))
      .map((g, i) => ({
        title: g.title,
        year: g.year,
        authors: g.authors,
        currency: g.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(g) : null)
      }));

    // Stage A: Per-paper structured extraction in batches of 15
    const allExtractions = [];
    for (let i = 0; i < this.papers.length; i += 15) {
      const batch = this.papers.slice(i, i + 15);
      const res = await fetchWithTimeout('/api/generate', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'extract', papers: batch })
      }, 45000);
      if (!res.ok) throw new Error(`Generation extract failed (HTTP ${res.status})`);
      const data = await res.json();
      const rows = Array.isArray(data.extractions) ? data.extractions : [];
      rows.forEach((row, idx) => {
        allExtractions.push({ ...row, refId: i + idx + 1 });
      });
    }

    // Stage B: Synthesis from extraction table + P11 grounding verification
    const pc = STATE.prismaCounts || {};
    const queryMeta = {
      sources: getActiveDatabasesLabel(STATE.selectedSources),
      identified: pc.identified ?? this.papers.length,
      deduplicated: pc.deduplicated ?? this.papers.length,
      excludedByScreening: pc.excludedByScreening ?? 0,
      included: this.papers.length,
      yearBounds: this.getYearBounds()
    };

    const synthRes = await fetchWithTimeout('/api/generate', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'synthesize',
        topic: this.topic,
        articleType: this.articleType,
        extractions: allExtractions,
        guidelines: guidelinesPayload,
        queryMeta
      })
    }, 45000);
    if (!synthRes.ok) throw new Error(`Generation synthesize failed (HTTP ${synthRes.status})`);
    const synthData = await synthRes.json();
    const s = synthData.synthesis || {};

    const currentRecs = this.generateCurrentRecommendationsParagraph();
    const discussionText = String(s.discussion || '').includes('Current recommendations:')
      ? s.discussion
      : [currentRecs, s.discussion || ''].filter(Boolean).join('\n\n');

    const rawDraft = {
      isOutlineOnly: false,
      articleType: this.articleType,
      title: s.title || this.generateTitle(),
      thesis: s.thesis || '',
      extractions: allExtractions,
      claimGrounding: synthData.grounding || null,
      abstractObj: {
        background: s.abstractObj?.background || '',
        objective: s.abstractObj?.objective || '',
        methods: this.generateMethods(),
        results: s.abstractObj?.results || '',
        conclusion: s.abstractObj?.conclusion || ''
      },
      keywords: this.generateKeywords(),
      intro: s.intro || '',
      methods: this.generateMethods(),
      results: s.results || '',
      discussion: discussionText,
      conclusion: s.conclusion || '',
      references: formatPaperReferences(this.papers, STATE.citationStyle || 'vancouver')
    };
    return this._finalizeDraft(rawDraft);
  }

  _finalizeDraft(rawDraft) {
    const sanitizeSectionPunctuation = (sec) => {
      if (!sec) return '';
      if (typeof sec === 'string') return repositionVancouverCitations(sec);
      if (typeof sec === 'object') {
        const res = {};
        for (const [k, v] of Object.entries(sec)) {
          res[k] = repositionVancouverCitations(v);
        }
        return res;
      }
      return sec;
    };

    rawDraft.intro = sanitizeSectionPunctuation(rawDraft.intro);
    rawDraft.methods = sanitizeSectionPunctuation(rawDraft.methods);
    rawDraft.results = sanitizeSectionPunctuation(rawDraft.results);
    rawDraft.discussion = sanitizeSectionPunctuation(rawDraft.discussion);
    rawDraft.conclusion = sanitizeSectionPunctuation(rawDraft.conclusion);
    rawDraft.abstractObj = sanitizeSectionPunctuation(rawDraft.abstractObj);

    const proc = InTextNumberingEngine.process(rawDraft, this.papers);
    const finalDraft = proc.updatedManuscript;
    finalDraft.uncitedReferences = proc.uncitedReferences;
    finalDraft.citationWarnings = proc.warnings;
    finalDraft.isFullyGrounded = proc.isFullyGrounded;
    if (proc.orderedReferences && proc.orderedReferences.length > 0) {
      finalDraft.references = proc.orderedReferences;
    }
    return finalDraft;
  }
}

// ═══════════════════════════════════════════════════════════════
// DRAFT QUALITY CHECKS ENGINE
// ═══════════════════════════════════════════════════════════════
export class PaperReviewEngine {
  static audit(paper, papers, topic, options = {}) {
    const findings = [];
    let passCount = 0;
    const totalChecks = 6;
    const active = Array.isArray(papers) ? papers : [];
    const totalPapers = active.length;
    const validations = Array.isArray(options.validations)
      ? options.validations
      : (typeof STATE !== 'undefined' && Array.isArray(STATE.validations) ? STATE.validations : []);

    // 1. Relevance: % of included papers that pass concept screening (fail < 80%)
    let relPassedCount = 0;
    const relFailedTitles = [];
    active.forEach(p => {
      const rel = scoreHeuristicRelevance(p, topic || '');
      const passes = rel.totalConcepts >= 2
        ? (rel.detectedConceptsCount >= rel.totalConcepts)
        : (rel.score >= 50);
      if (passes) {
        relPassedCount++;
      } else {
        relFailedTitles.push((p && p.title ? p.title : 'Untitled').slice(0, 42));
      }
    });
    const relPct = totalPapers > 0 ? Math.round((relPassedCount / totalPapers) * 100) : 0;
    if (totalPapers > 0 && relPct >= 80) {
      passCount++;
      findings.push({
        name: 'Relevance & Concept Coverage',
        status: 'PASS',
        badge: `✔ ${relPct}% (${relPassedCount}/${totalPapers})`,
        color: 'var(--good)',
        detail: `${relPassedCount} of ${totalPapers} included papers (${relPct}%) passed P04 concept screening (≥ 80% threshold).`
      });
    } else {
      findings.push({
        name: 'Relevance & Concept Coverage',
        status: 'FAIL',
        badge: `❌ ${relPct}% (< 80%)`,
        color: '#dc2626',
        detail: totalPapers === 0
          ? 'No included papers to evaluate for topic relevance.'
          : `Only ${relPassedCount} of ${totalPapers} included papers (${relPct}%) passed concept screening (below 80% threshold). Off-topic or partial-concept records: ${relFailedTitles.slice(0, 3).join('; ')}.`
      });
    }

    // 2. Evidence mix: primary studies vs reviews; fail if < 30% primary for clinical/readiness question; show guideline count
    let primaryCount = 0;
    let reviewCount = 0;
    let guidelineInPool = 0;
    active.forEach(p => {
      const d = (classifyStudyDesign(p).name || '').toLowerCase();
      if (/\b(guideline|consensus|position statement|good practice|cpg)\b/.test(d)) {
        guidelineInPool++;
      } else if (/\b(review|meta-analysis|meta-analytic|umbrella)\b/.test(d)) {
        reviewCount++;
      } else if (/\b(rct|randomized controlled|randomised controlled|randomized clinical|cohort|diagnostic accuracy|diagnostic test|prediction model|prognostic|validation|case-control|cross-sectional|observational|clinical trial|controlled trial|case series|case report)\b/.test(d)) {
        primaryCount++;
      }
    });
    const storedGuidelines = (typeof STATE !== 'undefined' && Array.isArray(STATE.guidelineRecords)) ? STATE.guidelineRecords.length : 0;
    const guidelineCount = Math.max(guidelineInPool, storedGuidelines);
    const primaryPct = totalPapers > 0 ? Math.round((primaryCount / totalPapers) * 100) : 0;
    const isClinicalReadiness = /\b(ready|readiness|clinical|predict|outcome|outcomes|efficacy|safety|treatment|therapy|diagnosis|diagnostic|prognosis|prognostic|management|ivf)\b/i.test(topic || '');
    const evidenceMixOk = totalPapers > 0 && (!isClinicalReadiness || primaryPct >= 30);
    if (evidenceMixOk) {
      passCount++;
      findings.push({
        name: 'Evidence Mix & Study Design',
        status: 'PASS',
        badge: `✔ ${primaryPct}% Primary`,
        color: 'var(--good)',
        detail: `Primary studies: ${primaryCount}/${totalPapers} (${primaryPct}%), reviews: ${reviewCount}, society/reporting guidelines: ${guidelineCount}.`
      });
    } else {
      findings.push({
        name: 'Evidence Mix & Study Design',
        status: 'FAIL',
        badge: `❌ ${primaryPct}% Primary (< 30%)`,
        color: '#dc2626',
        detail: totalPapers === 0
          ? 'No studies included to evaluate evidence mix.'
          : `Primary studies account for ${primaryCount}/${totalPapers} (${primaryPct}%), below the 30% minimum for a clinical-readiness question (reviews: ${reviewCount}, guidelines: ${guidelineCount}).`
      });
    }

    // 3. Identifier integrity: papers with PMID or verified DOI (fail if any lacks both)
    const missingIdRecords = [];
    let withPmidOrVerifiedDoi = 0;
    active.forEach((p, idx) => {
      const hasPmid = Boolean(p && p.pmid && String(p.pmid).trim());
      const hasDoi = Boolean(p && normalizeDoi(p.doi || ''));
      const val = validations[idx];
      const doiRejected = val && val.valid === false && !hasPmid;
      if ((hasPmid || hasDoi) && !doiRejected) {
        withPmidOrVerifiedDoi++;
      } else {
        missingIdRecords.push((p && p.title ? p.title : `Record #${idx + 1}`).slice(0, 38));
      }
    });
    if (totalPapers > 0 && missingIdRecords.length === 0) {
      passCount++;
      findings.push({
        name: 'Identifier Integrity',
        status: 'PASS',
        badge: `✔ ${withPmidOrVerifiedDoi}/${totalPapers} Verified IDs`,
        color: 'var(--good)',
        detail: `All ${totalPapers} included references carry a PMID or Crossref/registry-verified DOI.`
      });
    } else {
      findings.push({
        name: 'Identifier Integrity',
        status: 'FAIL',
        badge: `❌ ${missingIdRecords.length} Missing ID(s)`,
        color: '#dc2626',
        detail: totalPapers === 0
          ? 'No references included to verify identifiers.'
          : `${missingIdRecords.length} of ${totalPapers} reference(s) lack both a PMID and a verified DOI: ${missingIdRecords.slice(0, 3).join('; ')}.`
      });
    }

    // 4. Bibliographic completeness: journal, volume, and pages present (fail if any missing)
    const incompleteBib = [];
    active.forEach((p, idx) => {
      const missing = [];
      if (!p || (!p.journal && !p.journalAbbrev)) missing.push('journal');
      if (!p || !p.volume) missing.push('volume');
      if (!p || !p.pages) missing.push('pages');
      if (missing.length > 0) {
        incompleteBib.push(`#${idx + 1} (${missing.join('/')})`);
      }
    });
    if (totalPapers > 0 && incompleteBib.length === 0) {
      passCount++;
      findings.push({
        name: 'Bibliographic Completeness',
        status: 'PASS',
        badge: `✔ ${totalPapers}/${totalPapers} Complete`,
        color: 'var(--good)',
        detail: `All ${totalPapers} references have complete journal, volume, and page/e-locator metadata.`
      });
    } else {
      findings.push({
        name: 'Bibliographic Completeness',
        status: 'FAIL',
        badge: `❌ ${incompleteBib.length} Incomplete`,
        color: '#dc2626',
        detail: totalPapers === 0
          ? 'No references available for bibliographic metadata check.'
          : `${incompleteBib.length} of ${totalPapers} reference(s) are missing journal, volume, or pages: ${incompleteBib.slice(0, 4).join(', ')}.`
      });
    }

    // 5. Retractions / expressions of concern (from P05/P06 data)
    const activeNotices = active.filter(p =>
      p && (p.isRetracted || p.hasExpressionOfConcern || p.updateType === 'retraction' || p.updateType === 'expression_of_concern' || isEditorialNotice(p))
    );
    const excludedRetractedCount = (typeof STATE !== 'undefined' && STATE.retractedExcludedCount) ? STATE.retractedExcludedCount : 0;
    const excludedRetractedPmids = (typeof STATE !== 'undefined' && Array.isArray(STATE.retractedRecords))
      ? STATE.retractedRecords.map(r => r && r.pmid ? `PMID:${r.pmid}` : (r && r.title)).filter(Boolean).slice(0, 5)
      : [];
    if (activeNotices.length === 0) {
      passCount++;
      findings.push({
        name: 'Retractions & Expressions of Concern',
        status: 'PASS',
        badge: excludedRetractedCount > 0 ? `✔ 0 Active (${excludedRetractedCount} Excluded)` : '✔ 0 Notices',
        color: 'var(--good)',
        detail: excludedRetractedCount > 0
          ? `${excludedRetractedCount} retracted/concern record(s) were filtered out before synthesis (${excludedRetractedPmids.join(', ') || 'screened'}); 0 remain in the active pool.`
          : 'Zero retractions, expressions of concern, or editorial notices detected in the active reference pool.'
      });
    } else {
      findings.push({
        name: 'Retractions & Expressions of Concern',
        status: 'FAIL',
        badge: `❌ ${activeNotices.length} Flagged`,
        color: '#dc2626',
        detail: `${activeNotices.length} active reference(s) carry a retraction, expression of concern, or editorial notice flag and must be removed.`
      });
    }

    // 6. Claim grounding: % of synthesis sentences with a supporting citation (and P11 passage grounding when present)
    let groundedCount = 0;
    let totalSentences = 0;
    if (paper && paper.claimGrounding && typeof paper.claimGrounding.totalCount === 'number') {
      groundedCount = paper.claimGrounding.groundedCount || 0;
      totalSentences = paper.claimGrounding.totalCount;
    } else if (paper) {
      const synthText = [paper.results || '', paper.discussion || ''].join(' ');
      const sentences = synthText
        .split(/(?<=[.!?])\s+/)
        .map(s => s.trim())
        .filter(s => s.length > 25 && !/^\d+\.\d+\s/.test(s));
      totalSentences = sentences.length;
      groundedCount = sentences.filter(s => /\[\d+(?:,\s*\d+)*\]/.test(s)).length;
    }
    const groundingPct = totalSentences > 0 ? Math.round((groundedCount / totalSentences) * 100) : 0;
    if (totalSentences > 0 && groundingPct >= 80) {
      passCount++;
      findings.push({
        name: 'Claim Grounding',
        status: 'PASS',
        badge: `✔ ${groundingPct}% (${groundedCount}/${totalSentences})`,
        color: 'var(--good)',
        detail: `${groundedCount} of ${totalSentences} synthesis sentences (${groundingPct}%) carry supporting citation grounding.`
      });
    } else {
      findings.push({
        name: 'Claim Grounding',
        status: 'FAIL',
        badge: `❌ ${groundingPct}% (< 80%)`,
        color: '#dc2626',
        detail: totalSentences === 0
          ? 'No synthesis sentences found to verify claim grounding.'
          : `Only ${groundedCount} of ${totalSentences} synthesis sentences (${groundingPct}%) have supporting citations/passages (< 80% threshold).`
      });
    }

    const badgeText = passCount < totalChecks
      ? `${passCount} of ${totalChecks} checks passed – review required`
      : `${passCount} of ${totalChecks} checks passed – review recommended`;

    return {
      passCount,
      totalChecks,
      allPassed: passCount === totalChecks,
      badgeText,
      findings,
      timestamp: new Date().toISOString()
    };
  }
}
