// Grounded synthesis, extraction table, outline mode & 6-point Draft quality checks
import { STATE, fetchWithTimeout, abortableSleep } from './state.js';
import { cleanHtmlText, cap, isEditorialNotice, normalizeDoi } from './parse/text.js';
import { getActiveDatabasesLabel } from './parse/papers.js';
import { classifyStudyDesign, scoreHeuristicRelevance } from './score.js';
import { repositionVancouverCitations, InTextNumberingEngine, formatPaperReferences } from './cite.js';

// ── Text helpers shared by deterministic & LLM extraction ─────────────
// Split on sentence-ending punctuation followed by whitespace and a capital/quote/bracket,
// so decimals ("AUC: 0.71"), "vs. 0.58" and "p < 0.05" are never cut.
export function splitSentences(text) {
  const clean = cleanHtmlText(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  return clean
    .split(/(?<=[.!?])\s+(?=[A-Z(\["'“])/)
    .map(x => x.trim())
    .filter(x => x.length >= 20);
}

const METRIC_WORD_RE = /\b(?:AUC|AUROC|ROC-AUC|C-statistic|c-index|sensitivity|specificity|accuracy|balanced accuracy|F1|PPV|NPV|precision|recall|kappa|Kendall's W|R\s?2|R²|odds ratio|hazard ratio|relative risk|risk ratio|risk difference|likelihood ratio|calibration|Brier)\b/i;
// OR / HR / RR only as upper-case abbreviations followed by a value, never the English word "or".
const METRIC_ABBR_RE = /\b(?:OR|HR|RR|aOR|aHR)\b(?=\s*(?:[=:(]|\d|of\b))/;
const HAS_NUMBER_RE = /\d/;
const METHODS_SENTENCE_RE = /\b(?:was|were) (?:evaluated|assessed|measured|calculated|used|employed|applied|compared|collected|developed|trained)\b|\b(?:we|this study) aim|\baimed to\b|\bobjective(?:s)? (?:was|were|is)\b|\bincluded\b.*\bbetween\b.*\b(?:19|20)\d{2}\b|^(?:background|objective|aims?|methods?|purpose|introduction)\b/i;

export function extractKeyMetricSentence(abstract) {
  const sentences = splitSentences(abstract);
  const candidates = sentences.filter(x => (METRIC_WORD_RE.test(x) || METRIC_ABBR_RE.test(x)) && HAS_NUMBER_RE.test(x.replace(/\b(?:19|20)\d{2}\b/g, '')) && !METHODS_SENTENCE_RE.test(x));
  const best = candidates.find(x => x.length <= 320) || '';
  return best;
}

// Keep the parts of an abstract that carry findings (RESULTS / CONCLUSIONS) when it must be shortened.
export function compactAbstractForLLM(abstract, maxChars = 1800) {
  const clean = cleanHtmlText(abstract || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const resIdx = clean.search(/\b(?:RESULTS?|MAIN RESULTS[^:]*|FINDINGS|RECENT FINDINGS)\s*:/);
  const concIdx = clean.search(/\b(?:CONCLUSIONS?|SUMMARY|SUMMARY ANSWER|INTERPRETATION)\s*:/);
  const sentences = splitSentences(clean);
  if (resIdx > 0 || concIdx > 0) {
    const start = resIdx > 0 ? resIdx : concIdx;
    const findings = clean.slice(start);
    const lead = sentences[0] && !findings.includes(sentences[0]) ? sentences[0] + ' … ' : '';
    const room = maxChars - lead.length;
    if (findings.length <= room) return lead + findings;
    // Prefer keeping the conclusion intact if the results are long.
    if (concIdx > start) {
      const conc = clean.slice(concIdx);
      const resPart = clean.slice(start, concIdx);
      const resRoom = Math.max(0, room - conc.length - 3);
      const resSents = splitSentences(resPart);
      let kept = '';
      for (const x of resSents) { if ((kept + ' ' + x).length > resRoom) break; kept = kept ? kept + ' ' + x : x; }
      return (lead + kept + ' … ' + conc).slice(0, maxChars + 400);
    }
    return lead + findings.slice(0, room);
  }
  // Unstructured abstract: first sentence (question) + as many closing sentences (findings) as fit.
  const first = sentences[0] || '';
  const tail = [];
  let len = first.length;
  for (let i = sentences.length - 1; i > 0; i--) {
    if (len + sentences[i].length + 1 > maxChars) break;
    tail.unshift(sentences[i]);
    len += sentences[i].length + 1;
  }
  return [first, tail.length ? '… ' + tail.join(' ') : ''].join(' ').trim();
}

function llmErrorFromResponse(res, data, stage) {
  const err = new Error(data?.error ? `${stage}: ${data.error}` : `${stage} failed (HTTP ${res.status})`);
  err.status = res.status;
  err.reason = data?.reason || (res.status === 429 ? 'provider_rate_limited' : (res.status === 503 ? 'not_configured' : 'server_error'));
  err.retryAfterSec = Number(data?.retryAfterSec) || Number(res.headers?.get?.('retry-after')) || null;
  return err;
}

// POST to /api/generate, waiting out provider rate limits (429) a bounded number of times.
async function postGenerate(body, { signal, stage, stageKey, onStatus, attempts = 3, timeoutMs = 90000 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const res = await fetchWithTimeout('/api/generate', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, timeoutMs);
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.ok) return data || {};
    lastErr = llmErrorFromResponse(res, data, stage);
    const retryable = res.status === 429 || res.status === 502 || res.status === 504;
    if (!retryable || attempt === attempts) break;
    const waitSec = Math.min(Math.max(lastErr.retryAfterSec || (res.status === 429 ? 20 : 4), 3), 30);
    if (typeof onStatus === 'function') {
      onStatus(`${stage}: AI provider ${res.status === 429 ? 'rate limit reached' : 'temporarily unavailable'} — retrying in ${Math.round(waitSec)} s (attempt ${attempt + 1} of ${attempts})…`, stageKey);
    }
    await abortableSleep(waitSec * 1000, signal);
  }
  throw lastErr;
}

export function describeLLMError(err) {
  if (!err) return 'Unknown error';
  if (err.reason === 'provider_rate_limited' || err.status === 429) {
    return 'The AI provider\'s rate limit was reached and did not clear after several retries (HTTP 429).';
  }
  if (err.reason === 'not_configured' || err.status === 503) return 'No AI provider key is configured on the server.';
  if (err.name === 'TimeoutError' || /timed out|timeout/i.test(err.message || '')) return 'The AI request timed out.';
  if (err.reason === 'invalid_model_output') return 'The AI returned malformed output.';
  return `The AI request failed (${err.message || 'server error'}).`;
}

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
    const sentences = splitSentences(abstract);
    if (!sentences.length) return '';
    const findingRe = /\b(?:auc|auroc|sensitivity|specificity|accuracy|c-statistic|odds ratio|hazard ratio|relative risk|95%|ci\b|outperform|inferior|superior|noninferior|demonstrated|showed|revealed|found|observed|reported|associated with|significantly|achieved|improved|reduced|increased|did not|no (?:significant )?difference|recommend|concluded|suggest|indicate)/i;
    const scored = sentences.map((x, i) => {
      let score = 0;
      if (findingRe.test(x)) score += 2;
      if (HAS_NUMBER_RE.test(x.replace(/\b(?:19|20)\d{2}\b/g, ''))) score += 1;
      if (METRIC_WORD_RE.test(x) || METRIC_ABBR_RE.test(x)) score += 1;
      if (i >= sentences.length / 2) score += 1;
      if (METHODS_SENTENCE_RE.test(x)) score -= 4;
      if (x.length > 400) score -= 3;
      return { x, i, score };
    });
    scored.sort((a, b) => b.score - a.score || b.i - a.i);
    const best = scored.find(o => o.x.length <= 400) || null;
    return best && best.score > 0 ? best.x : '';
  }

  extractExplicitConclusion(paper) {
    if (paper?.structuredSections && typeof paper.structuredSections === 'object') {
      for (const [k, v] of Object.entries(paper.structuredSections)) {
        if (/conclusion/i.test(k) && v && String(v).trim().length > 15) {
          return splitSentences(String(v)).slice(0, 2).join(' ');
        }
      }
    }
    const clean = cleanHtmlText(paper?.abstract || '');
    const m = clean.match(/\b(?:CONCLUSIONS?|SUMMARY ANSWER)\s*:\s*([\s\S]{20,}?)(?=\s+[A-Z][A-Z /&-]{3,}:|$)/);
    if (m && m[1]) return splitSentences(m[1]).slice(0, 2).join(' ');
    return '';
  }

  buildDeterministicExtractions() {
    return this.papers.map((pp, idx) => {
      const des = classifyStudyDesign(pp).name;
      const verbatim = this.extractVerbatimSentence(pp.abstract);
      const concl = this.extractExplicitConclusion(pp);
      const metricSentence = extractKeyMetricSentence(pp.abstract);
      const nMatch = cleanHtmlText(pp.abstract || '').match(/\b(?:n\s*=\s*|total of\s+|including\s+)(\d[\d,]*)\s*(?:patients|cycles|embryos|oocytes|women|participants|cases|studies)?/i);
      return {
        refId: idx + 1,
        pmid: pp.pmid || '',
        doi: pp.doi || '',
        citationLabel: `${(pp.authors || 'Unknown').split(',')[0].trim()} (${pp.year || 'n.d.'})`,
        design: des,
        population_setting: 'Not extracted without LLM',
        n: nMatch ? nMatch[0].trim() : 'Not stated in abstract',
        model_type: /\b(llm|large language model|gpt|chatgpt|deep learning|cnn|neural network|machine learning|random forest)\b/i.test(`${pp.title} ${pp.abstract}`)
          ? (pp.title + ' ' + pp.abstract).match(/\b(large language models?|llms?|gpt-?\d*|chatgpt|deep learning|convolutional neural networks?|machine learning|random forest)\b/i)[0]
          : 'Not specified',
        validation_type: /\bexternal validation\b/i.test(pp.abstract || '')
          ? 'External validation'
          : (/\bprospective\b/i.test(pp.abstract || '') ? 'Prospective' : (/\bretrospective\b/i.test(pp.abstract || '') ? 'Retrospective' : 'Not stated')),
        outcome: (pp.meshTerms && pp.meshTerms.length) ? pp.meshTerms.slice(0, 2).join('; ') : 'See source record',
        key_metric_with_ci: metricSentence || 'Not extracted without LLM',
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
    // Avoid a double colon when the topic already contains one ("X: Are Y Ready?").
    const sep = cleanTopic.includes(':') ? ' — ' : ': ';
    const typeLabel = this.articleType === 'commentary'
      ? 'Evidence-Based Commentary Outline'
      : this.articleType === 'rapid'
        ? 'Rapid Review Evidence Outline'
        : 'Narrative Review Evidence Outline';
    return `${cap(cleanTopic)}${sep}${typeLabel} (${this.papers.length} Included Studies)`;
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
    const qBlocks = (qp && Array.isArray(qp.concepts)) ? qp.concepts.filter(c => !c.optional) : [];
    const conceptDesc = qBlocks.length > 0
      ? ` Fielded boolean concept blocks (${qBlocks.map(c => c.label).join(' AND ')}) were executed per source.`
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

    const p1 = `2.1 Search Sources, Query Execution & Screening\n\nSearches were executed across ${dbName} for the topic "${this.topic}".${conceptDesc}${customNote} ${yearFilter} ${(pc.databaseHits && pc.databaseHits > identified) ? `The queries matched ${pc.databaseHits} records, of which the ${identified} top-ranked were retrieved` : `Across queried databases, ${identified} candidate records were retrieved`} (${dups} duplicates excluded; ${STATE.retractedExcludedCount || 0} retracted record(s) removed prior to screening), leaving ${deduplicated} unique records. Concept-coverage screening excluded ${screenedExc} off-topic record(s), yielding ${n} included records spanning ${minY}–${maxY}.`;
    const p2 = `2.2 Study Design Classification & Accessibility\n\nIncluded records comprised: ${designSummary}. Open-access status (verified via source open-access license metadata) was confirmed for ${oaCount} of ${n} records (${Math.round(oaCount / (n || 1) * 100)}%). Identifier verification was performed against ${dbListLabel} and Crossref DOI metadata.`;
    if (this.articleType === 'commentary') {
      // A commentary is argument-led: one short evidence-base statement, not a PRISMA-style Methods section.
      return `This commentary draws on ${n} records retrieved from ${dbName} (${minY}–${maxY}) for the question "${this.topic}" and retained after topic-concept screening (${designSummary}). Open-access status was confirmed for ${oaCount} of ${n} records (${Math.round(oaCount / (n || 1) * 100)}%). It is not a systematic review: study selection was not exhaustive and risk of bias was not formally assessed.`;
    }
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
      background: this.llmError
        ? `Evidence Table & Structured Outline Only (AI synthesis unavailable: ${this.llmError}). Question: "${this.topic}".`
        : `Evidence Table & Structured Outline Only (No LLM key configured on server). Question: "${this.topic}".`,
      objective: `To compile a source-traced evidence table and structured ${this.articleType} outline from ${n} retrieved records without ungrounded narrative synthesis.`,
      methods: `${cap(dbLabel)} were queried (${minY}–${maxY}; ${STATE.duplicatesRemoved || 0} duplicates excluded; ${screenedExc} excluded by concept screening), yielding ${n} unique records (${oaCount} verified open-access).`,
      results: `Structured per-paper metadata and verbatim supporting sentences were extracted for all ${extractions.length} included records ${this.cite(...this.papers.map((_, i) => i))}.`,
      conclusion: this.llmError
        ? `AI prose synthesis could not be completed for this run; retry generation, and apply human appraisal of the extracted evidence table before formulating conclusions.`
        : `LLM prose synthesis requires a server-side LLM_API_KEY; human appraisal of the extracted evidence table and retrieved guidelines is required to formulate final conclusions.`
    };
  }

  _groupExtractionsByTier(extractions) {
    const tiers = [
      { key: 'rct', title: 'Randomized Controlled Trials & Interventional Studies', items: [] },
      { key: 'sr', title: 'Systematic Reviews & Meta-Analyses', items: [] },
      { key: 'obs', title: 'Observational, Cohort & Diagnostic/Prognostic Studies', items: [] },
      { key: 'gl', title: 'Society Guidelines & Consensus Statements', items: [] },
      { key: 'other', title: 'Preclinical, Mechanistic & Other Supporting Records', items: [] }
    ];
    (extractions || []).forEach((ex, i) => {
      const d = String(ex.design || '').toLowerCase();
      const entry = { ex, idx: i };
      if (/guideline|consensus/.test(d)) tiers[3].items.push(entry);
      else if (/randomized|rct|clinical trial/.test(d)) tiers[0].items.push(entry);
      else if (/systematic review|meta-analysis/.test(d)) tiers[1].items.push(entry);
      else if (/cohort|case-control|cross-sectional|diagnostic|prognostic|prospective|retrospective|observational/.test(d)) tiers[2].items.push(entry);
      else tiers[4].items.push(entry);
    });
    return tiers.filter(t => t.items.length > 0);
  }

  _formatTierNarrative(entries) {
    return entries.map(({ ex, idx }) => {
      const details = [ex.design];
      if (ex.validation_type && ex.validation_type !== 'Not stated') details.push(ex.validation_type);
      if (ex.n && ex.n !== 'Not stated in abstract') details.push(ex.n);
      const metaTag = details.filter(Boolean).join('; ');
      const metricPart = (ex.key_metric_with_ci && ex.key_metric_with_ci !== 'Not extracted without LLM')
        ? ` (reported metric: ${ex.key_metric_with_ci})`
        : '';
      const sent = String(ex.verbatim_supporting_sentence || '').trim().replace(/\s+/g, ' ');
      const body = sent && sent !== 'No abstract available for this record.'
        ? `reported: "${sent.replace(/\.$/, '')}"`
        : 'did not provide an indexed abstract; refer to the full-text record for quantitative endpoints';
      return `${ex.citationLabel} [${metaTag}]${metricPart} ${body} ${this.cite(idx)}.`;
    }).join(' ');
  }

  generateOutlineSections(extractions) {
    const n = this.papers.length;
    const { minY, maxY } = this.getYearBounds();
    const oaCount = this.getOpenAccessCount();
    const kwList = this.generateKeywords();
    const kwPhrase = kwList.length ? kwList.join(', ') : this.topic;
    const currentRecs = this.generateCurrentRecommendationsParagraph();
    const tiers = this._groupExtractionsByTier(extractions);

    const tierCounts = {
      rct: tiers.find(t => t.key === 'rct')?.items.length || 0,
      sr: tiers.find(t => t.key === 'sr')?.items.length || 0,
      obs: tiers.find(t => t.key === 'obs')?.items.length || 0,
      gl: tiers.find(t => t.key === 'gl')?.items.length || 0,
      other: tiers.find(t => t.key === 'other')?.items.length || 0
    };
    const extValCount = (extractions || []).filter(e => e.validation_type === 'External validation').length;
    const missingAbsCount = (extractions || []).filter(e => String(e.verbatim_supporting_sentence || '').startsWith('No abstract available')).length;

    const intro = [
      `1.1 Clinical Context & Rationale\n\nThis ${this.articleType === 'commentary' ? 'evidence-based commentary' : this.articleType === 'rapid' ? 'rapid review' : 'narrative review'} addresses "${this.topic}" across ${n} peer-reviewed and indexed records published between ${minY} and ${maxY}. Core thematic domains captured by Medical Subject Headings (MeSH) and concept indexing include ${kwPhrase}.`,
      `1.2 Scope & Evidence Architecture\n\nOf the ${n} included records, ${tierCounts.rct} were classified as randomized or interventional trials, ${tierCounts.sr} as systematic reviews or meta-analyses, ${tierCounts.obs} as observational or diagnostic/prognostic cohorts, ${tierCounts.gl} as society guidelines or consensus statements, and ${tierCounts.other} as preclinical, mechanistic, or other supporting literature. Each finding below is directly traced to its source record in the Evidence Extraction Table.`
    ].join('\n\n');

    const resultsSections = tiers.map((tier, tIdx) => {
      const subNum = `3.${tIdx + 1}`;
      const narrative = this._formatTierNarrative(tier.items);
      return `${subNum} ${tier.title} (n=${tier.items.length})\n\n${narrative}`;
    });
    const results = resultsSections.length
      ? resultsSections.join('\n\n')
      : '3.1 Extracted Evidence Summary\n\nNo eligible records were available for synthesis.';

    const gapNotes = [];
    if (tierCounts.rct === 0) gapNotes.push('no randomized controlled trials were retrieved in this sample, limiting causal inference');
    if (tierCounts.gl === 0) gapNotes.push('no society guideline or consensus document was captured in the primary pool');
    if (extValCount === 0 && tierCounts.obs > 0) gapNotes.push('external validation was not explicitly reported across the retrieved observational/modeling abstracts');
    if (missingAbsCount > 0) gapNotes.push(`${missingAbsCount} record(s) lacked an indexed abstract and require full-text verification`);
    const gapSummary = gapNotes.length
      ? `Key evidence gaps identified in this corpus include: ${gapNotes.join('; ')}.`
      : 'Both primary interventional/observational evidence and guideline context were represented in the retrieved corpus.';

    const discussion = [
      `4.1 Current Recommendations & Guideline Alignment\n\n${currentRecs}`,
      `4.2 Methodological Quality, Validation & Reporting Standards\n\nAcross the ${n} included records, ${oaCount} (${Math.round(oaCount / (n || 1) * 100)}%) carried verified open-access metadata and ${extValCount} explicitly reported external validation in the abstract. Formal risk-of-bias appraisal (e.g., RoB 2 for trials, AMSTAR 2 for systematic reviews, PROBAST/TRIPOD+AI for prediction studies, or Newcastle-Ottawa Scale for observational cohorts) should be applied to each primary record prior to clinical adoption.`,
      `4.3 Evidence Gaps & Clinical Implications\n\n${gapSummary} Clinicians and reviewers should interpret individual effect sizes in the context of study design hierarchy, population heterogeneity, and full-text verification. ${this.llmError ? 'AI narrative synthesis was attempted but unavailable for this run; retry generation for a full draft.' : 'For full AI-authored narrative prose synthesis beyond deterministic source-traced extraction, configure a server-side LLM_API_KEY.'}`
    ].join('\n\n');

    const conclusion = `Based on ${n} source-verified records (${minY}–${maxY}) addressing "${this.topic}", the retrieved evidence base comprises ${tierCounts.sr} systematic review(s)/meta-analys(es), ${tierCounts.rct} randomized/interventional trial(s), ${tierCounts.obs} observational/cohort stud(ies), and ${tierCounts.gl} guideline/consensus record(s). Direct clinical conclusions should prioritize the highest-tier studies and society guidelines cited above, supplemented by formal risk-of-bias appraisal and full-text review.`;

    return { intro, results, discussion, conclusion };
  }

  generate(options = {}) {
    this.llmError = options.llmError || null;
    const extractions = this.buildDeterministicExtractions();
    const outline = this.generateOutlineSections(extractions);
    const rawDraft = {
      isOutlineOnly: true,
      llmError: this.llmError,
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

  async generateWithLLM(signal, options = {}) {
    const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
    const guidelinesPayload = (this.papers || [])
      .filter(pp => pp && (pp.isGuideline || classifyStudyDesign(pp).name === 'Guideline / Consensus'))
      .map((g, i) => ({
        title: g.title,
        year: g.year,
        authors: g.authors,
        currency: g.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(g) : null)
      }));

    // Stage A: Per-paper structured extraction.
    // Abstracts are compacted results-first (never blindly truncated) and rows are mapped by refId.
    // For >10 papers, deterministic extraction is used so the provider budget is reserved for synthesis.
    const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
    const detExtractions = this.buildDeterministicExtractions();
    const allExtractions = detExtractions.map(d => ({ ...d, extractionSource: 'deterministic' }));
    this.extractionStats = { llmRows: 0, fallbackRows: 0, mode: this.papers.length > 10 ? 'deterministic' : 'llm' };
    if (this.papers.length <= 10) {
      const BATCH = 5;
      for (let i = 0; i < this.papers.length; i += BATCH) {
        const slice = this.papers.slice(i, i + BATCH);
        const batch = slice.map(p => ({
          title: p.title || '',
          authors: p.authors || '',
          year: p.year || '',
          journal: p.journalAbbrev || p.journal || '',
          pmid: p.pmid || '',
          doi: p.doi || '',
          pubTypes: p.pubTypes || [],
          abstract: compactAbstractForLLM(p.abstract, 1800)
        }));
        onStatus(`Extracting structured evidence with the AI (papers ${i + 1}–${i + slice.length} of ${this.papers.length})…`, 'extract');
        try {
          const data = await postGenerate({ mode: 'extract', papers: batch }, { signal, stage: 'Evidence extraction', stageKey: 'extract', onStatus, attempts: 2, timeoutMs: 60000 });
          const rows = Array.isArray(data.extractions) ? data.extractions : [];
          const byLocalId = new Map();
          rows.forEach((row, pos) => {
            const local = Number(row && row.refId);
            const key = Number.isInteger(local) && local >= 1 && local <= slice.length ? local : (rows.length === slice.length ? pos + 1 : null);
            if (key && !byLocalId.has(key)) byLocalId.set(key, row);
          });
          for (let j = 0; j < slice.length; j++) {
            const row = byLocalId.get(j + 1);
            const fallbackRow = detExtractions[i + j];
            if (!row) { this.extractionStats.fallbackRows++; continue; }
            const cleaned = {};
            Object.entries(row).forEach(([k, v]) => { if (v !== null && v !== undefined && String(v).trim() !== '') cleaned[k] = v; });
            allExtractions[i + j] = {
              ...fallbackRow,
              ...cleaned,
              citationLabel: fallbackRow.citationLabel,
              pmid: fallbackRow.pmid,
              doi: fallbackRow.doi,
              refId: i + j + 1,
              extractionSource: 'llm'
            };
            this.extractionStats.llmRows++;
          }
        } catch (batchErr) {
          if (batchErr?.name === 'AbortError') throw batchErr;
          this.extractionStats.fallbackRows += slice.length;
          console.warn(`AI extraction for papers ${i + 1}-${i + slice.length} fell back to deterministic extraction:`, batchErr?.message || batchErr);
        }
      }
    }

    // Stage B: Synthesis from compact extraction table + P11 grounding verification
    const compactExtractions = allExtractions.map(ex => {
      const row = {
        refId: ex.refId,
        citationLabel: ex.citationLabel || '',
        design: ex.design || ''
      };
      if (ex.population_setting && !/^not (?:extracted|specified)/i.test(ex.population_setting)) row.population_setting = String(ex.population_setting).slice(0, 200);
      if (ex.n && ex.n !== 'Not stated in abstract') row.n = ex.n;
      if (ex.validation_type && ex.validation_type !== 'Not stated') row.validation_type = ex.validation_type;
      if (ex.key_metric_with_ci && ex.key_metric_with_ci !== 'Not extracted without LLM') row.key_metric_with_ci = String(ex.key_metric_with_ci).slice(0, 320);
      if (ex.authors_conclusion && ex.authors_conclusion !== 'See verbatim sentence' && ex.authors_conclusion !== 'Not explicitly stated in abstract') {
        row.authors_conclusion = String(ex.authors_conclusion).slice(0, 400);
      }
      if (ex.verbatim_supporting_sentence && !/^No abstract available/.test(ex.verbatim_supporting_sentence)) {
        row.verbatim_supporting_sentence = String(ex.verbatim_supporting_sentence);
      }
      return row;
    });

    const pc = STATE.prismaCounts || {};
    const queryMeta = {
      sources: getActiveDatabasesLabel(STATE.selectedSources),
      identified: pc.identified ?? this.papers.length,
      databaseHits: pc.databaseHits ?? undefined,
      deduplicated: pc.deduplicated ?? this.papers.length,
      excludedByScreening: pc.excludedByScreening ?? 0,
      included: this.papers.length,
      yearBounds: this.getYearBounds()
    };

    onStatus('Writing the draft with the AI and checking every claim against the evidence…', 'synthesize');
    let synthData = await postGenerate({
      mode: 'synthesize',
      topic: this.topic,
      articleType: this.articleType,
      extractions: compactExtractions,
      guidelines: guidelinesPayload,
      queryMeta
    }, { signal, stage: 'Draft synthesis', stageKey: 'synthesize', onStatus, attempts: 3, timeoutMs: 90000 });

    // Commentaries still under the target length get one follow-up expansion request
    // (a fresh server request, so it is not squeezed by the first request's time limit).
    const LENGTH_TARGET = 950;
    if (this.articleType === 'commentary' && !synthData.expanded && Number(synthData.bodyWords) > 0 && Number(synthData.bodyWords) < LENGTH_TARGET) {
      onStatus(`Expanding the draft to full commentary length (${synthData.bodyWords} of ${LENGTH_TARGET}+ words)…`, 'expand');
      try {
        // Brief pause so the provider's per-minute token budget can recover after synthesis.
        await abortableSleep(6000, signal);
        const x = await postGenerate({
          mode: 'expand',
          topic: this.topic,
          articleType: this.articleType,
          extractions: compactExtractions,
          guidelines: guidelinesPayload,
          queryMeta,
          synthesis: synthData.synthesis
        }, { signal, stage: 'Draft expansion', stageKey: 'expand', onStatus, attempts: 3, timeoutMs: 90000 });
        if (x && x.expanded && x.synthesis) {
          synthData = { ...synthData, synthesis: x.synthesis, grounding: x.grounding, expanded: true, bodyWords: x.bodyWords };
        }
      } catch (xErr) {
        if (xErr?.name === 'AbortError') throw xErr;
        console.warn('Draft expansion unavailable; keeping the verified draft:', xErr?.message || xErr);
      }
    }
    onStatus('Formatting citations and running the draft quality checks…', 'verify');
    const s = synthData.synthesis || {};
    // Surface server-side plausibility warnings in the evidence table.
    const rowFlags = synthData.rowFlags || {};
    allExtractions.forEach(ex => {
      const flag = rowFlags[ex.refId];
      if (flag) {
        ex.plausibility_flag = flag;
        ex.risk_of_bias_notes = [flag, ex.risk_of_bias_notes].filter(Boolean).join(' ');
      }
    });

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
      regenerationError: synthData.regenerationError || null,
      extractionStats: this.extractionStats,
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
      const missingReq = Array.isArray(rel.missingRequired) ? rel.missingRequired : (rel.missingConcepts || []);
      const passes = rel.totalConcepts >= 2
        ? (missingReq.length === 0)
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
    const verifierFailed = Boolean(paper && paper.claimGrounding && paper.claimGrounding.passed === false);
    const flaggedCount = verifierFailed
      ? new Set([
          ...(paper.claimGrounding.ungroundedSentences || []),
          ...(paper.claimGrounding.invalidCitations || []).map(x => x.sentence),
          ...(paper.claimGrounding.claimMismatches || []).map(x => x.sentence),
          ...(paper.claimGrounding.plausibilityOmissions || []).map(x => x.sentence)
        ]).size
      : 0;
    if (verifierFailed) {
      findings.push({
        name: 'Claim Grounding',
        status: 'FAIL',
        badge: `❌ ${flaggedCount} Unverified Claim(s)`,
        color: '#dc2626',
        detail: `Source verification flagged ${flaggedCount} sentence(s) whose citation or numbers could not be matched to the cited evidence rows (${groundedCount} of ${totalSentences} sentences verified). Flagged sentences are listed at the top of the draft and must be corrected or removed.`
      });
    } else if (totalSentences > 0 && groundingPct >= 80) {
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
