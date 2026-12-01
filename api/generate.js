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
      max_tokens: opts.maxTokens || 4000,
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

function buildSynthesisPrompt(topic, articleType, extractions, guidelines = [], queryMeta = {}, rejectionFeedback = '') {
  const type = ['commentary', 'narrative', 'rapid'].includes(articleType) ? articleType : 'commentary';
  const structureNote = type === 'commentary'
    ? [
        'Article type: Publication-Grade Scientific Commentary Paper (Vancouver Style).',
        'Title: Informative clinical title stating the central argument/answer (never a generic "Literature Review Draft" title).',
        'Abstract (250-300 words structured): background (epidemiological/clinical context & dilemma), objective (formulated clinical/PICO question), results (quantitative & thematic synthesis of RCTs, systematic reviews, and primary studies with exact metrics), conclusion (actionable clinical bottom line & certainty).',
        'Introduction (2-3 paragraphs with subheaders 1.1, 1.2, 1.3): 1.1 Clinical Problem & Burden; 1.2 Biological, Pharmacological, or Methodological Plausibility; 1.3 Clinical Rationale, Equipoise & Central Thesis.',
        'Results (Thematic Synthesis with numbered subheaders 3.1, 3.2, 3.3...): Organize by Primary Clinical Outcomes, Secondary & Subgroup Outcomes, Validation/Diagnostic Performance, and Safety/Tolerability. Explicitly contrast conflicting findings across studies.',
        'Discussion (Structured with numbered subheaders 4.1-4.4): 4.1 Current Recommendations & Guideline Alignment (MUST begin with "Current recommendations: ..."); 4.2 Subgroup Heterogeneity & Clinical Nuances; 4.3 Methodological Quality, Risk of Bias & Limitations (external validation, calibration, blinding, PROBAST/RoB, RCT gaps); 4.4 Controversies, Knowledge Gaps & Research Agenda (reporting standards such as CONSORT/PRISMA/TRIPOD+AI/CONSORT-AI).',
        'Conclusion (1-2 decisive paragraphs): Directly answer the clinical question, delineate first-line vs phenotype-specific approaches, and state priority future trials.'
      ].join('\n')
    : type === 'rapid'
      ? [
          'Article type: Publication-Grade Rapid Review (Vancouver Style).',
          'Title: Concise, informative clinical title reflecting the evaluated question.',
          'Abstract (200-250 words structured): background, objective, results (key quantitative findings), conclusion (actionable clinical takeaway).',
          'Introduction (2 paragraphs): Clinical burden/rationale and rapid-review scope/objective.',
          'Results (Thematic Synthesis with numbered subheaders 3.1, 3.2...): Time-bounded evidence mapping grouped by Primary Outcomes, Subgroup/Secondary Findings, and Safety.',
          'Discussion (4.1-4.3): 4.1 Current Recommendations & Guideline Alignment (MUST begin with "Current recommendations: ..."); 4.2 Methodological Quality & Rapid-Review Limitations; 4.3 Practice Implications.',
          'Conclusion (1-2 paragraphs): Concise synthesis of key evidence and certainty.'
        ].join('\n')
      : [
          'Article type: Publication-Grade Narrative Review (Vancouver Style).',
          'Title: Clear, publication-ready clinical title reflecting the review scope (never generic "Literature Review Draft").',
          'Abstract (250-300 words structured): background (clinical context & rationale), objective (review question & scope), results (thematic synthesis across study designs with exact metrics from the Extraction Table), conclusion (clinical bottom line & evidence certainty).',
          'Introduction (2-3 paragraphs with subheaders 1.1, 1.2, 1.3): 1.1 Clinical Problem & Burden; 1.2 Biological, Pharmacological, or Mechanistic Plausibility; 1.3 Rationale & Review Objective.',
          'Results (Thematic Evidence Synthesis with numbered subheaders 3.1, 3.2, 3.3...): Synthesize studies thematically by Primary Clinical Outcomes, Secondary & Subgroup Outcomes, Safety/Tolerability, and Evidence Tier (RCTs, systematic reviews, observational cohorts)—never a bare bullet list. Explicitly highlight agreement and conflicting findings.',
          'Discussion (Structured with numbered subheaders 4.1-4.4): 4.1 Current Recommendations & Guideline Alignment (MUST begin with "Current recommendations: ..."); 4.2 Subgroup Heterogeneity & Clinical Nuances; 4.3 Methodological Quality, Risk of Bias & Limitations; 4.4 Controversies, Knowledge Gaps & Future Research Priorities.',
          'Conclusion (1-2 decisive paragraphs): Actionable clinical summary, practice implications, and future research priorities.'
        ].join('\n');

  const systemPrompt = [
    'You are a rigorous biomedical scientific writer authoring a peer-review-ready manuscript.',
    'CRITICAL GROUNDING & VANCOUVER CITATION RULES:',
    '1. Write ONLY from the provided Extraction Table, Guidelines, and Search Metadata (Zero Hallucination).',
    '2. Every sentence that states a clinical, mechanistic, or empirical finding MUST end with bracketed sequential Vancouver citation IDs (e.g. [1] or [1,3]) matching valid refId integers in the Extraction Table.',
    '3. NEVER cite a refId that does not exist in the Extraction Table, and NEVER use author-year citations like (Smith 2024).',
    '4. NEVER state any number, percentage, OR/RR/HR, AUC, sample size, p-value, or metric that does not appear verbatim in the cited Extraction Table row(s) or Search Metadata.',
    '5. Never write generic filler claims. Synthesize thematically in cohesive academic prose rather than flat study-by-study bullet lists.',
    structureNote,
    'Return strict JSON with keys: title, thesis, abstractObj { background, objective, results, conclusion }, intro, results, discussion, conclusion.'
  ].join('\n');

  const payload = {
    topic,
    articleType: type,
    validRefIds: extractions.map(e => e.refId),
    extractions,
    guidelines,
    searchMeta: queryMeta
  };
  let userPrompt = `Synthesize the ${type} JSON from this extraction table:\n${JSON.stringify(payload)}`;
  if (rejectionFeedback) {
    userPrompt += `\n\nPREVIOUS DRAFT REJECTED FOR GROUNDING ERRORS. Fix these exact issues:\n${rejectionFeedback}`;
  }
  return { systemPrompt, userPrompt };
}

function extractNumericClaims(sentence) {
  // Strip bracketed citation markers [1,2] and common years (1900-2099) and section numbers like 3.1
  let s = String(sentence || '')
    .replace(/\[(\d+(?:,\s*\d+)*)\]/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/(?:^|\s)\d+\.\d+(?=\s+[A-Z])/g, ' ');
  const matches = s.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) || [];
  return matches
    .map(m => m.replace(/,/g, '').replace(/%$/, '').trim())
    .filter(m => m.length > 0);
}

function numberTokens(value) {
  const set = new Set();
  const text = typeof value === 'string' ? value : JSON.stringify(value || {});
  (text.replace(/(\d),(\d{3})/g, '$1$2').match(/\d+(?:\.\d+)?/g) || []).forEach(n => {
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
    const looksLikeEmpiricalClaim = hasNumbers || /\b(auc|roc|sensitivity|specificity|accuracy|hallucinat|cohort|trial|rct|retrospective|prospective|outperform|inferior|superior|demonstrated|reported|showed|found|observed|concluded|meta-analysis|systematic review|guideline)\b/i.test(sent);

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
      citedIds.forEach(id => numberTokens(extById.get(id) || {}).forEach(n => citedNums.add(n)));
      const missingNums = nums.filter(num => !citedNums.has(num) && !citedNums.has(String(parseFloat(num))) && !(aboutCorpus && metaNums.has(num)));
      if (missingNums.length > 0) {
        numericOk = false;
        numericMismatches.push({ sentence: sent, missingNumbers: missingNums, citedIds });
      }
    }

    if (numericOk) {
      groundedCount++;
    } else {
      ungroundedSentences.push(sent);
    }
  }

  return {
    passed: invalidCitations.length === 0 && numericMismatches.length === 0 && ungroundedSentences.length === 0,
    groundedCount,
    totalCount: sentences.length,
    invalidCitations,
    numericMismatches,
    ungroundedSentences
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

      let prompt = buildSynthesisPrompt(topic, articleType, extractions, guidelines, queryMeta);
      let raw = await llmCall(prompt.systemPrompt, prompt.userPrompt);
      let synthesis = extractJsonPayload(raw);
      let grounding = verifySynthesisGrounding(synthesis, extractions, queryMeta);
      let regenerated = false;

      let regenerationError = null;
      const hasHardErrors = grounding.invalidCitations.length > 0 || grounding.numericMismatches.length > 0;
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
          const failCount = g => g.invalidCitations.length + g.numericMismatches.length + g.ungroundedSentences.length;
          if (failCount(grounding2) <= failCount(grounding)) {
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
      res.end(JSON.stringify({ synthesis, grounding, regenerated, regenerationError }));
      return;
    }

    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Invalid mode; expected extract or synthesize' }));
  } catch (err) {
    res.statusCode = err.status || 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const payload = { error: err.message || 'LLM generation failed' };
    if (err.status === 429) {
      payload.reason = 'provider_rate_limited';
      payload.retryAfterSec = Number.isFinite(err.retryAfterSec) ? Math.ceil(err.retryAfterSec) : 20;
      res.setHeader('Retry-After', String(payload.retryAfterSec));
    } else if (err instanceof SyntaxError || /did not return JSON/i.test(payload.error)) {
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
module.exports.callLLMProvider = callLLMProvider;
