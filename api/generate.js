// Server-side provider-agnostic LLM generation endpoint for SciDraft AI (P11)
// Keys live strictly in Vercel / server env vars: LLM_PROVIDER, LLM_API_KEY, LLM_MODEL, LLM_BASE_URL.

const { isAllowedOrigin, requireAllowedOrigin, checkRateLimit } = require('./_security.js');

function isLLMConfigured(env = process.env) {
  return Boolean((env.LLM_API_KEY || '').trim());
}

function getLLMConfig(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'openai').trim().toLowerCase() || 'openai';
  const apiKey = (env.LLM_API_KEY || '').trim();
  const defaultModels = {
    openai: 'gpt-4o-mini',
    openai_compatible: 'gpt-4o-mini',
    anthropic: 'claude-3-5-sonnet-latest',
    gemini: 'gemini-2.0-flash'
  };
  const model = (env.LLM_MODEL || defaultModels[provider] || 'gpt-4o-mini').trim();
  const baseUrl = (env.LLM_BASE_URL || '').trim().replace(/\/+$/, '');
  return { provider, apiKey, model, baseUrl };
}

function extractJsonPayload(rawText) {
  const text = String(rawText || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const firstObj = candidate.indexOf('{');
  const firstArr = candidate.indexOf('[');
  let start = -1;
  if (firstObj !== -1 && firstArr !== -1) start = Math.min(firstObj, firstArr);
  else start = Math.max(firstObj, firstArr);
  if (start === -1) throw new Error('LLM did not return JSON');
  const slice = candidate.slice(start);
  return JSON.parse(slice);
}

function makeProviderError(providerName, res) {
  const err = new Error(`${providerName} HTTP ${res.status}`);
  err.status = res.status === 429 ? 429 : 502;
  err.providerStatus = res.status;
  const ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
  const raSec = ra != null ? parseFloat(ra) : NaN;
  if (Number.isFinite(raSec) && raSec >= 0) err.retryAfterSec = raSec;
  return err;
}

const sleepMs = ms => new Promise(r => setTimeout(r, ms));

// Retries provider rate limits (429) and transient 5xx inside a fixed time budget so a
// single short burst does not fail the whole request.
async function callLLMProvider(systemPrompt, userPrompt, opts = {}) {
  const maxAttempts = opts.maxAttempts || 3;
  const deadline = Date.now() + (Number.isFinite(opts.budgetMs) ? opts.budgetMs : 40000);
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const remaining = deadline - Date.now();
      return await callLLMProviderOnce(systemPrompt, userPrompt, { ...opts, timeoutMs: Math.min(30000, remaining) });
    } catch (err) {
      lastErr = err;
      const retryable = err && (err.providerStatus === 429 || (err.providerStatus >= 500 && err.providerStatus < 600));
      if (!retryable || attempt === maxAttempts) throw err;
      const waitMs = Math.min(
        Number.isFinite(err.retryAfterSec) ? err.retryAfterSec * 1000 + 250 : 2000 * attempt,
        15000
      );
      if (Date.now() + waitMs > deadline) throw err;
      await (opts.sleep || sleepMs)(waitMs);
    }
  }
  throw lastErr;
}

async function callLLMProviderOnce(systemPrompt, userPrompt, opts = {}) {
  const env = opts.env || process.env;
  const cfg = getLLMConfig(env);
  if (!cfg.apiKey) {
    const err = new Error('LLM_API_KEY is not configured on the server');
    err.status = 503;
    throw err;
  }

  const fetchFn = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) throw new Error('Fetch implementation unavailable');

  const perCallMs = Math.max(5000, Math.min(30000, Number(opts.timeoutMs) || 30000));
  const signal = opts.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(perCallMs) : undefined);

  if (cfg.provider === 'anthropic') {
    const url = (cfg.baseUrl || 'https://api.anthropic.com') + '/v1/messages';
    const res = await fetchFn(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: opts.maxTokens || 6000,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }]
      })
    });
    if (!res.ok) throw makeProviderError('Anthropic', res);
    const data = await res.json();
    return (data.content || []).map(c => c.text || '').join('\n');
  }

  if (cfg.provider === 'gemini') {
    const base = cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    const url = `${base}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetchFn(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: opts.maxTokens || 6500,
          responseMimeType: 'application/json'
        }
      })
    });
    if (!res.ok) throw makeProviderError('Gemini', res);
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || '';
  }

  // Default: OpenAI or OpenAI-compatible Chat Completions
  const url = (cfg.baseUrl || 'https://api.openai.com/v1') + '/chat/completions';
  const res = await fetchFn(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.2,
      max_tokens: opts.maxTokens || 5000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    })
  });
  if (!res.ok) throw makeProviderError('LLM provider', res);
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

function buildExtractionPrompt(papers) {
  const systemPrompt = [
    'You are a biomedical evidence extraction engine.',
    'Extract structured facts ONLY from the provided paper titles, abstracts, and metadata.',
    'Never invent sample sizes, metrics, confidence intervals, or conclusions not present in the source text. Use null when a field is not reported. authors_conclusion must paraphrase the stated results/conclusion, never the study aim. Keep the authors\' own caveats (e.g. exploratory, single-centre, no external validation).',
    'You MUST return exactly one object for EVERY paper provided (same count, same order), each carrying its refId.',
    'Return strict JSON: { "extractions": [ ... ] } with one object per paper in the exact order provided.',
    'Each object must have keys: refId (integer 1..N), design, population_setting, n, model_type, validation_type, outcome, key_metric_with_ci, risk_of_bias_notes, authors_conclusion, verbatim_supporting_sentence.'
  ].join(' ');

  const compactPapers = papers.map((p, idx) => ({
    refId: idx + 1,
    pmid: p.pmid || '',
    doi: p.doi || '',
    year: p.year || '',
    journal: p.journalAbbrev || p.journal || '',
    pubTypes: Array.isArray(p.pubTypes) ? p.pubTypes : (p.pubType ? [p.pubType] : []),
    title: p.title || '',
    abstract: String(p.abstract || '').slice(0, 2400)
  }));

  const userPrompt = `Extract structured evidence JSON for these ${compactPapers.length} papers:\n${JSON.stringify(compactPapers, null, 2)}`;
  return { systemPrompt, userPrompt };
}

const EVIDENCE_RULES = [
  'EVIDENCE-HANDLING RULES (apply to every sentence):',
  '6. Weigh evidence by design. Randomized trials and systematic reviews/meta-analyses outrank retrospective or single-centre model-development studies; name the design when citing a finding (e.g. "a single-centre retrospective study [3]").',
  '7. Copy figures exactly as they appear in the cited row and place the citation immediately after the figures it supports. Never combine figures from different studies under one citation, and never describe one study\'s result using another study\'s population, outcome or model.',
  '8. Preserve the authors\' caveats (exploratory, single-centre, internal validation only, small sample). Never upgrade a finding beyond the row\'s wording (no "accurate", "successful" or "superior" unless the row says so).',
  '9. Distinguish surrogate endpoints (AUC, implantation, clinical pregnancy, blastocyst yield) from live birth and patient-important outcomes.',
  '10. Never use animal, in-vitro or laboratory-only studies as evidence about patients.',
  '11. Describe what a society recommends ONLY if that guideline is in the provided guidelines array. If the guidelines array is empty, the recommendations statement must read exactly: "Current recommendations: No society guideline addressing this question was retrieved."',
  '12. Never make absence claims (e.g. "no adverse events were reported") unless a row explicitly states it. Omit background epidemiology or cost figures that no row supports.',
  '13. Explicitly confront the strongest contradictory, null or negative evidence in the table; do not present only supportive findings.',
  '14. When a row carries plausibility_flag, any figure you cite from it must be accompanied by an explicit caution in the same sentence (e.g. possible overfitting, data leakage, or lack of external validation). The flag is SciDraft\'s own appraisal, not the authors\': state the caution in your own voice (e.g. "a value this high suggests possible overfitting") and never write that the authors raised it unless the row says so. Do not describe such figures as "strong" or "excellent".',
  '15. Write every count as digits ("20 studies", not "twenty studies") and only use counts that appear in the cited row. Use design words (prospective, randomized, externally validated, multicentre) and evaluative words (accurate, successful, superior, robust) only when the cited row itself uses them.'
].join('\n');

function buildSynthesisPrompt(topic, articleType, extractions, guidelines = [], queryMeta = {}, rejectionFeedback = '') {
  const type = ['commentary', 'narrative', 'rapid'].includes(articleType) ? articleType : 'commentary';
  const recLine = guidelines && guidelines.length
    ? 'Begin the recommendations subsection with "Current recommendations: " and summarize only the provided guidelines.'
    : 'Write the recommendations subsection as exactly: "Current recommendations: No society guideline addressing this question was retrieved."';
  const structureNote = type === 'commentary'
    ? [
        'Article type: Scientific Commentary (argument-led, Vancouver style). It is NOT a systematic review and must not imitate IMRaD.',
        'title: An argumentative title that states the position taken on the question.',
        'thesis: One sentence stating the central argument.',
        'abstractObj (180-220 words in total): background (2 sentences of context), objective (the argument this commentary makes), results (the key evidence for AND against, with exact figures and citations), conclusion (the position taken and what evidence would change it).',
        'intro (2 paragraphs, subheaders "1.1 The question and why it matters" and "1.2 Central argument").',
        'results = "Appraisal of the Evidence" (3-4 thematic subsections numbered 3.1, 3.2, 3.3 ... whose headings you choose from what the evidence actually shows, e.g. discrimination versus clinical impact, validation and generalisability, decisive trials). Do NOT include fixed template headings such as Safety/Tolerability unless the table reports safety data.',
        `discussion = "Counterpoints, Implications & Research Agenda" with subsections: 4.1 Current recommendations (${recLine}); 4.2 The strongest counter-argument and how it is answered; 4.3 What would make these tools ready (concrete evidentiary criteria, e.g. external validation, calibration, prospective impact studies or randomized trials with live-birth outcomes, TRIPOD+AI/CONSORT-AI reporting); 4.4 Research agenda.`,
        'conclusion (1 paragraph): a direct answer to the question, consistent with the evidence presented.',
        'LENGTH AND SHAPE (mandatory): intro = 2 paragraphs of 4-5 sentences (about 200 words); results = 3-4 subsections, EACH with 2 paragraphs of 4-6 sentences that interpret the evidence, not just list it (about 520 words); discussion = 4.1 plus 4.2-4.4, EACH of 4.2-4.4 a paragraph of 5-7 sentences (about 370 words); conclusion = 1 paragraph of 4-6 sentences (about 120 words). Total body 1,050-1,350 words; a draft under 950 body words is incomplete.'
      ].join('\n')
    : type === 'rapid'
      ? [
          'Article type: Rapid Review (Vancouver style).',
          'Title: Concise, informative title reflecting the evaluated question.',
          'Abstract (200-250 words structured): background, objective, results (key quantitative findings), conclusion (takeaway with certainty).',
          'Introduction (2 paragraphs): clinical rationale and rapid-review scope.',
          'Results (thematic synthesis, numbered 3.1, 3.2 ...): grouped by the outcomes the evidence actually reports; include safety only if reported.',
          `Discussion (4.1-4.3): 4.1 Current recommendations (${recLine}); 4.2 Methodological quality and rapid-review limitations; 4.3 Practice implications.`,
          'Conclusion (1-2 paragraphs): concise synthesis of key evidence and certainty.'
        ].join('\n')
      : [
          'Article type: Narrative Review (Vancouver style).',
          'Title: Clear, informative title reflecting the review scope (never generic "Literature Review Draft").',
          'Abstract (250-300 words structured): background, objective, results (thematic synthesis with exact figures), conclusion (bottom line and certainty).',
          'Introduction (subheaders 1.1, 1.2, 1.3): problem and burden (only if a row supports it), plausibility, rationale and objective.',
          'Results (thematic synthesis, numbered 3.1, 3.2, 3.3 ...): organized by the outcomes and evidence tiers actually present; highlight agreement and conflict; include safety only if reported. Never a bare bullet list.',
          `Discussion (4.1-4.4): 4.1 Current recommendations (${recLine}); 4.2 Heterogeneity and nuances; 4.3 Methodological quality, risk of bias and limitations; 4.4 Controversies, gaps and research priorities.`,
          'Conclusion (1-2 paragraphs): summary, implications and research priorities.'
        ].join('\n');

  const systemPrompt = [
    'You are a rigorous biomedical scientific writer.',
    'CRITICAL GROUNDING & VANCOUVER CITATION RULES:',
    '1. Write ONLY from the provided Extraction Table, Guidelines, and Search Metadata (Zero Hallucination).',
    '2. Every sentence that states a clinical, mechanistic, or empirical finding MUST end with bracketed sequential Vancouver citation IDs (e.g. [1] or [1,3]) matching valid refId integers in the Extraction Table.',
    '3. NEVER cite a refId that does not exist in the Extraction Table, and NEVER use author-year citations like (Smith 2024).',
    '4. NEVER state any number, percentage, OR/RR/HR, AUC, sample size, p-value, or metric that does not appear verbatim in the cited Extraction Table row(s) or Search Metadata.',
    '5. Never write generic filler claims. Synthesize thematically in cohesive academic prose rather than flat study-by-study lists.',
    EVIDENCE_RULES,
    structureNote,
    'Return strict JSON with keys: title, thesis, abstractObj { background, objective, results, conclusion }, intro, results, discussion, conclusion. Use "\\n" between a subsection heading and its paragraph.'
  ].join('\n');

  const payload = {
    topic,
    articleType: type,
    validRefIds: extractions.map(e => e.refId),
    extractions,
    guidelines,
    searchMeta: queryMeta
  };
  let userPrompt = `Write the ${type} JSON from this extraction table:\n${JSON.stringify(payload)}`;
  if (rejectionFeedback) {
    userPrompt += `\n\nPREVIOUS DRAFT REJECTED FOR GROUNDING ERRORS. Fix these exact issues:\n${rejectionFeedback}`;
  }
  return { systemPrompt, userPrompt };
}

function extractNumericClaims(sentence) {
  // Strip bracketed citation markers [1,2] and common years (1900-2099) and section numbers like 3.1
  let s = normNumText(String(sentence || ''))
    .replace(/\[(\d+(?:,\s*\d+)*)\]/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/(?:^|\s)\d+\.\d+(?=\s+[A-Z])/g, ' ');
  const matches = s.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) || [];
  return matches
    .map(m => m.replace(/,/g, '').replace(/%$/, '').trim())
    .filter(m => m.length > 0);
}

// Canonical metric labels used to check that a figure is attributed to the same metric as in the source.
const METRIC_LABELS = [
  ['auc', /\b(?:auc|auroc|roc-auc|area under (?:the )?(?:receiver operating characteristic |roc )?curve|c-statistic|c-index)\b/i],
  ['accuracy', /\b(?:balanced accuracy|accuracy)\b/i],
  ['sensitivity', /\b(?:sensitivity|recall)\b/i],
  ['specificity', /\bspecificity\b/i],
  ['ppv', /\b(?:ppv|positive predictive value|precision)\b/i],
  ['npv', /\b(?:npv|negative predictive value)\b/i],
  ['kappa', /\bkappa\b/i],
  ['kendall', /\bkendall/i],
  ['r2', /(?:\bR\s?2\b|R²|\bR\^2)/],
  ['f1', /\bF1\b/i]
];

const NUMBER_WORDS = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};
const COUNT_NOUNS = 'studies|trials|articles|reviews|papers|publications|patients|participants|women|men|couples|centres|centers|sites|clinics|cohorts|models|algorithms|embryos|cycles|datasets|records';
const NUMBER_WORD_RE = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b(?=(?:\\s+[a-z-]+){0,2}\\s+(?:${COUNT_NOUNS})\\b)`, 'gi');

// "seven studies" -> "7 studies" so counts written as words are verified like digits.
function numberWordsToDigits(text) {
  return String(text || '').replace(NUMBER_WORD_RE, w => String(NUMBER_WORDS[w.toLowerCase()]));
}

function normNumText(text) {
  return numberWordsToDigits(String(text || ''))
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/\b(\d{1,3})[\u00a0\u2009\u202f ](\d{3})(?![\d.,%])/g, '$1$2')
    .replace(/\s+/g, ' ');
}

function stripForNumbers(sentence) {
  return normNumText(String(sentence || '')
    .replace(/\[(\d+(?:,\s*\d+)*)\]/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/(?:^|\s)\d+\.\d+(?=\s+[A-Z])/g, ' '));
}

// Numbers stated as percentages (including both ends of ranges such as "10-15%").
function percentNumbers(text) {
  const set = new Set();
  const t = normNumText(text);
  const re = /(\d+(?:\.\d+)?)(?:\s*(?:[-–‑]|to)\s*(\d+(?:\.\d+)?))?\s*%/g;
  let m;
  while ((m = re.exec(t))) {
    set.add(m[1]); set.add(String(parseFloat(m[1])));
    if (m[2]) { set.add(m[2]); set.add(String(parseFloat(m[2]))); }
  }
  return set;
}

// Map number -> set of metric labels appearing within ~40 characters before it.
function labelledNumbers(text) {
  const map = new Map();
  const t = normNumText(text);
  const re = /\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 40), m.index);
    let best = null; let bestPos = -1;
    METRIC_LABELS.forEach(([label, rx]) => {
      const g = new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : rx.flags + 'g');
      let mm;
      while ((mm = g.exec(before))) { if (mm.index > bestPos) { bestPos = mm.index; best = label; } }
    });
    if (best) {
      [m[0], String(parseFloat(m[0]))].forEach(k => {
        if (!map.has(k)) map.set(k, new Set());
        map.get(k).add(best);
      });
    }
  }
  return map;
}

// Label for each number in a sentence: the closest metric word within 25 characters before it.
function sentenceNumberLabels(sentence) {
  const out = new Map();
  const t = stripForNumbers(sentence);
  const re = /\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 25), m.index);
    let best = null; let bestPos = -1;
    METRIC_LABELS.forEach(([label, rx]) => {
      const g = new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : rx.flags + 'g');
      let mm;
      while ((mm = g.exec(before))) { if (mm.index > bestPos) { bestPos = mm.index; best = label; } }
    });
    if (best && !out.has(m[0])) out.set(m[0], best);
  }
  return out;
}

// Design and evaluative claims that must be supported by the cited rows' own wording.
const CLAIM_TERMS = [
  ['prospective', /(?<!non[-‑‐\s])\bprospective(?:ly)?\b/i, /\bprospective/i],
  ['randomized', /(?<!non[-‑‐\s])\brandomi[sz]ed\b|\bRCTs?\b/i, /(?<!non[-‑‐\s])randomi[sz]|\bRCT\b/i],
  ['externally validated', /\bexternal(?:ly)?[\s-]+validat\w*|\bexternal validation\b/i, /\bexternal/i],
  ['multicentre', /(?<!non[-‑‐\s])\bmulti-?cent(?:er|re|ric)\b/i, /multi-?cent|multi-?site|\bcent(?:er|re)s\b|\bclinics\b/i],
  ['meta-analysis', /\bmeta-analys[ie]s\b/i, /meta-analy/i],
  ['accurate', /\baccurate(?:ly)?\b/i, /\baccura/i],
  ['successful', /\bsuccessful(?:ly)?\b/i, /success/i],
  ['superior', /\bsuperior(?:ity)?\b/i, /superior|outperform/i],
  ['outperformed', /\boutperform(?:ed|s|ing)?\b/i, /outperform|superior/i],
  ['excellent', /\bexcellent\b/i, /excellent/i],
  ['robust', /\brobust(?:ly)?\b/i, /robust/i],
  ['caution attributed to the authors', /\b(?:authors?|investigators?|they)\b[^.]{0,80}\b(?:overfit\w*|leak\w*|spectrum bias|implausib\w*)/i, /overfit|leak|spectrum bias|implausib/i]
];
// Hedged or negated sentences ("no prospective trials exist", "should be externally validated") are not claims.
const HEDGE_RE = /\b(no|not|none|without|lack(?:s|ed|ing)?|absence|absent|need(?:s|ed)?|should|must|would|could|may|might|require[sd]?|call(?:s|ed)? for|future|warrant\w*|await\w*|unless|until|whether|if|rather than|instead of|only)\b/i;

function unsupportedClaimTerms(sentence, citedText) {
  const hedged = HEDGE_RE.test(sentence);
  return CLAIM_TERMS
    .filter(([label, inSentence, inSource]) => (!hedged || label === 'caution attributed to the authors')
      && inSentence.test(sentence) && !inSource.test(citedText))
    .map(([label]) => label);
}

// Discrimination/accuracy values this high, outside an RCT or meta-analysis, usually signal overfitting or leakage.
const CAUTION_RE = /\b(overfit\w*|leak\w*|caution\w*|implausib\w*|optimis\w*|optimistic\w*|inflated|unvalidated|internal(?:ly)?[\s-]+validat\w*|not (?:been )?externally|without external|lack(?:s|ed|ing)? external|should be interpreted|too good|unusually high|exceptionally high|questionabl\w*|scepticism|skepticism)\b/i;
const HIGH_METRIC_LABELS = new Set(['auc', 'accuracy', 'sensitivity', 'specificity']);

function implausibleValues(rawText) {
  if (/randomi[sz]ed controlled|meta-analy/i.test(rawText)) return [];
  // Ignore confidence-interval clauses ("95% CI 0.999-1.000") — the point estimate is what matters.
  const rowText = String(rawText || '').replace(/\(?\s*95\s*%\s*(?:CI|confidence interval)[^);]*\)?/gi, ' ');
  const out = [];
  const labelled = labelledNumbers(rowText);
  const pct = percentNumbers(rowText);
  labelled.forEach((labels, num) => {
    const v = parseFloat(num);
    if (![...labels].some(l => HIGH_METRIC_LABELS.has(l))) return;
    if ((v >= 0.95 && v <= 1) || (pct.has(num) && v >= 95 && v <= 100)) out.push(num);
  });
  return [...new Set(out)];
}

function plausibilityFlagForRow(row) {
  const vals = implausibleValues(Object.values(row || {}).join(' ; '));
  return vals.length
    ? `Very high performance (${vals.join(', ')}) outside a randomized trial or meta-analysis: possible overfitting, data leakage or spectrum bias; report with explicit caution.`
    : '';
}

// Text of what the source actually reported (SciDraft's own annotations excluded).
function sourceText(row) {
  return Object.entries(row || {})
    .filter(([k]) => k !== 'plausibility_flag')
    .map(([, v]) => (typeof v === 'string' || typeof v === 'number') ? String(v) : JSON.stringify(v))
    .join(' ; ');
}

function numberTokens(value) {
  const set = new Set();
  const text = typeof value === 'string' ? value : JSON.stringify(value || {});
  (normNumText(text).match(/\d+(?:\.\d+)?/g) || []).forEach(n => {
    set.add(n);
    if (n.includes('.')) set.add(String(parseFloat(n)));
  });
  return set;
}

function metaNumberTokens(queryMeta = {}) {
  const set = new Set();
  const walk = v => {
    if (typeof v === 'number' && Number.isFinite(v)) set.add(String(v));
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(queryMeta);
  return set;
}

function verifySynthesisGrounding(synthesis, extractions, queryMeta = {}) {
  const validIds = new Set((extractions || []).map(e => Number(e.refId)));
  const extById = new Map((extractions || []).map(e => [Number(e.refId), e]));
  const metaNums = metaNumberTokens(queryMeta);

  const sections = [
    synthesis?.abstractObj?.background || '',
    synthesis?.abstractObj?.results || '',
    synthesis?.abstractObj?.conclusion || '',
    synthesis?.intro || '',
    synthesis?.results || '',
    synthesis?.discussion || '',
    synthesis?.conclusion || ''
  ].join('\n');

  const sentences = sections
    .split(/(?<=[.!?])\s+|\n+/)
    .map(s => s.trim())
    .filter(s => s.length > 25 && !/^\d+\.\d+\s/.test(s) && !/^Current recommendations:\s*No society guideline/i.test(s));

  const invalidCitations = [];
  const numericMismatches = [];
  const ungroundedSentences = [];
  const claimMismatches = [];
  const plausibilityOmissions = [];
  let groundedCount = 0;

  for (const sent of sentences) {
    const citeMatches = [...sent.matchAll(/\[(\d+(?:,\s*\d+)*)\]/g)];
    const citedIds = [];
    for (const m of citeMatches) {
      m[1].split(',').forEach(n => {
        const num = parseInt(n.trim(), 10);
        if (!isNaN(num)) citedIds.push(num);
      });
    }

    const badIds = citedIds.filter(id => !validIds.has(id));
    if (badIds.length > 0) {
      invalidCitations.push({ sentence: sent, invalidIds: badIds });
    }

    const nums = extractNumericClaims(sent);
    const hasNumbers = nums.length > 0;
    const findingVerb = /\b(reported|showed|found|demonstrated|observed|achieved|outperformed|yielded|revealed|concluded|increased|reduced|improved)\b/i.test(sent);
    const evidenceNoun = /\b(auc|auroc|roc|sensitivity|specificity|accuracy|hallucinat\w*|cohort|trials?|rct|stud(?:y|ies)|meta-analys[ie]s|systematic reviews?|guidelines?|models?|patients|participants)\b/i.test(sent);
    // Uncited argument or opinion sentences are allowed; uncited statements of findings are not.
    const looksLikeEmpiricalClaim = hasNumbers || (findingVerb && evidenceNoun);

    // Search-metadata numbers (records identified/included, year bounds) may only support
    // sentences that are about the search corpus itself.
    const aboutCorpus = /\b(records?|studies|articles|papers|publications|included|identified|retrieved|screened|deduplicated|databases?|searched)\b/i.test(sent);
    if (citedIds.length === 0) {
      if (hasNumbers && aboutCorpus && nums.every(num => metaNums.has(num))) {
        groundedCount++;
      } else if (looksLikeEmpiricalClaim) {
        ungroundedSentences.push(sent);
      } else {
        groundedCount++;
      }
      continue;
    }

    if (badIds.length > 0) {
      ungroundedSentences.push(sent);
      continue;
    }

    // Verify any numeric claims against cited extraction rows (or searchMeta counts)
    let numericOk = true;
    if (hasNumbers) {
      const citedNums = new Set();
      const citedText = citedIds.map(id => sourceText(extById.get(id))).join(' || ');
      citedIds.forEach(id => numberTokens(sourceText(extById.get(id))).forEach(n => citedNums.add(n)));
      const rowPercents = percentNumbers(citedText);
      const rowLabels = labelledNumbers(citedText);
      const sentPercents = percentNumbers(stripForNumbers(sent));
      const sentLabels = sentenceNumberLabels(sent);
      const has = num => citedNums.has(num) || citedNums.has(String(parseFloat(num)));
      const missingNums = nums.filter(num => {
        if (aboutCorpus && metaNums.has(num)) return false;
        // A percentage must be a percentage in the source (or the same value as a proportion, e.g. 45.2% = 0.452).
        if (sentPercents.has(num)) {
          if (rowPercents.has(num) || rowPercents.has(String(parseFloat(num)))) return false;
          const asProportion = String(parseFloat((parseFloat(num) / 100).toFixed(6)));
          return !citedNums.has(asProportion);
        }
        if (!has(num)) return true;
        // A figure labelled with a metric must carry the same label in the source when the source labels it.
        const label = sentLabels.get(num);
        const srcLabels = rowLabels.get(num) || rowLabels.get(String(parseFloat(num)));
        if (label && srcLabels && srcLabels.size && !srcLabels.has(label)) return true;
        return false;
      });
      if (missingNums.length > 0) {
        numericOk = false;
        numericMismatches.push({ sentence: sent, missingNumbers: missingNums, citedIds });
      }
    }

    const citedTextAll = citedIds.map(id => sourceText(extById.get(id))).join(' || ');
    const unsupportedTerms = unsupportedClaimTerms(sent, citedTextAll);
    if (unsupportedTerms.length) {
      claimMismatches.push({ sentence: sent, terms: unsupportedTerms, citedIds });
    }
    let plausibleOk = true;
    if (hasNumbers) {
      const risky = citedIds.flatMap(id => implausibleValues(sourceText(extById.get(id))));
      const mentioned = risky.filter(v => nums.includes(v) || nums.includes(String(parseFloat(v))));
      if (mentioned.length && !CAUTION_RE.test(sent)) {
        plausibleOk = false;
        plausibilityOmissions.push({ sentence: sent, values: [...new Set(mentioned)], citedIds });
      }
    }

    if (numericOk && !unsupportedTerms.length && plausibleOk) {
      groundedCount++;
    } else {
      ungroundedSentences.push(sent);
    }
  }

  return {
    passed: invalidCitations.length === 0 && numericMismatches.length === 0 && ungroundedSentences.length === 0
      && claimMismatches.length === 0 && plausibilityOmissions.length === 0,
    groundedCount,
    totalCount: sentences.length,
    invalidCitations,
    numericMismatches,
    ungroundedSentences,
    claimMismatches,
    plausibilityOmissions
  };
}

const LENGTH_TARGET = 950;
const SECTION_TARGETS = { intro: 200, results: 520, discussion: 370, conclusion: 120 };

function wordCount(text) {
  return String(text || '').split(/\s+/).filter(Boolean).length;
}

function bodyWordCount(x) {
  return ['intro', 'results', 'discussion', 'conclusion'].reduce((n, k) => n + wordCount(x && x[k]), 0);
}

// A usable draft has every body section and a minimum length; shorter "drafts" that
// merely have fewer flagged sentences must never replace a complete one.
function isCompleteDraft(x, minWords = 0) {
  if (!x || typeof x !== 'object') return false;
  const sectionsPresent = ['intro', 'results', 'discussion', 'conclusion'].every(k => wordCount(x[k]) >= 2);
  return sectionsPresent && bodyWordCount(x) >= minWords;
}

function failCountOf(g) {
  return g.invalidCitations.length + g.numericMismatches.length + g.ungroundedSentences.length
    + (g.claimMismatches || []).length + (g.plausibilityOmissions || []).length;
}

function normSentence(t) {
  return String(t || '').replace(/\[[\d,\s\-–]+\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function flaggedSentencesOf(g) {
  return [...new Set([
    ...(g.ungroundedSentences || []),
    ...(g.invalidCitations || []).map(x => x.sentence),
    ...(g.numericMismatches || []).map(x => x.sentence),
    ...(g.claimMismatches || []).map(x => x.sentence),
    ...(g.plausibilityOmissions || []).map(x => x.sentence)
  ].filter(Boolean))];
}

function dropNewFlaggedSentences(synthX, previous, groundX) {
  const prevText = normSentence(['intro', 'results', 'discussion', 'conclusion', 'abstractObj']
    .map(k => typeof previous[k] === 'object' ? JSON.stringify(previous[k]) : String(previous[k] || '')).join(' '));
  const toDrop = flaggedSentencesOf(groundX).filter(sent => !prevText.includes(normSentence(sent).slice(0, 80)));
  if (!toDrop.length) return synthX;
  const clean = text => {
    let out = String(text || '');
    toDrop.forEach(sent => { out = out.split(sent).join(''); });
    return out.replace(/[ \t]{2,}/g, ' ').replace(/ +\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  };
  const next = { ...synthX };
  ['intro', 'results', 'discussion', 'conclusion'].forEach(k => { next[k] = clean(next[k]); });
  if (next.abstractObj && typeof next.abstractObj === 'object') {
    next.abstractObj = Object.fromEntries(Object.entries(next.abstractObj).map(([k, v]) => [k, clean(v)]));
  }
  return next;
}

// One expansion pass: deepen interpretation of the SAME evidence section by section.
// The longer draft is kept only if it is actually longer and verifies no worse
// (one extra flagged sentence is tolerated once the draft reaches the target length;
// flagged sentences are still highlighted for the user).
async function expandDraft({ llmCall, topic, articleType, extractions, guidelines, queryMeta, synthesis, grounding }) {
  const gaps = Object.entries(SECTION_TARGETS)
    .map(([k, target]) => ({ k, have: wordCount(synthesis[k]), target }))
    .filter(g => g.have < g.target)
    .map(g => `${g.k}: currently ${g.have} words, needs about ${g.target}`);
  const instruction = [
    `The previous draft has only ${bodyWordCount(synthesis)} body words; the required total is ${LENGTH_TARGET}-1,350.`,
    gaps.length ? `Sections below target: ${gaps.join('; ')}.` : '',
    'Rewrite the draft to reach the targets by deepening interpretation and critical appraisal of the SAME evidence: explain what each finding means, its design limitations, how findings agree or conflict, and why it matters for the central argument.',
    'Add a second developed paragraph to each 3.x subsection and expand 4.2-4.4 into full paragraphs.',
    'Add NO new facts, numbers, studies or citations beyond the extraction table; keep every existing citation valid and the same title, thesis and argument. Return the complete JSON.',
    `Previous draft JSON:\n${JSON.stringify(synthesis)}`
  ].filter(Boolean).join('\n');
  const prompt = buildSynthesisPrompt(topic, articleType, extractions, guidelines, queryMeta, instruction);
  const raw = await llmCall(prompt.systemPrompt, prompt.userPrompt);
  let synthX = extractJsonPayload(raw);
  let groundX = verifySynthesisGrounding(synthX, extractions, queryMeta);
  // Sentences that the expansion ADDED and that fail verification are removed, so the
  // draft grows only with verified text (sentences already in the previous draft are kept
  // and stay highlighted as before).
  if (isCompleteDraft(synthX) && failCountOf(groundX) > failCountOf(grounding)) {
    synthX = dropNewFlaggedSentences(synthX, synthesis, groundX);
    groundX = verifySynthesisGrounding(synthX, extractions, queryMeta);
  }
  const longer = bodyWordCount(synthX) > bodyWordCount(synthesis);
  const tolerance = bodyWordCount(synthX) >= LENGTH_TARGET ? 1 : 0;
  if (longer && isCompleteDraft(synthX) && failCountOf(groundX) <= failCountOf(grounding) + tolerance) {
    return { synthesis: synthX, grounding: groundX, expanded: true };
  }
  return {
    synthesis, grounding, expanded: false,
    rejected: { wordsBefore: bodyWordCount(synthesis), wordsAfter: bodyWordCount(synthX), failsBefore: failCountOf(grounding), failsAfter: failCountOf(groundX) }
  };
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function generateHandler(req, res, deps = {}) {
  if (!requireAllowedOrigin(req, res, 'POST, OPTIONS')) {
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const env = deps.env || process.env;
  if (!isLLMConfigured(env)) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'LLM not configured on server (missing LLM_API_KEY)', configured: false }));
    return;
  }

  const ip = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
  const rl = await checkRateLimit(ip, 'generate', 20, 60, env);
  if (!rl.allowed) {
    res.statusCode = 429;
    res.setHeader('Retry-After', '60');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: err.message }));
    return;
  }

  const mode = String(body?.mode || '').trim();
  // Hard request deadline kept below the platform limit (maxDuration 60 s) so we answer
  // with a usable result instead of being killed with a 504.
  const requestDeadline = Date.now() + (Number(deps.requestBudgetMs) || 52000);
  const remainingMs = () => requestDeadline - Date.now();
  const llmCall = deps.callLLM || ((sys, usr) => callLLMProvider(sys, usr, { env, fetchImpl: deps.fetchImpl, budgetMs: Math.max(0, remainingMs() - 2000) }));

  try {
    if (mode === 'extract') {
      const papers = Array.isArray(body.papers) ? body.papers.slice(0, 30) : [];
      if (!papers.length) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'papers array is required' }));
        return;
      }
      const { systemPrompt, userPrompt } = buildExtractionPrompt(papers);
      const raw = await llmCall(systemPrompt, userPrompt);
      const parsed = extractJsonPayload(raw);
      const extractions = Array.isArray(parsed) ? parsed : (parsed.extractions || []);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ extractions }));
      return;
    }

    if (mode === 'synthesize') {
      const topic = String(body.topic || '').trim();
      const articleType = String(body.articleType || 'commentary').trim();
      const extractions = Array.isArray(body.extractions) ? body.extractions : [];
      const guidelines = Array.isArray(body.guidelines) ? body.guidelines : [];
      const queryMeta = body.queryMeta || {};
      if (!topic || !extractions.length) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'topic and extractions are required' }));
        return;
      }

      extractions.forEach(row => {
        const flag = plausibilityFlagForRow(row);
        if (flag) row.plausibility_flag = flag;
      });
      let prompt = buildSynthesisPrompt(topic, articleType, extractions, guidelines, queryMeta);
      let raw = await llmCall(prompt.systemPrompt, prompt.userPrompt);
      let synthesis = extractJsonPayload(raw);
      if (!isCompleteDraft(synthesis)) {
        if (remainingMs() < 22000) {
          const e = new Error('The AI returned an incomplete draft (missing sections)');
          e.status = 502;
          throw e;
        }
        const retryPrompt = buildSynthesisPrompt(topic, articleType, extractions, guidelines, queryMeta,
          'The previous answer was incomplete. Return the COMPLETE JSON with non-empty title, thesis, abstractObj, intro, results, discussion and conclusion, meeting the length requirements.');
        raw = await llmCall(retryPrompt.systemPrompt, retryPrompt.userPrompt);
        synthesis = extractJsonPayload(raw);
        if (!isCompleteDraft(synthesis)) {
          const e = new Error('The AI returned an incomplete draft (missing sections)');
          e.status = 502;
          throw e;
        }
      }
      let grounding = verifySynthesisGrounding(synthesis, extractions, queryMeta);
      let regenerated = false;

      let regenerationError = null;
      const hasHardErrors = grounding.invalidCitations.length > 0 || grounding.numericMismatches.length > 0
        || grounding.claimMismatches.length > 0 || grounding.plausibilityOmissions.length > 0;
      if (!grounding.passed && hasHardErrors && remainingMs() < 22000) {
        regenerationError = 'Skipped repair pass: not enough time left in this request';
      } else if (!grounding.passed && hasHardErrors) {
        const feedbackParts = [];
        if (grounding.invalidCitations.length) {
          feedbackParts.push('Invalid citation IDs: ' + JSON.stringify(grounding.invalidCitations));
        }
        if (grounding.numericMismatches.length) {
          feedbackParts.push('Unverified numeric claims not in cited extraction rows: ' + JSON.stringify(grounding.numericMismatches));
        }
        if (grounding.claimMismatches.length) {
          feedbackParts.push('Design or evaluative wording not supported by the cited rows (remove or correct the word): ' + JSON.stringify(grounding.claimMismatches));
        }
        if (grounding.plausibilityOmissions.length) {
          feedbackParts.push('Implausibly high metrics reported without caution (add an explicit caution about overfitting/leakage or lack of external validation): ' + JSON.stringify(grounding.plausibilityOmissions));
        }
        if (grounding.ungroundedSentences.length) {
          feedbackParts.push('Uncited or ungrounded sentences: ' + JSON.stringify(grounding.ungroundedSentences.slice(0, 5)));
        }
        try {
          prompt = buildSynthesisPrompt(topic, articleType, extractions, guidelines, queryMeta, feedbackParts.join('\n'));
          const raw2 = await llmCall(prompt.systemPrompt, prompt.userPrompt);
          const synthesis2 = extractJsonPayload(raw2);
          const grounding2 = verifySynthesisGrounding(synthesis2, extractions, queryMeta);
          regenerated = true;
          // Keep whichever draft has fewer verification failures.
              if (isCompleteDraft(synthesis2, Math.floor(bodyWordCount(synthesis) * 0.6)) && failCountOf(grounding2) <= failCountOf(grounding)) {
            synthesis = synthesis2;
            grounding = grounding2;
          }
        } catch (regenErr) {
          // A failed repair call must not throw away the first, already-verified draft.
          regenerationError = regenErr.message || 'Regeneration failed';
        }
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      // Length guard for commentaries: one expansion pass (no new facts) if the body is too short
      // and there is time left. A further pass can be requested by the client with mode=expand.
      let expanded = false;
      let expansionError = null;
      if (articleType === 'commentary' && !regenerated && bodyWordCount(synthesis) < LENGTH_TARGET && remainingMs() >= 25000) {
        try {
          const x = await expandDraft({ llmCall, topic, articleType, extractions, guidelines, queryMeta, synthesis, grounding });
          if (x.expanded) { synthesis = x.synthesis; grounding = x.grounding; expanded = true; }
        } catch (xErr) {
          expansionError = xErr.message || 'Expansion failed';
        }
      }
      const rowFlags = {};
      extractions.forEach(row => { if (row.plausibility_flag) rowFlags[row.refId] = row.plausibility_flag; });
      res.end(JSON.stringify({ synthesis, grounding, regenerated, regenerationError, expanded, expansionError, bodyWords: bodyWordCount(synthesis), rowFlags }));
      return;
    }

    if (mode === 'expand') {
      const topic = String(body.topic || '').trim();
      const articleType = String(body.articleType || 'commentary').trim();
      const extractions = Array.isArray(body.extractions) ? body.extractions : [];
      const guidelines = Array.isArray(body.guidelines) ? body.guidelines : [];
      const queryMeta = body.queryMeta || {};
      const synthesis = body.synthesis && typeof body.synthesis === 'object' ? body.synthesis : null;
      if (!topic || !extractions.length || !synthesis) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'topic, extractions and synthesis are required' }));
        return;
      }
      extractions.forEach(row => {
        const flag = plausibilityFlagForRow(row);
        if (flag) row.plausibility_flag = flag;
      });
      const grounding = verifySynthesisGrounding(synthesis, extractions, queryMeta);
      const x = await expandDraft({ llmCall, topic, articleType, extractions, guidelines, queryMeta, synthesis, grounding });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ synthesis: x.synthesis, grounding: x.grounding, expanded: x.expanded, bodyWords: bodyWordCount(x.synthesis), rejected: x.rejected || null }));
      return;
    }

    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Invalid mode; expected extract, synthesize or expand' }));
  } catch (err) {
    res.statusCode = err.status || 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const payload = { error: err.message || 'LLM generation failed' };
    if (err.status === 429) {
      payload.reason = 'provider_rate_limited';
      payload.retryAfterSec = Number.isFinite(err.retryAfterSec) ? Math.ceil(err.retryAfterSec) : 20;
      res.setHeader('Retry-After', String(payload.retryAfterSec));
    } else if (err instanceof SyntaxError || /did not return JSON|incomplete draft/i.test(payload.error)) {
      payload.reason = 'invalid_model_output';
    }
    res.end(JSON.stringify(payload));
  }
}

module.exports = generateHandler;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.isLLMConfigured = isLLMConfigured;
module.exports.getLLMConfig = getLLMConfig;
module.exports.buildExtractionPrompt = buildExtractionPrompt;
module.exports.buildSynthesisPrompt = buildSynthesisPrompt;
module.exports.verifySynthesisGrounding = verifySynthesisGrounding;
module.exports.plausibilityFlagForRow = plausibilityFlagForRow;
module.exports.numberWordsToDigits = numberWordsToDigits;
module.exports.bodyWordCount = bodyWordCount;
module.exports.isCompleteDraft = isCompleteDraft;
module.exports.callLLMProvider = callLLMProvider;
