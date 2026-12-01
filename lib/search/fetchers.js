// Parallel source fetchers, rate-limited validation & batched enrichment
import { STATE, APP_CONFIG, ensureAppConfigLoaded, EPMC, S2_API_BASE, S2_API_KEY, SEARCH_TIMEOUT_MS, METADATA_TIMEOUT_MS, getPoliteMailtoParam, cacheGet, cacheSet, fetchWithTimeout, abortableSleep } from '../state.js';
import { cleanHtmlText, cleanQueryKeywords, escapeLuceneQuery, sanitizeTitleForLucene, normalizeDoi, esc, isEditorialNotice, canonicalTitleFingerprint } from '../parse/text.js';
import { parsePapers, parseS2Papers, parsePubMedXml, parseCrossrefPapers, parseOpenAlexPapers, parseScholarPapers, extractCrossrefUpdateStatus, reconstructOpenAlexAbstract, deduplicatePapers } from '../parse/papers.js';
import { scoreRelevance, classifyStudyDesign } from '../score.js';

export async function fetchEuropePMC(topic, pageSize, yearRange, signal, queryOpts = {}){
  const sanitizedTopic = (topic || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(sanitizedTopic, { filters: { ...(queryOpts.filters || {}), yearRange } }) : null);
  const customEpmc = queryOpts.customQueries?.epmc ? String(queryOpts.customQueries.epmc).trim() : '';
  const fieldedQuery = customEpmc || (qp && plan && plan.concepts.length > 0 ? qp.renderEuropePMCQuery(plan, { ...(queryOpts.filters || {}), yearRange }) : '');

  const effectiveKey = (fieldedQuery || sanitizedTopic).toLowerCase();
  const cacheKey = `scidraft:q:epmc:${yearRange}:${pageSize}:${effectiveKey}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return { results: cached.results.map(p => ({ ...p, sources: [...(p.sources || ['Europe PMC'])] })), hitCount: cached.hitCount, fromCache: true };
  }

  const currentYear = new Date().getFullYear();
  const buildUrl = (q, isAlreadyFielded = false) => {
    let queryStr = isAlreadyFielded ? q : escapeLuceneQuery(q);
    if(!isAlreadyFielded && yearRange < 99){
      const fromYear = currentYear - yearRange;
      queryStr += ` AND (FIRST_PDATE:[${fromYear}-01-01 TO ${currentYear}-12-31])`;
    }
    return `${EPMC}?query=${encodeURIComponent(queryStr)}&format=json&pageSize=${pageSize}&resultType=core`;
  };

  const candidates = [];
  if (fieldedQuery) {
    candidates.push({ q: fieldedQuery, fielded: true });
  }
  if (!customEpmc) {
    const cleaned = cleanQueryKeywords(sanitizedTopic);
    if (cleaned) candidates.push({ q: cleaned, fielded: false });
    if (!fieldedQuery && (!cleaned || cleaned.toLowerCase() !== sanitizedTopic.toLowerCase())) {
      candidates.unshift({ q: sanitizedTopic, fielded: false });
    }
  }

  let lastHitCount = 0;
  for(const cand of candidates){
    if(signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = buildUrl(cand.q, cand.fielded);
    let res;
    try {
      res = await fetchWithTimeout(url, { signal }, SEARCH_TIMEOUT_MS);
    } catch (err) {
      err.engine = 'Europe PMC';
      if (err.isTimeout || err.name === 'TimeoutError') err.message = 'Europe PMC timed out';
      throw err;
    }
    if(!res.ok){
      const err = new Error(`Europe PMC HTTP ${res.status}`);
      err.status = res.status;
      err.engine = 'Europe PMC';
      throw err;
    }
    const json = await res.json();
    const parsed = parsePapers(json.resultList?.result||[]);
    lastHitCount = json.hitCount || 0;
    if(parsed.length > 0){
      parsed.forEach(p => { p.source = 'epmc'; p.sources = ['Europe PMC']; });
      cacheSet(cacheKey, { results: parsed, hitCount: lastHitCount });
      return { results: parsed, hitCount: lastHitCount };
    }
  }

  return { results: [], hitCount: lastHitCount };
}

// Design-stratified sub-query: the topic's domain concepts only (study-type qualifiers and
// free-text leftovers dropped) restricted to RCTs, systematic reviews/meta-analyses and external
// validation studies, so decisive evidence is not lost to a narrow main query.
export async function fetchPriorityDesignPubMed(topic, yearRange, signal, queryOpts = {}) {
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const filters = { ...(queryOpts.filters || {}), yearRange, pubTypes: [] };
  if (!qp || queryOpts.customQueries?.pubmed || (queryOpts.filters?.pubTypes || []).length) return [];
  const plan = queryOpts.queryPlan || qp.buildQueryPlan(topic, { filters });
  const core = typeof qp.screeningConcepts === 'function' ? qp.screeningConcepts(plan) : [];
  if (core.length < 2) return [];
  let term = qp.renderPubMedQuery({ ...plan, concepts: core }, filters);
  if (!term) return [];
  term = `(${term}) AND ("Randomized Controlled Trial"[pt] OR "Systematic Review"[pt] OR "Meta-Analysis"[pt] OR "external validation"[tiab] OR "externally validated"[tiab])`;
  if (filters.medlineOnly) term += ' AND medline[sb]';
  const cacheKey = `scidraft:q:pubmed-priority:${yearRange}:${term.toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) return (cached.results || []).map(p => ({ ...p, priorityDesign: true }));
  const curY = new Date().getFullYear();
  let esUrl = `/api/pubmed?endpoint=esearch&db=pubmed&term=${encodeURIComponent(term)}&usehistory=y&sort=relevance&retmax=12&retmode=json`;
  if (yearRange < 99) esUrl += `&datetype=pdat&mindate=${curY - yearRange}/01/01&maxdate=${curY}/12/31`;
  const esRes = await fetchWithTimeout(esUrl, { signal }, SEARCH_TIMEOUT_MS);
  if (!esRes || !esRes.ok) return [];
  const esr = (await esRes.json())?.esearchresult || {};
  const ids = Array.isArray(esr.idlist) ? esr.idlist : [];
  if (!ids.length) { cacheSet(cacheKey, { results: [] }); return []; }
  const efUrl = (esr.webenv && esr.querykey)
    ? `/api/pubmed?endpoint=efetch&db=pubmed&retmode=xml&retmax=12&WebEnv=${encodeURIComponent(esr.webenv)}&query_key=${encodeURIComponent(esr.querykey)}`
    : `/api/pubmed?endpoint=efetch&db=pubmed&retmode=xml&id=${encodeURIComponent(ids.join(','))}`;
  const efRes = await fetchWithTimeout(efUrl, { signal }, SEARCH_TIMEOUT_MS);
  if (!efRes || !efRes.ok) return [];
  const results = parsePubMedXml(await efRes.text())
    .filter(p => !p.isRetracted && !isEditorialNotice(p))
    .map(p => ({ ...p, priorityDesign: true }));
  cacheSet(cacheKey, { results });
  return results;
}

async function fetchPubMedWithPriority(topic, pageSize, yearRange, signal, queryOpts = {}) {
  const [main, priority] = await Promise.all([
    fetchPubMed(topic, pageSize, yearRange, signal, queryOpts),
    fetchPriorityDesignPubMed(topic, yearRange, signal, queryOpts).catch(err => {
      if (err && err.name === 'AbortError') throw err;
      return [];
    })
  ]);
  if (!priority.length) return main;
  const mainResults = main.results || [];
  const byPmid = new Map(mainResults.filter(p => p && p.pmid).map(p => [String(p.pmid), p]));
  const extra = [];
  priority.forEach(p => {
    const hit = p && p.pmid ? byPmid.get(String(p.pmid)) : null;
    if (hit) hit.priorityDesign = true;
    else extra.push(p);
  });
  return { ...main, results: [...extra, ...mainResults] };
}

export async function fetchPubMed(topic, pageSize, yearRange, signal, queryOpts = {}) {
  const sanitizedTopic = (topic || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const filters = { ...(queryOpts.filters || {}), yearRange };
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(sanitizedTopic, { filters }) : null);
  const customPubmed = queryOpts.customQueries?.pubmed ? String(queryOpts.customQueries.pubmed).trim() : '';
  let term = customPubmed || (qp && plan && plan.concepts.length > 0 ? qp.renderPubMedQuery(plan, filters) : '') || cleanQueryKeywords(sanitizedTopic) || sanitizedTopic;

  if (filters.medlineOnly && !/medline\[sb\]/i.test(term)) {
    term = `(${term}) AND medline[sb]`;
  }
  if (!term) return { results: [], hitCount: 0, retractedRecords: [] };

  const retmax = Math.min(100, Math.max(15, Math.ceil((parseInt(pageSize, 10) || 30) * 1.5)));
  const cacheKey = `scidraft:q:pubmed:${yearRange}:${retmax}:${term.toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return {
      results: (cached.results || []).map(p => ({ ...p, sources: [...(p.sources || ['PubMed'])] })),
      hitCount: cached.hitCount || 0,
      retractedRecords: cached.retractedRecords || [],
      fromCache: true
    };
  }

  const currentYear = new Date().getFullYear();
  const fromYear = currentYear - (parseInt(yearRange, 10) || 5);
  let esearchUrl = `/api/pubmed?endpoint=esearch&db=pubmed&term=${encodeURIComponent(term)}&usehistory=y&sort=relevance&retmax=${retmax}&retmode=json`;
  if (yearRange < 99) {
    esearchUrl += `&datetype=pdat&mindate=${fromYear}/01/01&maxdate=${currentYear}/12/31`;
  }

  let esearchRes;
  try {
    esearchRes = await fetchWithTimeout(esearchUrl, { signal }, SEARCH_TIMEOUT_MS);
  } catch (err) {
    err.engine = 'PubMed';
    if (err.isTimeout || err.name === 'TimeoutError') err.message = 'PubMed timed out';
    throw err;
  }
  if (!esearchRes.ok) {
    const err = new Error(`PubMed ESearch HTTP ${esearchRes.status}`);
    err.status = esearchRes.status;
    err.engine = 'PubMed';
    throw err;
  }

  const esearchJson = await esearchRes.json();
  const esr = esearchJson && esearchJson.esearchresult ? esearchJson.esearchresult : {};
  const idlist = Array.isArray(esr.idlist) ? esr.idlist : [];
  const hitCount = parseInt(esr.count || '0', 10) || idlist.length;
  const webenv = esr.webenv || '';
  const querykey = esr.querykey || '';

  if (idlist.length === 0) {
    return { results: [], hitCount, retractedRecords: [] };
  }

  let efetchUrl = `/api/pubmed?endpoint=efetch&db=pubmed&retmode=xml&retmax=${retmax}`;
  if (webenv && querykey) {
    efetchUrl += `&WebEnv=${encodeURIComponent(webenv)}&query_key=${encodeURIComponent(querykey)}`;
  } else {
    efetchUrl += `&id=${encodeURIComponent(idlist.join(','))}`;
  }

  let efetchRes;
  try {
    efetchRes = await fetchWithTimeout(efetchUrl, { signal }, SEARCH_TIMEOUT_MS);
  } catch (err) {
    err.engine = 'PubMed';
    if (err.isTimeout || err.name === 'TimeoutError') err.message = 'PubMed timed out';
    throw err;
  }
  if (!efetchRes.ok) {
    const err = new Error(`PubMed EFetch HTTP ${efetchRes.status}`);
    err.status = efetchRes.status;
    err.engine = 'PubMed';
    throw err;
  }

  const xmlText = await efetchRes.text();
  const allParsed = parsePubMedXml(xmlText);
  const retractedRecords = allParsed.filter(p => p.isRetracted || isEditorialNotice(p));
  const results = allParsed.filter(p => !p.isRetracted && !isEditorialNotice(p));

  cacheSet(cacheKey, { results, hitCount, retractedRecords });
  return { results, hitCount, retractedRecords };
}

export async function fetchSemanticScholar(topic, pageSize, yearRange, signal, apiKey, queryOpts = {}){
  await ensureAppConfigLoaded();
  const key = apiKey || S2_API_KEY;
  if (APP_CONFIG && APP_CONFIG.s2Configured === false && !key) {
    return { results: [], hitCount: 0, skipped: true, skipReason: 'S2_API_KEY not configured' };
  }
  const currentYear = new Date().getFullYear();
  const fields = 'paperId,title,authors,year,abstract,venue,publicationVenue,journal,externalIds,openAccessPdf,citationCount,publicationTypes,fieldsOfStudy';

  const sanitizedTopic = (topic || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(sanitizedTopic, { filters: queryOpts.filters }) : null);
  const plannedS2 = qp && plan && plan.concepts.length > 0 ? qp.renderSemanticScholarQuery(plan, queryOpts.filters) : '';

  const cacheKey = `scidraft:q:s2:${yearRange}:${pageSize}:${(plannedS2 || sanitizedTopic).toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return { results: cached.results.map(p => ({ ...p, sources: [...(p.sources || ['Semantic Scholar'])] })), hitCount: cached.hitCount, fromCache: true };
  }

  const queries = [];
  if (plannedS2) queries.push(plannedS2);
  const cleaned = cleanQueryKeywords(sanitizedTopic);
  if(cleaned && !queries.includes(cleaned)) queries.push(cleaned);
  if(sanitizedTopic && !queries.includes(sanitizedTopic)) queries.push(sanitizedTopic);

  let lastErr = null;
  let lastHitCount = 0;

  for(const q of queries){
    let queryParams = `query=${encodeURIComponent(q)}&limit=${pageSize}&fields=${encodeURIComponent(fields)}`;
    if(yearRange < 99){
      const fromYear = currentYear - yearRange;
      queryParams += `&year=${fromYear}-${currentYear}`;
    }

    const endpoints = [
      { url: `/api/s2?${queryParams}`, isProxy: true },
      { url: `${S2_API_BASE}/paper/search?${queryParams}`, isProxy: false }
    ];

    for(const ep of endpoints){
      if(signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const headers = {};
        if(key) headers['x-api-key'] = key;
        const res = await fetchWithTimeout(ep.url, { headers, signal }, SEARCH_TIMEOUT_MS);
        if(!res.ok){
          if(res.status === 429){
            const err = new Error('Semantic Scholar HTTP 429');
            err.status = 429;
            err.engine = 'Semantic Scholar';
            throw err;
          }
          if(res.status === 404 && ep.isProxy) {
            console.warn('Semantic Scholar proxy unavailable at /api/s2; falling back to direct api.semanticscholar.org');
            continue;
          }
          const err = new Error(`Semantic Scholar HTTP ${res.status}`);
          err.status = res.status;
          err.engine = 'Semantic Scholar';
          throw err;
        }
        const json = await res.json();
        const parsed = parseS2Papers(json.data || []);
        lastHitCount = json.total || parsed.length;
        if(parsed.length > 0){
          cacheSet(cacheKey, { results: parsed, hitCount: lastHitCount });
          return { results: parsed, hitCount: lastHitCount };
        }
      } catch(err){
        if(err.name === 'AbortError') throw err;
        if(err.isTimeout || err.name === 'TimeoutError') {
          err.engine = 'Semantic Scholar';
          err.message = 'Semantic Scholar timed out';
          throw err;
        }
        if (err.status === 429) throw err;
        lastErr = err;
        if(ep.isProxy && (err instanceof TypeError || err.status === 404)){
          continue;
        }
      }
      if(lastHitCount > 0) break;
    }
  }

  if(lastErr && lastHitCount === 0){
    lastErr.engine = 'Semantic Scholar';
    throw lastErr;
  }
  return { results: [], hitCount: lastHitCount };
}

// ─────────────────────────────────────────────────────────────
// CROSSREF API SEARCH & PARSER (150M+ Records)

export async function fetchCrossref(topic, pageSize, yearRange, signal, queryOpts = {}) {
  await ensureAppConfigLoaded();
  const filters = { ...(queryOpts.filters || {}), yearRange };
  const includeProceedings = Boolean(filters.includeProceedings);
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(topic, { filters }) : null);
  const customCr = queryOpts.customQueries?.crossref ? String(queryOpts.customQueries.crossref).trim() : '';
  const crRendered = (qp && plan && plan.concepts.length > 0) ? qp.renderCrossrefQuery(plan, filters) : null;
  const bibQuery = customCr || (crRendered ? crRendered.bibliographic : cleanQueryKeywords(topic));

  const cacheKey = `scidraft:q:crossref:${yearRange}:${pageSize}:${includeProceedings ? 'proc' : 'art'}:${bibQuery.toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return { results: cached.results.map(p => ({ ...p, sources: [...(p.sources || ['Crossref'])] })), hitCount: cached.hitCount, fromCache: true };
  }

  const rows = Math.min(50, Math.max(10, pageSize));
  const crFilters = ['type:journal-article'];
  if (includeProceedings) crFilters.push('type:proceedings-article');
  if (yearRange && yearRange < 99) {
    const fromYear = new Date().getFullYear() - yearRange;
    crFilters.push(`from-pub-date:${fromYear}-01-01`);
  }
  const url = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(bibQuery)}&rows=${rows}&filter=${encodeURIComponent(crFilters.join(','))}${getPoliteMailtoParam()}`;

  let res;
  try {
    res = await fetchWithTimeout(url, { signal }, SEARCH_TIMEOUT_MS);
  } catch (err) {
    err.engine = 'Crossref';
    if (err.isTimeout || err.name === 'TimeoutError') err.message = 'Crossref timed out';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Crossref API HTTP ${res.status}`);
    err.status = res.status;
    err.engine = 'Crossref';
    throw err;
  }
  const json = await res.json();
  const rawItems = json.message?.items || [];
  const filteredItems = rawItems.filter(item => {
    const title = Array.isArray(item.title) ? item.title.join(' ') : (item.title || '');
    const journal = Array.isArray(item['container-title']) ? item['container-title'].join(' ') : (item['container-title'] || '');
    const subjects = Array.isArray(item.subject) ? item.subject.join(' ') : '';
    const txt = `${title} ${journal} ${subjects}`.toLowerCase();
    const isNonBiomed = /\b(vlsi|semiconductor|shield tunneling|groundwater|student academic|software engineering|autonomous driving|power grid|procedia computer science|international journal of artificial intelligence|ijaiml|ijaidsml|ieee transactions)\b/i.test(txt);
    const hasBiomedCue = /\b(clinic|medic|patient|hospital|ivf|icsi|reproduc|embryo|fertil|obstet|gynecol|health|disease|therapy|cancer|cardio|neuro|biomed|trial|cohort|jama|lancet|bmj|nature medicine|hum reprod)\b/i.test(txt);
    return !isNonBiomed || hasBiomedCue;
  });
  const hitCount = json.message?.['total-results'] || filteredItems.length;
  const results = parseCrossrefPapers(filteredItems, { includeProceedings });
  if (results.length > 0) {
    cacheSet(cacheKey, { results, hitCount });
  }
  return { results, hitCount };
}

// ─────────────────────────────────────────────────────────────
// OPENALEX API SEARCH & PARSER (250M+ Records)

export async function fetchOpenAlex(topic, pageSize, yearRange, signal, queryOpts = {}) {
  await ensureAppConfigLoaded();
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(topic, { filters: { ...(queryOpts.filters || {}), yearRange } }) : null);
  const customOa = queryOpts.customQueries?.openalex ? String(queryOpts.customQueries.openalex).trim() : '';
  const oaRendered = qp && plan && plan.concepts.length > 0 ? qp.renderOpenAlexQuery(plan, { ...(queryOpts.filters || {}), yearRange }) : null;
  const oaFilter = customOa || (oaRendered ? oaRendered.filter : '');

  const cleanQ = cleanQueryKeywords(topic);
  const cacheKey = `scidraft:q:openalex:${yearRange}:${pageSize}:${(oaFilter || cleanQ).toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return { results: cached.results.map(p => ({ ...p, sources: [...(p.sources || ['OpenAlex'])] })), hitCount: cached.hitCount, fromCache: true };
  }

  const perPage = Math.min(50, Math.max(10, pageSize));
  const mailto = getPoliteMailtoParam();
  let url;
  if (oaFilter) {
    url = `https://api.openalex.org/works?filter=${encodeURIComponent(oaFilter)}&per-page=${perPage}${mailto}`;
  } else {
    url = `https://api.openalex.org/works?search=${encodeURIComponent(cleanQ)}&per-page=${perPage}${mailto}`;
    if (yearRange && yearRange < 99) {
      const fromYear = new Date().getFullYear() - yearRange;
      url += `&filter=from_publication_date:${fromYear}-01-01`;
    }
  }
  let res;
  try {
    res = await fetchWithTimeout(url, { signal }, SEARCH_TIMEOUT_MS);
  } catch (err) {
    err.engine = 'OpenAlex';
    if (err.isTimeout || err.name === 'TimeoutError') err.message = 'OpenAlex timed out';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`OpenAlex API HTTP ${res.status}`);
    err.status = res.status;
    err.engine = 'OpenAlex';
    throw err;
  }
  const json = await res.json();
  const items = json.results || [];
  const hitCount = json.meta?.count || items.length;
  const results = parseOpenAlexPapers(items);
  if (results.length > 0) {
    cacheSet(cacheKey, { results, hitCount });
  }
  return { results, hitCount };
}

// ─────────────────────────────────────────────────────────────
// GOOGLE SCHOLAR SERP ADAPTER (Licensed via /api/scholar, num=20, 24h cache)

export function getGoogleScholarSearchUrl(topic = STATE.topic, queryOpts = {}) {
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const filters = queryOpts.filters || STATE.queryFilters || {};
  const yearRange = filters.yearRange || STATE.yearRange || 99;
  const plan = queryOpts.queryPlan || STATE.queryPlan || (qp && topic ? qp.buildQueryPlan(topic, { filters }) : null);
  const customSch = (queryOpts.customQueries?.scholar || STATE.customQueries?.scholar || '').trim();
  const q = customSch || (qp && plan && plan.concepts?.length > 0 ? qp.renderScholarQuery(plan, filters) : '') || cleanQueryKeywords(topic) || String(topic || '').trim();
  let url = `https://scholar.google.com/scholar?q=${encodeURIComponent(q)}`;
  if (yearRange && yearRange < 99) {
    const curYear = new Date().getFullYear();
    url += `&as_ylo=${curYear - yearRange}&as_yhi=${curYear}`;
  }
  return url;
}

export async function fetchGoogleScholar(topic, pageSize, yearRange, signal, queryOpts = {}) {
  await ensureAppConfigLoaded();
  if (!APP_CONFIG.scholarConfigured) {
    const err = new Error('Google Scholar SERP provider (SERPAPI_KEY) is not configured');
    err.status = 503;
    err.engine = 'Google Scholar';
    throw err;
  }

  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const filters = { ...(queryOpts.filters || {}), yearRange };
  const plan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(topic, { filters }) : null);
  const customSch = queryOpts.customQueries?.scholar ? String(queryOpts.customQueries.scholar).trim() : '';
  const scholarQuery = customSch || (qp && plan && plan.concepts.length > 0 ? qp.renderScholarQuery(plan, filters) : cleanQueryKeywords(topic));

  // Respect SerpAPI quota: one Scholar call per run (num=20), cached 24h
  const cacheKey = `scidraft:q:scholar:${yearRange}:20:${scholarQuery.toLowerCase()}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return { results: cached.results.map(p => ({ ...p, sources: [...(p.sources || ['Google Scholar'])] })), hitCount: cached.hitCount, fromCache: true };
  }

  let url = `/api/scholar?q=${encodeURIComponent(scholarQuery)}&num=20`;
  if (yearRange && yearRange < 99) {
    const curYear = new Date().getFullYear();
    url += `&as_ylo=${curYear - yearRange}&as_yhi=${curYear}`;
  }

  let res;
  try {
    res = await fetchWithTimeout(url, { signal }, SEARCH_TIMEOUT_MS);
  } catch (err) {
    err.engine = 'Google Scholar';
    if (err.isTimeout || err.name === 'TimeoutError') err.message = 'Google Scholar timed out';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(res.status === 503 ? 'Not configured' : `Google Scholar HTTP ${res.status}`);
    err.status = res.status;
    err.engine = 'Google Scholar';
    throw err;
  }

  const json = await res.json();
  const items = json.organic_results || [];
  const hitCount = parseInt(json.search_information?.total_results || items.length, 10) || items.length;
  const results = parseScholarPapers(items);
  if (results.length > 0) {
    cacheSet(cacheKey, { results, hitCount });
  }
  return { results, hitCount };
}

// ─────────────────────────────────────────────────────────────
// CONCURRENT MULTI-SOURCE HARVESTER (PubMed, EPMC, S2, Crossref, OpenAlex, Scholar)
// ─────────────────────────────────────────────────────────────
export async function fetchPapers(topic, pageSize, yearRange, signal, selectedSources = STATE.selectedSources, s2Key = '', onSourceDone = null, queryOpts = {}){
  const sources = (Array.isArray(selectedSources) && selectedSources.length > 0)
    ? selectedSources
    : (selectedSources === 'epmc' ? ['epmc'] : selectedSources === 's2' ? ['s2'] : selectedSources === 'pubmed' ? ['pubmed'] : ['pubmed', 'epmc']);

  // T-09: Clamp pageSize defensively between 5 and 100
  const safePageSize = Math.min(Math.max(parseInt(pageSize, 10) || 30, 5), 100);
  const perSource = Math.max(12, Math.ceil((safePageSize * 1.25) / sources.length));
  const promises = [];
  const sourceKeys = [];

  const trackSource = (key, promise) => {
    sourceKeys.push(key);
    const wrapped = promise.then(
      val => {
        if (typeof onSourceDone === 'function') {
          try { onSourceDone(key, { status: 'done', results: val?.results || [], hitCount: val?.hitCount || 0, retractedRecords: val?.retractedRecords || [] }); } catch (_) {}
        }
        return val;
      },
      err => {
        if (typeof onSourceDone === 'function') {
          try { onSourceDone(key, { status: 'error', error: err }); } catch (_) {}
        }
        throw err;
      }
    );
    promises.push(wrapped);
  };

  if (sources.includes('pubmed')) {
    trackSource('pubmed', fetchPubMedWithPriority(topic, safePageSize, yearRange, signal, queryOpts));
  }
  if (sources.includes('epmc')) {
    trackSource('epmc', fetchEuropePMC(topic, perSource, yearRange, signal, queryOpts));
  }
  if (sources.includes('s2')) {
    trackSource('s2', fetchSemanticScholar(topic, perSource, yearRange, signal, s2Key, queryOpts));
  }
  if (sources.includes('crossref')) {
    trackSource('crossref', fetchCrossref(topic, perSource, yearRange, signal, queryOpts));
  }
  if (sources.includes('openalex')) {
    trackSource('openalex', fetchOpenAlex(topic, perSource, yearRange, signal, queryOpts));
  }
  if (sources.includes('scholar')) {
    trackSource('scholar', fetchGoogleScholar(topic, 20, yearRange, signal, queryOpts));
  }

  const settled = await Promise.allSettled(promises);
  if(signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const resultsBySource = {};
  let totalHitCount = 0;
  let allCombined = [];
  let allRetracted = [];
  let successfulSources = 0;
  const failedEngines = [];

  settled.forEach((res, i) => {
    const key = sourceKeys[i];
    if (res.status === 'fulfilled' && res.value) {
      resultsBySource[key] = res.value.results || [];
      totalHitCount += (res.value.hitCount || res.value.results?.length || 0);
      allCombined = allCombined.concat(res.value.results || []);
      if (Array.isArray(res.value.retractedRecords) && res.value.retractedRecords.length > 0) {
        allRetracted = allRetracted.concat(res.value.retractedRecords);
      }
      successfulSources++;
    } else {
      resultsBySource[key] = [];
      const errMsg = res.reason?.message || 'failed';
      failedEngines.push(`${key} (${errMsg})`);
      console.warn(`Source ${key} search failed:`, errMsg);
    }
  });

  if (successfulSources === 0) {
    throw new Error(`All selected search engines failed: ${failedEngines.join('; ')}. Please check network connection.`);
  }

  const sourceCountsObj = {
    pubmed: resultsBySource.pubmed?.length || 0,
    epmc: resultsBySource.epmc?.length || 0,
    s2: resultsBySource.s2?.length || 0,
    crossref: resultsBySource.crossref?.length || 0,
    openalex: resultsBySource.openalex?.length || 0
  };
  if (sources.includes('scholar') || resultsBySource.scholar !== undefined) {
    sourceCountsObj.scholar = resultsBySource.scholar?.length || 0;
  }

  return {
    results: allCombined,
    hitCount: totalHitCount,
    sourceCounts: sourceCountsObj,
    resultsBySource,
    failedEngines,
    retractedRecords: allRetracted
  };
}

// ─────────────────────────────────────────────────────────────
// PROFESSIONAL GUIDELINES & CONSENSUS RETRIEVAL (PubMed + Europe PMC)
// ─────────────────────────────────────────────────────────────
export async function fetchGuidelines(topic, yearRange, signal, selectedSources = STATE.selectedSources, queryOpts = {}) {
  const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
  const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
  const sanitizedTopic = (topic || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!sanitizedTopic) return { guidelines: [] };

  const sources = Array.isArray(selectedSources) && selectedSources.length > 0 ? selectedSources : ['pubmed', 'epmc'];
  // Guidelines obey the same publication-year window the user selected (no silent all-time widening).
  const glYearRange = Number(yearRange) || 99;
  const filters = { ...(queryOpts.filters || {}), pubTypes: [], medlineOnly: false, yearRange: glYearRange };
  const fullPlan = queryOpts.queryPlan || (qp ? qp.buildQueryPlan(sanitizedTopic, { filters }) : null);
  const clinicalConcepts = (fullPlan && Array.isArray(fullPlan.concepts))
    ? fullPlan.concepts.filter(c => c.id !== 'ai_ml' && c.id !== 'prediction_modeling')
    : [];
  const clinicalPlan = fullPlan && clinicalConcepts.length > 0
    ? { ...fullPlan, concepts: clinicalConcepts }
    : fullPlan;
  const hasBlocks = Boolean(clinicalPlan && Array.isArray(clinicalPlan.concepts) && clinicalPlan.concepts.length > 0);
  const isAiOrModelTopic = Boolean(
    (fullPlan && Array.isArray(fullPlan.concepts) && fullPlan.concepts.some(c => c.id === 'ai_ml' || c.id === 'prediction_modeling')) ||
    /\b(artificial intelligence|\bai\b|machine learning|deep learning|prediction model|predictive model)\b/i.test(sanitizedTopic)
  );
  const rawResults = [];
  const tasks = [];

  const tagGenuineGuideline = (rec) => {
    if (!rec || rec.isRetracted || isEditorialNotice(rec)) return null;
    const design = classifyStudyDesign(rec);
    const titleAbs = `${rec.title || ''} ${rec.abstract || ''}`;
    const isSocietyAddOn = /\b(ESHRE|HFEA)\b/i.test(titleAbs) && /\b(good practice|add-ons?|traffic light|guideline|recommendation)\b/i.test(titleAbs);
    if (design.name !== 'Guideline / Consensus' && !isSocietyAddOn) return null;
    rec.isGuideline = true;
    rec.guidelineCurrency = glMod ? glMod.checkGuidelineCurrency(rec) : null;
    return rec;
  };

  if (sources.includes('pubmed')) {
    tasks.push((async () => {
      const corePm = hasBlocks && qp ? qp.renderPubMedQuery(clinicalPlan, filters) : (cleanQueryKeywords(sanitizedTopic) || sanitizedTopic);
      const pmGlQuery = glMod ? glMod.buildPubMedGuidelineQuery(corePm) : `(${corePm}) AND (guideline[pt] OR practice guideline[pt] OR consensus development conference[pt] OR "position statement"[ti] OR "good practice recommendations"[ti])`;
      const cacheKey = `scidraft:q:guidelines:pubmed:${glYearRange}:${pmGlQuery.toLowerCase()}`;
      const cached = cacheGet(cacheKey);
      if (cached) {
        (cached.results || []).forEach(r => { const g = tagGenuineGuideline({ ...r }); if (g) rawResults.push(g); });
        return;
      }
      let esUrl = `/api/pubmed?endpoint=esearch&db=pubmed&term=${encodeURIComponent(pmGlQuery)}&usehistory=y&sort=relevance&retmax=15&retmode=json`;
      if (glYearRange < 99) {
        const curY = new Date().getFullYear();
        esUrl += `&datetype=pdat&mindate=${curY - glYearRange}/01/01&maxdate=${curY}/12/31`;
      }
      const esRes = await fetchWithTimeout(esUrl, { signal }, SEARCH_TIMEOUT_MS);
      if (!esRes || !esRes.ok) return;
      const esJson = await esRes.json();
      const esr = esJson?.esearchresult || {};
      const ids = Array.isArray(esr.idlist) ? esr.idlist : [];
      if (!ids.length) {
        cacheSet(cacheKey, { results: [] });
        return;
      }
      const efUrl = (esr.webenv && esr.querykey)
        ? `/api/pubmed?endpoint=efetch&db=pubmed&retmode=xml&WebEnv=${encodeURIComponent(esr.webenv)}&query_key=${encodeURIComponent(esr.querykey)}&retmax=15`
        : `/api/pubmed?endpoint=efetch&db=pubmed&retmode=xml&id=${encodeURIComponent(ids.join(','))}`;
      const efRes = await fetchWithTimeout(efUrl, { signal }, SEARCH_TIMEOUT_MS);
      if (!efRes || !efRes.ok) return;
      const parsed = parsePubMedXml(await efRes.text());
      cacheSet(cacheKey, { results: parsed });
      parsed.forEach(r => { const g = tagGenuineGuideline(r); if (g) rawResults.push(g); });
    })().catch(err => { if (err && err.name === 'AbortError') throw err; }));
  }

  if (sources.includes('epmc')) {
    tasks.push((async () => {
      const coreEp = hasBlocks && qp ? qp.renderEuropePMCQuery(clinicalPlan, filters) : escapeLuceneQuery(cleanQueryKeywords(sanitizedTopic) || sanitizedTopic);
      const epGlQuery = glMod ? glMod.buildEpmcGuidelineQuery(coreEp) : `(${coreEp}) AND (PUB_TYPE:"guideline" OR PUB_TYPE:"practice guideline")`;
      const cacheKey = `scidraft:q:guidelines:epmc:${glYearRange}:${epGlQuery.toLowerCase()}`;
      const cached = cacheGet(cacheKey);
      if (cached) {
        (cached.results || []).forEach(r => { const g = tagGenuineGuideline({ ...r }); if (g) rawResults.push(g); });
        return;
      }
      const url = `${EPMC}?query=${encodeURIComponent(epGlQuery)}&format=json&pageSize=15&resultType=core`;
      const res = await fetchWithTimeout(url, { signal }, SEARCH_TIMEOUT_MS);
      if (!res || !res.ok) return;
      const json = await res.json();
      const parsed = parsePapers(json?.resultList?.result || []);
      parsed.forEach(p => { p.source = 'epmc'; p.sources = ['Europe PMC']; });
      cacheSet(cacheKey, { results: parsed });
      parsed.forEach(r => { const g = tagGenuineGuideline(r); if (g) rawResults.push(g); });
    })().catch(err => { if (err && err.name === 'AbortError') throw err; }));
  }

  const reportingStandards = [];
  if (isAiOrModelTopic) {
    reportingStandards.push(
      {
        title: 'TRIPOD+AI statement: updated guidance for reporting clinical prediction models that use regression or machine learning methods',
        authors: 'Collins GS, Moons KGM, Dhiman P, Riley RD, Beam AL, Van Calster B, et al',
        journal: 'BMJ',
        journalAbbrev: 'BMJ',
        year: 2024,
        volume: '385',
        pages: 'e078378',
        doi: '10.1136/bmj-2023-078378',
        pmid: '38626948',
        pubTypes: ['Guideline', 'Reporting Standard'],
        source: 'reporting_standard',
        sources: ['EQUATOR / BMJ'],
        isGuideline: true,
        isReportingStandard: true,
        abstract: 'Updated TRIPOD+AI reporting guideline for clinical prediction models using regression or machine learning methods.'
      },
      {
        title: 'PROBAST: A Tool to Assess the Risk of Bias and Applicability of Prediction Model Studies',
        authors: 'Wolff RF, Moons KGM, Riley RD, Whiting PF, Westwood M, Collins GS, et al',
        journal: 'Annals of Internal Medicine',
        journalAbbrev: 'Ann Intern Med',
        year: 2019,
        volume: '170',
        issue: '1',
        pages: '51-58',
        doi: '10.7326/M18-1376',
        pmid: '30596875',
        pubTypes: ['Guideline', 'Reporting Standard'],
        source: 'reporting_standard',
        sources: ['Ann Intern Med'],
        isGuideline: true,
        isReportingStandard: true,
        abstract: 'PROBAST risk of bias and applicability assessment tool for diagnostic and prognostic prediction model studies.'
      },
      {
        title: 'Reporting guidelines for clinical trial reports for interventions involving artificial intelligence: the CONSORT-AI extension',
        authors: 'Liu X, Cruz Rivera S, Moher D, Calvert MJ, Denniston AK, SPIRIT-AI and CONSORT-AI Working Group',
        journal: 'Nature Medicine',
        journalAbbrev: 'Nat Med',
        year: 2020,
        volume: '26',
        issue: '9',
        pages: '1364-1374',
        doi: '10.1038/s41591-020-1034-x',
        pmid: '32908283',
        pubTypes: ['Guideline', 'Reporting Standard'],
        source: 'reporting_standard',
        sources: ['EQUATOR / Nat Med'],
        isGuideline: true,
        isReportingStandard: true,
        abstract: 'CONSORT-AI extension for reporting randomized clinical trials evaluating interventions with an AI component.'
      }
    );
  }

  await Promise.allSettled(tasks);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const { unique } = deduplicatePapers(rawResults);
  unique.forEach(g => {
    g.isGuideline = true;
    g.guidelineCurrency = g.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(g) : null);
  });
  return { guidelines: unique, reportingStandards };
}

export function getFullTextInfo(paper){
  const isOA = Boolean(paper.isOpenAccess || (paper.source === 's2' && paper.openAccessPdfUrl));
  let url = null;
  let label = isOA ? 'Open Access Article' : (paper.pmcid ? 'PMC Free Full-Text' : 'Abstract Only / Subscription');
  let icon = isOA ? '🟢' : (paper.pmcid ? '📖' : '🔒');
  if(paper.openAccessPdfUrl){
    url = paper.openAccessPdfUrl;
    label = 'Open Access (Direct PDF)';
    icon = '📄';
  } else if(paper.pmcid){
    url = `https://europepmc.org/article/PMC/${paper.pmcid}`;
    label = 'Open Access (PMC Full-Text)';
    icon = '📖';
  } else if(paper.doi){
    url = `https://doi.org/${paper.doi}`;
  } else if(paper.s2Url){
    url = paper.s2Url;
    label = 'Semantic Scholar Record';
    icon = '🎓';
  } else if(paper.pmid){
    url = `https://pubmed.ncbi.nlm.nih.gov/${paper.pmid}/`;
  }
  return {
    isOA,
    label,
    badgeClass: isOA ? 'ft-oa' : 'ft-sub',
    icon,
    url
  };
}

// ═══════════════════════════════════════════════════════════════
// MANUAL VERIFICATION WARNINGS
// ═══════════════════════════════════════════════════════════════
export function getManualVerificationWarnings(paper, val, rel){
  const warnings = [];
  if(!val || !val.valid){
    if(val && (val.status === 'API Error' || val.status === 'Rate Limited' || val.status === 'Network Error')){
      warnings.push(`Secondary validation encountered ${val.status} — cross-check indexed record via linked DOI/PMID/S2.`);
    } else {
      warnings.push('Not indexed in primary validation query — cross-check source metadata manually.');
    }
  }
  if(!paper.doi && !paper.pmid && !paper.s2PaperId){
    warnings.push('Missing registered DOI, PMID, or S2 identifiers — verify source publication directly.');
  }
  if(!paper.abstract || paper.abstract.length < 90){
    warnings.push('Brief or missing abstract text — manual full-manuscript appraisal recommended.');
  }
  if(typeof rel === 'number' && rel < 45){
    warnings.push(`Low heuristic relevance alignment (${rel}%) with topic keywords — evaluate domain fit.`);
  }
  if(paper.journal && /biorxiv|medrxiv|preprints|arxiv|research square|ssrn/i.test(paper.journal)){
    warnings.push('Preprint repository deposit — verify peer-reviewed status before clinical reference.');
  }
  return {
    isClean: warnings.length === 0,
    warnings
  };
}

// ═══════════════════════════════════════════════════════════════
// REFERENCE VALIDATION (Batched, Cached & Exponential Backoff)
// ═══════════════════════════════════════════════════════════════
export const VALIDATION_CACHE = new Map();

export function getValidationCacheKey(paper){
  if(paper.pmid && String(paper.pmid).trim()) return 'pmid:' + String(paper.pmid).trim();
  if(paper.doi && String(paper.doi).trim()) return 'doi:' + String(paper.doi).toLowerCase().trim();
  if(paper.s2PaperId && String(paper.s2PaperId).trim()) return 's2:' + String(paper.s2PaperId).trim();
  return 'title:' + String(paper.title || '').toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 60);
}

export function getValBadgeHTML(val){
  if(!val) return '<span class="validated-badge badge-notfound">—</span>';
  if(val.valid){
    const cachedTag = val.cached ? ' <span title="Loaded from cache" style="font-size:.65rem;opacity:.85">⚡</span>' : '';
    return `<span class="validated-badge badge-verified">${esc(val.status || 'PMID (source)')} ✔${cachedTag}</span>`;
  }
  if(val.status === 'API Error' || val.status === 'Rate Limited' || val.status === 'Network Error' || val.status === 'Timed Out'){
    return `<span class="validated-badge badge-apierror">${esc(val.status)}</span>`;
  }
  return `<span class="validated-badge badge-notfound">${esc(val.status || 'Unverified')}</span>`;
}

// ═══════════════════════════════════════════════════════════════
// RESILIENT ASYNC RATE-LIMITED QUEUE WORKER

export class AsyncRateLimitedQueue {
  constructor(options = {}) {
    this.signal = options.signal || null;
    const hasS2Key = Boolean(options.s2ApiKey && String(options.s2ApiKey).trim());
    this.s2ApiKey = hasS2Key ? String(options.s2ApiKey).trim() : null;
    this.delays = {
      epmc: options.delays?.epmc ?? 150,
      s2: hasS2Key ? (options.delays?.s2 ?? 200) : 1200,
      crossref: options.delays?.crossref ?? 150,
      default: options.delays?.default ?? 150
    };
    this.maxRetries = options.maxRetries ?? 3;
    // Dynamic concurrency allocation: unauthenticated = 1, authenticated = 2 (or user configured)
    this.concurrency = hasS2Key ? Math.max(1, options.concurrency ?? 2) : 1;
    this.onProgress = options.onProgress || null;
    this.fetchImpl = options.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);

    // Sequential Backoff Circuit Breaker state
    this.consecutive429 = { epmc: 0, s2: 0, crossref: 0, default: 0 };
    this.circuitBreakers = { epmc: false, s2: false, crossref: false, default: false };
    this.fallbackProvider = null;
    this.formatOnly = false;

    this.chains = {
      epmc: Promise.resolve(),
      s2: Promise.resolve(),
      crossref: Promise.resolve(),
      default: Promise.resolve()
    };

    this.lastDispatch = { epmc: 0, s2: 0, crossref: 0, default: 0 };
    this.pausedUntil = { epmc: 0, s2: 0, crossref: 0, queue: 0, default: 0 };
    this.activeTimers = new Set();
    this.isAborted = false;

    this.total = 0;
    this.completed = 0;
    this.verified = 0;
    this.apiErrors = 0;

    this.pendingQueue = [];

    if (this.signal) {
      if (this.signal.aborted) {
        this.abort();
      } else {
        this.abortListener = () => this.abort();
        this.signal.addEventListener('abort', this.abortListener, { once: true });
      }
    }
  }

  isCircuitOpen(endpoint) {
    return Boolean(this.circuitBreakers[endpoint]);
  }

  tripCircuitBreaker(endpoint) {
    const ep = endpoint in this.circuitBreakers ? endpoint : 'default';
    this.circuitBreakers[ep] = true;
    if (ep === 's2') {
      this.fallbackProvider = 'epmc';
    } else if (ep === 'epmc') {
      this.fallbackProvider = 'crossref';
    }
    this.formatOnly = true;
  }

  reportStatus(statusMessage, extra = {}) {
    if (this.isAborted || this.signal?.aborted) return;
    const currentComp = this.completed || 0;
    const tot = this.total || 1;
    const percent = Math.round((currentComp / tot) * 100);
    const update = {
      type: 'sub_status',
      statusMessage,
      subStatus: statusMessage,
      completed: currentComp,
      total: this.total,
      percent,
      verifiedCount: this.verified,
      apiErrorCount: this.apiErrors,
      message: `Validating reference ${Math.min(currentComp + 1, tot)} of ${tot} (${percent}%)`,
      ...extra
    };
    if (typeof this.onProgress === 'function') {
      try {
        this.onProgress(update);
      } catch (_) {}
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('scidraft:validation-progress', { detail: update }));
      } catch (_) {}
    }
  }

  abort() {
    this.isAborted = true;

    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();

    let abortErr;
    if (typeof DOMException !== 'undefined') {
      abortErr = new DOMException('Aborted', 'AbortError');
    } else {
      abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
    }

    const pending = this.pendingQueue.splice(0, this.pendingQueue.length);
    for (const item of pending) {
      if (item && item.reject) item.reject(abortErr);
    }

    this.resetProgress();
  }

  resetProgress() {
    this.total = 0;
    this.completed = 0;
    this.verified = 0;
    this.apiErrors = 0;
    this.consecutive429 = { epmc: 0, s2: 0, crossref: 0, default: 0 };
    this.circuitBreakers = { epmc: false, s2: false, crossref: false, default: false };
    this.fallbackProvider = null;
    this.formatOnly = false;
  }

  _sleep(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (this.isAborted || this.signal?.aborted) {
        const err = (typeof DOMException !== 'undefined')
          ? new DOMException('Aborted', 'AbortError')
          : Object.assign(new Error('Aborted'), { name: 'AbortError' });
        return reject(err);
      }
      let timer = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        this.activeTimers.delete(timer);
        const err = (typeof DOMException !== 'undefined')
          ? new DOMException('Aborted', 'AbortError')
          : Object.assign(new Error('Aborted'), { name: 'AbortError' });
        reject(err);
      };
      timer = setTimeout(() => {
        this.activeTimers.delete(timer);
        if (this.signal) this.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      this.activeTimers.add(timer);
      if (this.signal) {
        this.signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  pause(endpoint, durationMs) {
    const until = Date.now() + Math.max(0, durationMs);
    if (endpoint && endpoint !== 'all') {
      this.pausedUntil[endpoint] = Math.max(this.pausedUntil[endpoint] || 0, until);
    } else {
      this.pausedUntil.queue = Math.max(this.pausedUntil.queue || 0, until);
    }
  }

  parseRetryAfter(res) {
    if (!res || !res.headers) return null;
    let headerVal = null;
    if (typeof res.headers.get === 'function') {
      headerVal = res.headers.get('Retry-After');
    } else if (res.headers['retry-after']) {
      headerVal = res.headers['retry-after'];
    }
    if (!headerVal) return null;

    const seconds = parseFloat(headerVal);
    if (!isNaN(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
    const dateMs = Date.parse(headerVal);
    if (!isNaN(dateMs)) {
      return Math.max(0, dateMs - Date.now());
    }
    return null;
  }

  calculateBackoff(endpoint, attempt, retryAfterMs = null) {
    if (retryAfterMs !== null && retryAfterMs > 0) {
      return retryAfterMs;
    }
    const baseDelay = this.delays[endpoint] || this.delays.default || 150;
    const jitter = Math.random() * 200;
    return Math.round((baseDelay * Math.pow(2, attempt)) + jitter);
  }

  async fetchWithRateLimit(endpoint, url, init = {}) {
    const ep = endpoint in this.chains ? endpoint : 'default';

    const task = async () => {
      let attempt = 0;
      while (true) {
        if (this.isAborted || this.signal?.aborted) {
          const err = (typeof DOMException !== 'undefined')
            ? new DOMException('Aborted', 'AbortError')
            : new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }

        const now = Date.now();
        const minDelay = this.delays[ep] ?? this.delays.default;
        const last = this.lastDispatch[ep] || 0;
        const pauseTime = Math.max(this.pausedUntil[ep] || 0, this.pausedUntil.queue || 0);
        const earliest = Math.max(last + minDelay, pauseTime);
        const waitBefore = earliest - now;
        if (waitBefore > 0) {
          await this._sleep(waitBefore);
        }

        this.lastDispatch[ep] = Date.now();

        try {
          const fetchFn = this.fetchImpl || fetch;
          const mergedInit = { ...init, signal: this.signal || init.signal };
          const res = await fetchFn(url, mergedInit);

          if (res && (res.status === 429 || res.status === 503)) {
            this.consecutive429[ep] = (this.consecutive429[ep] || 0) + 1;
            if (this.consecutive429[ep] >= 2) {
              this.tripCircuitBreaker(ep);
              const epName = ep === 's2' ? 'S2' : ep === 'epmc' ? 'Europe PMC' : 'Crossref';
              const fallbackName = this.fallbackProvider === 'crossref' ? 'Crossref' : 'Europe PMC';
              this.reportStatus(`Circuit breaker tripped for ${epName} (2 consecutive 429s). Switching to ${fallbackName} format validation...`, {
                endpoint: ep,
                circuitBreakerTripped: true,
                formatOnly: true
              });
            }

            if (attempt < this.maxRetries) {
              const retryAfterMs = this.parseRetryAfter(res);
              const backoffMs = this.calculateBackoff(ep, attempt, retryAfterMs);
              const epName = ep === 's2' ? 'S2' : ep === 'epmc' ? 'Europe PMC' : 'Crossref';
              this.reportStatus(`Backing off (${epName} Rate Limit)...`, {
                endpoint: ep,
                backoffMs,
                attempt: attempt + 1
              });
              this.pause(ep, backoffMs);
              await this._sleep(backoffMs);
              attempt++;
              continue;
            }
          } else if (res && res.ok) {
            this.consecutive429[ep] = 0;
          }
          return res;
        } catch (err) {
          if (err.name === 'AbortError' || this.isAborted || this.signal?.aborted) {
            throw err;
          }
          if (attempt < this.maxRetries) {
            const backoffMs = this.calculateBackoff(ep, attempt);
            this.pause(ep, backoffMs);
            await this._sleep(backoffMs);
            attempt++;
            continue;
          }
          throw err;
        }
      }
    };

    const nextPromise = this.chains[ep].then(task, task);
    this.chains[ep] = nextPromise.catch(() => {});
    return nextPromise;
  }

  async processAll(items, workerFn) {
    if (this.isAborted || this.signal?.aborted) {
      const err = (typeof DOMException !== 'undefined')
        ? new DOMException('Aborted', 'AbortError')
        : new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }

    this.total = items.length;
    this.completed = 0;
    this.verified = 0;
    this.apiErrors = 0;

    if (items.length === 0) return [];

    const results = new Array(items.length);
    this.pendingQueue = items.map((item, index) => ({ item, index }));

    const runWorker = async () => {
      while (this.pendingQueue.length > 0) {
        if (this.isAborted || this.signal?.aborted) {
          const err = (typeof DOMException !== 'undefined')
            ? new DOMException('Aborted', 'AbortError')
            : new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }

        const task = this.pendingQueue.shift();
        if (!task) break;

        const { item, index } = task;
        try {
          const res = await workerFn(item, index, this);
          results[index] = res;

          this.completed++;
          if (res && res.valid) this.verified++;
          if (res && (res.status === 'API Error' || res.status === 'Rate Limited' || res.status === 'Network Error')) {
            this.apiErrors++;
          }

          const percent = Math.round((this.completed / this.total) * 100);
          const update = {
            completed: this.completed,
            total: this.total,
            percent,
            paper: item,
            result: res,
            verifiedCount: this.verified,
            apiErrorCount: this.apiErrors,
            message: `Validating reference ${this.completed} of ${this.total} (${percent}%)`
          };

          if (typeof this.onProgress === 'function') {
            this.onProgress(update);
          }

          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            try {
              window.dispatchEvent(new CustomEvent('scidraft:validation-progress', { detail: update }));
            } catch (_) {}
          }
        } catch (err) {
          if (err.name === 'AbortError' || this.isAborted || this.signal?.aborted) {
            throw err;
          }
          const errResult = { valid: false, status: 'API Error', error: err.message, cached: false };
          results[index] = errResult;
          this.completed++;
          this.apiErrors++;
          const percent = Math.round((this.completed / this.total) * 100);
          const update = {
            completed: this.completed,
            total: this.total,
            percent,
            paper: item,
            result: errResult,
            verifiedCount: this.verified,
            apiErrorCount: this.apiErrors,
            message: `Validating reference ${this.completed} of ${this.total} (${percent}%)`
          };
          if (typeof this.onProgress === 'function') this.onProgress(update);
        }
      }
    };

    const actualConcurrency = Math.min(this.concurrency, items.length);
    const workers = [];
    for (let c = 0; c < actualConcurrency; c++) {
      workers.push(runWorker());
    }

    await Promise.all(workers);
    return results;
  }
}

// ═══════════════════════════════════════════════════════════════
// NCBI ID CONVERTER ENRICHMENT (via /api/ncbi proxy)
// ═══════════════════════════════════════════════════════════════
export async function enrichPapersMetadata(papers, signal) {
  if (!Array.isArray(papers) || papers.length === 0) return papers;

  const applyNcbiRecord = (paper, rec) => {
    if (!paper || !rec) return;
    if (!paper.pmid && rec.pmid) paper.pmid = String(rec.pmid).trim();
    if (!paper.doi && rec.doi) paper.doi = normalizeDoi(rec.doi);
    if (!paper.pmcid && rec.pmcid) paper.pmcid = String(rec.pmcid).trim();
  };

  const fetchIdConvBatch = async (ids) => {
    if (!ids.length) return [];
    const url = `/api/ncbi?endpoint=idconv&ids=${encodeURIComponent(ids.join(','))}`;
    const res = await fetchWithTimeout(url, { signal }, METADATA_TIMEOUT_MS);
    if (!res || !res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.records) ? json.records : [];
  };

  // Pass 1: Batch resolve records missing DOI or PMID that have PMCID, PMID, or DOI
  const idTargets = new Map();
  papers.forEach(paper => {
    if (!paper) return;
    const cleanDoi = normalizeDoi(paper.doi || '');
    const cleanPmid = paper.pmid ? String(paper.pmid).trim() : '';
    const cleanPmcid = paper.pmcid ? String(paper.pmcid).trim().toUpperCase() : '';
    if (!cleanDoi || !cleanPmid) {
      const lookupId = cleanPmcid || cleanPmid || cleanDoi;
      if (lookupId) {
        if (!idTargets.has(lookupId)) idTargets.set(lookupId, []);
        idTargets.get(lookupId).push(paper);
      }
    }
  });

  const allLookupIds = Array.from(idTargets.keys());
  for (let i = 0; i < allLookupIds.length; i += 50) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const batch = allLookupIds.slice(i, i + 50);
    try {
      const records = await fetchIdConvBatch(batch);
      records.forEach(rec => {
        if (!rec || rec.status === 'error') return;
        const keys = [
          rec.pmcid ? String(rec.pmcid).trim().toUpperCase() : '',
          rec.pmid ? String(rec.pmid).trim() : '',
          rec.doi ? normalizeDoi(rec.doi) : ''
        ].filter(Boolean);
        keys.forEach(k => {
          const matchedPapers = idTargets.get(k);
          if (matchedPapers) {
            matchedPapers.forEach(p => applyNcbiRecord(p, rec));
          }
        });
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  // Pass 2: Title fallback via /api/ncbi esearch -> idconv for records still lacking BOTH DOI and PMID
  for (const paper of papers) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!paper) continue;
    const hasDoi = Boolean(normalizeDoi(paper.doi || ''));
    const hasPmid = Boolean(paper.pmid && String(paper.pmid).trim());
    if (hasDoi || hasPmid) continue;
    if (!paper.title || paper.title === 'Untitled') continue;

    try {
      const cleanTitle = sanitizeTitleForLucene(paper.title, 80);
      if (!cleanTitle || cleanTitle.length < 12) continue;

      let resolvedId = null;
      for (const db of ['pmc', 'pubmed']) {
        const esUrl = `/api/ncbi?endpoint=esearch&db=${db}&term=${encodeURIComponent(`"${cleanTitle}"[Title]`)}&retmax=2`;
        const esRes = await fetchWithTimeout(esUrl, { signal }, METADATA_TIMEOUT_MS);
        if (!esRes || !esRes.ok) continue;
        const esJson = await esRes.json();
        const idList = esJson?.esearchresult?.idlist;
        if (Array.isArray(idList) && idList.length === 1 && idList[0]) {
          resolvedId = db === 'pmc'
            ? (String(idList[0]).toUpperCase().startsWith('PMC') ? String(idList[0]).toUpperCase() : `PMC${idList[0]}`)
            : String(idList[0]).trim();
          break;
        }
      }

      if (resolvedId) {
        const records = await fetchIdConvBatch([resolvedId]);
        if (records.length > 0 && records[0].status !== 'error') {
          applyNcbiRecord(paper, records[0]);
          paper._resolvedViaTitleMatch = true;
        } else if (!/^PMC/i.test(resolvedId)) {
          paper.pmid = resolvedId;
          paper._resolvedViaTitleMatch = true;
        }
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  return papers;
}

// ═══════════════════════════════════════════════════════════════
// BATCH PUBMED METADATA (ONE ESUMMARY CALL UP TO 200 PMIDS)
// ═══════════════════════════════════════════════════════════════
export async function batchFetchPubmedMetadata(papers, signal) {
  const confirmedPmids = new Set();
  if (!Array.isArray(papers) || papers.length === 0) return confirmedPmids;

  const pmidMap = new Map();
  papers.forEach(paper => {
    if (!paper) return;
    const pmid = paper.pmid ? String(paper.pmid).trim() : '';
    if (!pmid) return;

    const cached = cacheGet(`scidraft:meta:pmid:${pmid}`);
    if (cached) {
      if (!paper.journal && cached.journal) paper.journal = cached.journal;
      if (!paper.journalAbbrev && cached.journalAbbrev) {
        paper.journalAbbrev = cached.journalAbbrev;
        paper.journalAbbr = cached.journalAbbrev;
      }
      if (!paper.volume && cached.volume) paper.volume = cached.volume;
      if (!paper.issue && cached.issue) paper.issue = cached.issue;
      if (!paper.pages && cached.pages) paper.pages = cached.pages;
      if (!paper.doi && cached.doi) paper.doi = cached.doi;
      if (!paper.pmcid && cached.pmcid) paper.pmcid = cached.pmcid;
      if ((!paper.pubTypes || !paper.pubTypes.length) && Array.isArray(cached.pubTypes) && cached.pubTypes.length) {
        paper.pubTypes = cached.pubTypes;
        paper.pubType = cached.pubTypes.join(', ');
      }
      confirmedPmids.add(pmid);
      return;
    }

    if (paper.source === 'pubmed' || paper.sources?.includes('PubMed')) {
      confirmedPmids.add(pmid);
      return;
    }

    const needsMeta = !paper.journal || !paper.volume || !paper.pages || !paper.doi || !paper.pubTypes || !paper.pubTypes.length || (paper.source !== 'epmc' && !paper.sources?.includes('Europe PMC'));
    if (needsMeta) {
      if (!pmidMap.has(pmid)) pmidMap.set(pmid, []);
      pmidMap.get(pmid).push(paper);
    }
  });

  const pmidsToFetch = Array.from(pmidMap.keys());
  for (let i = 0; i < pmidsToFetch.length; i += 200) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const batch = pmidsToFetch.slice(i, i + 200);
    try {
      const url = `/api/ncbi?endpoint=esummary&db=pubmed&id=${encodeURIComponent(batch.join(','))}`;
      const res = await fetchWithTimeout(url, { signal }, METADATA_TIMEOUT_MS);
      if (!res || !res.ok) continue;
      const json = await res.json();
      const resultObj = json && json.result ? json.result : null;
      if (!resultObj) continue;

      batch.forEach(pmid => {
        const rec = resultObj[pmid];
        if (!rec || rec.error) return;
        confirmedPmids.add(pmid);
        const artIds = Array.isArray(rec.articleids) ? rec.articleids : [];
        const doiEntry = artIds.find(a => a && a.idtype === 'doi');
        const pmcEntry = artIds.find(a => a && a.idtype === 'pmc');
        const pubTypes = Array.isArray(rec.pubtype) ? rec.pubtype.map(t => cleanHtmlText(String(t))).filter(Boolean) : [];
        const meta = {
          journal: cleanHtmlText(rec.fulljournalname || rec.source || ''),
          journalAbbrev: cleanHtmlText(rec.source || rec.fulljournalname || ''),
          volume: String(rec.volume || '').trim(),
          issue: String(rec.issue || '').trim(),
          pages: String(rec.pages || '').trim(),
          doi: doiEntry ? normalizeDoi(doiEntry.value) : '',
          pmcid: pmcEntry ? String(pmcEntry.value).trim() : '',
          pubTypes
        };
        cacheSet(`scidraft:meta:pmid:${pmid}`, meta);

        const targetPapers = pmidMap.get(pmid) || [];
        targetPapers.forEach(paper => {
          if (!paper.journal && meta.journal) paper.journal = meta.journal;
          if (!paper.journalAbbrev && meta.journalAbbrev) {
            paper.journalAbbrev = meta.journalAbbrev;
            paper.journalAbbr = meta.journalAbbrev;
          }
          if (!paper.volume && meta.volume) paper.volume = meta.volume;
          if (!paper.issue && meta.issue) paper.issue = meta.issue;
          if (!paper.pages && meta.pages) paper.pages = meta.pages;
          if (!paper.doi && meta.doi) paper.doi = meta.doi;
          if (!paper.pmcid && meta.pmcid) paper.pmcid = meta.pmcid;
          if ((!paper.pubTypes || !paper.pubTypes.length) && meta.pubTypes.length) {
            paper.pubTypes = meta.pubTypes;
            paper.pubType = meta.pubTypes.join(', ');
          }
        });
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  return confirmedPmids;
}

// ═══════════════════════════════════════════════════════════════
// BATCHED IDENTIFIER-TRUST VALIDATION (No sequential re-queries)
// ═══════════════════════════════════════════════════════════════
export async function validatePapersBatch(papers, signal, confirmedPmids = new Set(), enrichStats = null) {
  if (!Array.isArray(papers) || papers.length === 0) return [];
  const results = new Array(papers.length);
  const doiIndices = [];
  const noIdIndices = [];

  papers.forEach((paper, idx) => {
    if (!paper) {
      results[idx] = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
      return;
    }
    const cleanPmid = paper.pmid ? String(paper.pmid).trim() : '';
    const cleanDoi = normalizeDoi(paper.doi || '');
    const fromPmidSource = Boolean(
      cleanPmid && (
        paper.source === 'epmc' ||
        paper.source === 'pubmed' ||
        (Array.isArray(paper.sources) && (paper.sources.includes('Europe PMC') || paper.sources.includes('PubMed'))) ||
        confirmedPmids.has(cleanPmid)
      )
    );

    if (fromPmidSource) {
      if (paper._resolvedViaTitleMatch) {
        results[idx] = { valid: true, status: 'Title match', method: 'title_match', hitCount: 1, cached: false };
      } else {
        results[idx] = { valid: true, status: 'PMID (source)', method: 'pmid_source', hitCount: 1, cached: false };
      }
      return;
    }

    if (cleanDoi && /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/i.test(cleanDoi)) {
      const cachedDoi = cacheGet(`scidraft:meta:doi:${cleanDoi}`);
      if (cachedDoi && cachedDoi.valid) {
        if (!paper.journal && cachedDoi.journal) paper.journal = cachedDoi.journal;
        if (!paper.volume && cachedDoi.volume) paper.volume = cachedDoi.volume;
        if (!paper.issue && cachedDoi.issue) paper.issue = cachedDoi.issue;
        if (!paper.pages && cachedDoi.pages) paper.pages = cachedDoi.pages;
        results[idx] = { valid: true, status: cachedDoi.status || 'Crossref DOI', method: cachedDoi.method || 'crossref_doi', hitCount: 1, cached: true };
        return;
      }
      doiIndices.push({ idx, doi: cleanDoi });
      return;
    }

    noIdIndices.push(idx);
  });

  // 1. Verify DOI-only papers in ONE batched Crossref call (filter=doi:A,doi:B,...) with OpenAlex batch fallback
  if (doiIndices.length > 0) {
    const unresolvedDoiMap = new Map();
    doiIndices.forEach(({ idx, doi }) => {
      if (!unresolvedDoiMap.has(doi)) unresolvedDoiMap.set(doi, []);
      unresolvedDoiMap.get(doi).push(idx);
    });

    const missedInEnrich = enrichStats && enrichStats.crossrefMissedDois ? enrichStats.crossrefMissedDois : new Set();
    const uniqueDois = Array.from(unresolvedDoiMap.keys()).filter(d => !missedInEnrich.has(d));
    await ensureAppConfigLoaded();
    const mailto = getPoliteMailtoParam();
    for (let i = 0; i < uniqueDois.length; i += 100) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const chunk = uniqueDois.slice(i, i + 100);
      const filterParam = chunk.map(d => `doi:${d}`).join(',');
      const crUrl = `https://api.crossref.org/works?filter=${encodeURIComponent(filterParam)}&rows=100${mailto}`;
      try {
        const res = await fetchWithTimeout(crUrl, { signal }, METADATA_TIMEOUT_MS);
        if (res && res.ok) {
          const json = await res.json();
          const items = json?.message?.items || [];
          items.forEach(item => {
            const d = normalizeDoi(item?.DOI || '');
            if (!d || !unresolvedDoiMap.has(d)) return;
            const journal = cleanHtmlText(Array.isArray(item['container-title']) ? item['container-title'][0] : (item['container-title'] || ''));
            const volume = item.volume ? String(item.volume).trim() : '';
            const issue = item.issue ? String(item.issue).trim() : '';
            const pages = item.page ? String(item.page).trim() : '';
            const valObj = { valid: true, status: 'Crossref DOI', method: 'crossref_doi', hitCount: 1, cached: false };
            cacheSet(`scidraft:meta:doi:${d}`, { ...valObj, journal, volume, issue, pages });
            unresolvedDoiMap.get(d).forEach(idx => {
              const p = papers[idx];
              if (p) {
                if (!p.journal && journal) p.journal = journal;
                if (!p.volume && volume) p.volume = volume;
                if (!p.issue && issue) p.issue = issue;
                if (!p.pages && pages) p.pages = pages;
              }
              results[idx] = { ...valObj };
            });
            unresolvedDoiMap.delete(d);
          });
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    // OpenAlex batched fallback (filter=doi:A|B|C, up to 50 per call) for any remaining DOIs
    const stillUnresolved = Array.from(unresolvedDoiMap.keys());
    for (let i = 0; i < stillUnresolved.length; i += 50) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const chunk = stillUnresolved.slice(i, i + 50);
      const oaUrl = `https://api.openalex.org/works?filter=doi:${encodeURIComponent(chunk.join('|'))}&per-page=50${mailto}`;
      try {
        const res = await fetchWithTimeout(oaUrl, { signal }, METADATA_TIMEOUT_MS);
        if (res && res.ok) {
          const json = await res.json();
          const items = json?.results || [];
          items.forEach(item => {
            const d = normalizeDoi(item?.doi || '');
            if (!d || !unresolvedDoiMap.has(d)) return;
            const valObj = { valid: true, status: 'Crossref DOI', method: 'openalex_doi', hitCount: 1, cached: false };
            cacheSet(`scidraft:meta:doi:${d}`, valObj);
            unresolvedDoiMap.get(d).forEach(idx => {
              results[idx] = { ...valObj };
            });
            unresolvedDoiMap.delete(d);
          });
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    // Any DOI not confirmed by Crossref or OpenAlex stays Unverified (no regex-only fallback)
    unresolvedDoiMap.forEach((indices) => {
      indices.forEach(idx => {
        results[idx] = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
      });
    });
  }

  // 2. Records with neither PMID nor DOI: single batched PubMed ESearch on titles + ESummary title match
  if (noIdIndices.length > 0) {
    const titleEntries = noIdIndices
      .map(idx => ({ idx, paper: papers[idx], fp: canonicalTitleFingerprint(papers[idx]?.title || ''), qTitle: sanitizeTitleForLucene(papers[idx]?.title || '', 80) }))
      .filter(e => e.paper && e.qTitle.length >= 12);

    if (titleEntries.length > 0) {
      try {
        const combinedTerm = titleEntries.map(e => `"${e.qTitle}"[Title]`).join(' OR ');
        const esUrl = `/api/ncbi?endpoint=esearch&db=pubmed&term=${encodeURIComponent(combinedTerm)}&retmax=20`;
        const esRes = await fetchWithTimeout(esUrl, { signal }, METADATA_TIMEOUT_MS);
        if (esRes && esRes.ok) {
          const esJson = await esRes.json();
          const idList = esJson?.esearchresult?.idlist || [];
          if (idList.length > 0) {
            const sumUrl = `/api/ncbi?endpoint=esummary&db=pubmed&id=${encodeURIComponent(idList.slice(0, 200).join(','))}`;
            const sumRes = await fetchWithTimeout(sumUrl, { signal }, METADATA_TIMEOUT_MS);
            if (sumRes && sumRes.ok) {
              const sumJson = await sumRes.json();
              const resMap = sumJson?.result || {};
              const fpToRec = new Map();
              idList.forEach(pmid => {
                const rec = resMap[pmid];
                if (!rec || !rec.title) return;
                fpToRec.set(canonicalTitleFingerprint(rec.title), { pmid: String(pmid), rec });
              });
              titleEntries.forEach(e => {
                const match = fpToRec.get(e.fp);
                if (match) {
                  e.paper.pmid = match.pmid;
                  const artIds = Array.isArray(match.rec.articleids) ? match.rec.articleids : [];
                  const doiEntry = artIds.find(a => a && a.idtype === 'doi');
                  if (doiEntry && !e.paper.doi) e.paper.doi = normalizeDoi(doiEntry.value);
                  results[e.idx] = { valid: true, status: 'Title match', method: 'title_match', hitCount: 1, cached: false };
                }
              });
            }
          }
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    noIdIndices.forEach(idx => {
      if (!results[idx]) {
        results[idx] = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
      }
    });
  }

  return results;
}

export async function enrichBatchMetadataAndAbstracts(papers, signal) {
  const stats = {
    fieldsFilled: 0,
    biblioFieldsFilled: 0,
    abstractsFilled: 0,
    updatesFlagged: 0,
    retractedFlagged: 0,
    titleIdsResolved: 0,
    crossrefMissedDois: new Set()
  };
  if (!Array.isArray(papers) || papers.length === 0) return stats;

  await ensureAppConfigLoaded();
  const mailto = getPoliteMailtoParam();

  const applyBiblioMeta = (paper, meta) => {
    if (!paper || !meta) return;
    if ((!paper.journal || paper.journal.trim().length < 2) && meta.journal) {
      paper.journal = meta.journal;
      stats.biblioFieldsFilled++;
      stats.fieldsFilled++;
    }
    if (!paper.journalAbbrev && meta.journalAbbrev) {
      paper.journalAbbrev = meta.journalAbbrev;
      paper.journalAbbr = meta.journalAbbrev;
    }
    if (!paper.volume && meta.volume) {
      paper.volume = meta.volume;
      stats.biblioFieldsFilled++;
      stats.fieldsFilled++;
    }
    if (!paper.issue && meta.issue) {
      paper.issue = meta.issue;
      stats.biblioFieldsFilled++;
      stats.fieldsFilled++;
    }
    if (!paper.pages && meta.pages) {
      paper.pages = meta.pages;
      stats.biblioFieldsFilled++;
      stats.fieldsFilled++;
    }
  };

  const applyUpdateInfo = (paper, updateInfo) => {
    if (!paper || !updateInfo) return;
    paper._crUpdateChecked = true;
    if (updateInfo.isRetracted && !paper.isRetracted) {
      paper.isRetracted = true;
      paper.updateStatus = 'Retracted';
      stats.retractedFlagged++;
      stats.updatesFlagged++;
      stats.fieldsFilled++;
    } else if (updateInfo.updateStatus && !paper.updateStatus) {
      paper.updateStatus = updateInfo.updateStatus;
      stats.updatesFlagged++;
      stats.fieldsFilled++;
    }
    if (Array.isArray(updateInfo.updateNotices) && updateInfo.updateNotices.length) {
      const existingDois = new Set((paper.updateNotices || []).map(n => `${n.type}:${n.doi}`));
      const fresh = updateInfo.updateNotices.filter(n => !existingDois.has(`${n.type}:${n.doi}`));
      if (fresh.length) paper.updateNotices = [...(paper.updateNotices || []), ...fresh];
    }
  };

  // Pass 0: Crossref title search for records lacking both DOI and PMID (e.g. Google Scholar results)
  const noIdPapers = papers.filter(p => p && !normalizeDoi(p.doi || '') && !(p.pmid && String(p.pmid).trim()) && p.title && p.title.length >= 12);
  for (const p of noIdPapers.slice(0, 20)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const targetFp = canonicalTitleFingerprint(p.title);
    const cleanTitle = sanitizeTitleForLucene(p.title, 100);
    if (targetFp.length < 12 || !cleanTitle) continue;
    const crTitleUrl = `https://api.crossref.org/works?query.title=${encodeURIComponent(cleanTitle)}&rows=2&filter=${encodeURIComponent('type:journal-article')}${mailto}`;
    try {
      const res = await fetchWithTimeout(crTitleUrl, { signal }, METADATA_TIMEOUT_MS);
      if (!res || !res.ok) continue;
      const json = await res.json();
      const items = json?.message?.items || [];
      for (const item of items) {
        const candTitle = cleanHtmlText(Array.isArray(item.title) ? item.title[0] : (item.title || ''));
        const candFp = canonicalTitleFingerprint(candTitle);
        const isMatch = candFp && (candFp === targetFp || (targetFp.length >= 25 && candFp.length >= 25 && (candFp.includes(targetFp) || targetFp.includes(candFp))));
        const d = normalizeDoi(item?.DOI || '');
        if (isMatch && d) {
          p.doi = d;
          p._resolvedViaTitleMatch = true;
          stats.titleIdsResolved++;
          stats.fieldsFilled++;
          const journal = cleanHtmlText(Array.isArray(item['container-title']) ? item['container-title'][0] : (item['container-title'] || ''));
          const journalShort = cleanHtmlText(Array.isArray(item['short-container-title']) ? item['short-container-title'][0] : (item['short-container-title'] || ''));
          const meta = {
            journal,
            journalAbbrev: journalShort || journal,
            volume: item.volume ? String(item.volume).trim() : '',
            issue: item.issue ? String(item.issue).trim() : '',
            pages: item.page ? String(item.page).trim() : ''
          };
          const updateInfo = extractCrossrefUpdateStatus(item);
          applyBiblioMeta(p, meta);
          applyUpdateInfo(p, updateInfo);
          cacheSet(`scidraft:meta:doi:${d}`, {
            valid: true,
            status: 'Title match',
            method: 'crossref_title',
            hitCount: 1,
            ...meta,
            ...updateInfo,
            _crEnriched: true
          });
          break;
        }
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  // Pass A: Batched Crossref DOI metadata (journal/volume/issue/pages) + update-to / relation screening
  const crTargets = new Map();
  papers.forEach(p => {
    if (!p) return;
    const d = normalizeDoi(p.doi || '');
    if (!d) return;
    const missingBiblio = !p.journal || !p.volume || !p.issue || !p.pages;
    if (!missingBiblio && p._crUpdateChecked) return;

    const cached = cacheGet(`scidraft:meta:doi:${d}`);
    if (cached && cached._crEnriched) {
      applyBiblioMeta(p, cached);
      applyUpdateInfo(p, cached);
      return;
    }
    if (!crTargets.has(d)) crTargets.set(d, []);
    crTargets.get(d).push(p);
  });

  const crDois = Array.from(crTargets.keys());
  for (let i = 0; i < crDois.length; i += 50) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = crDois.slice(i, i + 50);
    const filterParam = chunk.map(d => `doi:${d}`).join(',');
    const crUrl = `https://api.crossref.org/works?filter=${encodeURIComponent(filterParam)}&rows=${chunk.length}${mailto}`;
    try {
      const res = await fetchWithTimeout(crUrl, { signal }, METADATA_TIMEOUT_MS);
      if (!res || !res.ok) continue;
      const json = await res.json();
      const items = json?.message?.items || [];
      const foundDois = new Set();
      items.forEach(item => {
        const d = normalizeDoi(item?.DOI || '');
        if (!d || !crTargets.has(d)) return;
        foundDois.add(d);
        const journal = cleanHtmlText(Array.isArray(item['container-title']) ? item['container-title'][0] : (item['container-title'] || ''));
        const journalShort = cleanHtmlText(Array.isArray(item['short-container-title']) ? item['short-container-title'][0] : (item['short-container-title'] || ''));
        const meta = {
          journal,
          journalAbbrev: journalShort || journal,
          volume: item.volume ? String(item.volume).trim() : '',
          issue: item.issue ? String(item.issue).trim() : '',
          pages: item.page ? String(item.page).trim() : ''
        };
        const updateInfo = extractCrossrefUpdateStatus(item);
        const existingCache = cacheGet(`scidraft:meta:doi:${d}`) || {};
        cacheSet(`scidraft:meta:doi:${d}`, {
          ...existingCache,
          valid: true,
          status: existingCache.status || 'Crossref DOI',
          method: existingCache.method || 'crossref_doi',
          hitCount: 1,
          ...meta,
          ...updateInfo,
          _crEnriched: true
        });
        crTargets.get(d).forEach(p => {
          applyBiblioMeta(p, meta);
          applyUpdateInfo(p, updateInfo);
        });
      });
      chunk.forEach(d => {
        if (!foundDois.has(d)) stats.crossrefMissedDois.add(d);
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  const needsAbstract = (p) => p && (!p.abstract || p.abstract.trim().length < 25 || /^no abstract/i.test(p.abstract.trim()));

  // Pass B: Batched OpenAlex abstract_inverted_index enrichment by DOI
  const oaTargets = new Map();
  papers.forEach(p => {
    if (!needsAbstract(p)) return;
    const d = normalizeDoi(p.doi || '');
    if (!d) return;
    if (!oaTargets.has(d)) oaTargets.set(d, []);
    oaTargets.get(d).push(p);
  });

  const oaDois = Array.from(oaTargets.keys());
  for (let i = 0; i < oaDois.length; i += 50) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = oaDois.slice(i, i + 50);
    const oaUrl = `https://api.openalex.org/works?filter=doi:${encodeURIComponent(chunk.join('|'))}&per-page=${chunk.length}${mailto}`;
    try {
      const res = await fetchWithTimeout(oaUrl, { signal }, METADATA_TIMEOUT_MS);
      if (!res || !res.ok) continue;
      const json = await res.json();
      const items = json?.results || [];
      items.forEach(item => {
        const d = normalizeDoi(item?.doi || '');
        if (!d || !oaTargets.has(d)) return;
        const abs = cleanHtmlText(reconstructOpenAlexAbstract(item.abstract_inverted_index));
        const bib = item.biblio || {};
        const oaMeta = {
          journal: cleanHtmlText(item.primary_location?.source?.display_name || item.host_venue?.name || ''),
          volume: bib.volume ? String(bib.volume).trim() : '',
          issue: bib.issue ? String(bib.issue).trim() : '',
          pages: (bib.first_page && bib.last_page) ? `${bib.first_page}-${bib.last_page}` : (bib.first_page ? String(bib.first_page) : '')
        };
        const pmid = item.ids?.pmid ? item.ids.pmid.replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '').replace(/\//g, '') : '';
        oaTargets.get(d).forEach(p => {
          if (abs && needsAbstract(p)) {
            p.abstract = abs;
            stats.abstractsFilled++;
            stats.fieldsFilled++;
          }
          if (!p.pmid && pmid) {
            p.pmid = pmid;
            stats.fieldsFilled++;
          }
          if (!p.isOpenAccess && item.open_access?.is_oa) {
            p.isOpenAccess = true;
            if (!p.openAccessPdfUrl && item.open_access?.oa_url) p.openAccessPdfUrl = item.open_access.oa_url;
          }
          applyBiblioMeta(p, oaMeta);
        });
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  // Pass C: Batched Europe PMC fallback for remaining papers missing abstracts (by PMID or DOI)
  const epmcRemaining = papers.filter(p => needsAbstract(p) && ((p.pmid && String(p.pmid).trim()) || normalizeDoi(p.doi || '')));
  for (let i = 0; i < epmcRemaining.length; i += 25) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = epmcRemaining.slice(i, i + 25);
    const clauses = chunk.map(p => {
      const pmid = p.pmid ? String(p.pmid).trim() : '';
      if (pmid) return `EXT_ID:${pmid}`;
      const d = normalizeDoi(p.doi || '');
      return d ? `DOI:"${d}"` : '';
    }).filter(Boolean);
    if (!clauses.length) continue;

    const epmcUrl = `${EPMC}?query=${encodeURIComponent(clauses.join(' OR '))}&format=json&pageSize=${chunk.length}&resultType=core`;
    try {
      const res = await fetchWithTimeout(epmcUrl, { signal }, METADATA_TIMEOUT_MS);
      if (!res || !res.ok) continue;
      const json = await res.json();
      const parsed = parsePapers(json?.resultList?.result || []);
      const byPmid = new Map();
      const byDoi = new Map();
      parsed.forEach(rec => {
        if (rec.pmid) byPmid.set(String(rec.pmid).trim(), rec);
        if (rec.doi) byDoi.set(normalizeDoi(rec.doi), rec);
      });
      chunk.forEach(p => {
        const match = (p.pmid && byPmid.get(String(p.pmid).trim())) || (p.doi && byDoi.get(normalizeDoi(p.doi)));
        if (!match) return;
        if (match.abstract && needsAbstract(p)) {
          p.abstract = cleanHtmlText(match.abstract);
          stats.abstractsFilled++;
          stats.fieldsFilled++;
        }
        if (!p.pmcid && match.pmcid) {
          p.pmcid = match.pmcid;
          stats.fieldsFilled++;
        }
        applyBiblioMeta(p, match);
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  console.log('[SciDraft Enrichment]', stats);
  return stats;
}

export async function validateRef(paper, signal, queue = null, maxRetries = 3){
  const cacheKey = getValidationCacheKey(paper);
  if(VALIDATION_CACHE.has(cacheKey)){
    return { ...VALIDATION_CACHE.get(cacheKey), cached: true };
  }

  const activeSources = (Array.isArray(STATE.selectedSources) && STATE.selectedSources.length > 0)
    ? STATE.selectedSources
    : ['epmc', 's2', 'crossref', 'openalex'];
  const preferS2First = (activeSources.length === 1 && activeSources[0] === 's2')
    || (paper.source === 's2' && !paper.pmid && activeSources.includes('s2') && !activeSources.includes('epmc'));
  const cleanDoi = (paper.doi || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
  const cleanPmid = paper.pmid ? String(paper.pmid).trim() : '';
  const hasValidDoiFormat = Boolean(cleanDoi && /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/i.test(cleanDoi));

  // Acceptance rule: No record without PMID or valid DOI may ever be labelled "Verified"
  if(!cleanPmid && !hasValidDoiFormat){
    const result = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
    VALIDATION_CACHE.set(cacheKey, result);
    return result;
  }

  // If circuit breaker flagged format-only validation, bypass full external queries
  if(queue && queue.formatOnly){
    if(cleanDoi){
      queue.reportStatus('Validating with Crossref (Format-Only)...', { paper, endpoint: 'crossref' });
      const crRes = await validateViaCrossref();
      if(crRes) return crRes;
    }
    const result = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
    VALIDATION_CACHE.set(cacheKey, result);
    return result;
  }

  // Helper for Semantic Scholar validation
  const validateViaS2 = async () => {
    if(!cleanPmid && !hasValidDoiFormat) return null;
    const s2Target = paper.s2PaperId || (cleanDoi ? `DOI:${cleanDoi}` : null);
    if(!s2Target) return null;
    const s2Endpoints = [
      `/api/s2?paperId=${encodeURIComponent(s2Target)}&fields=paperId,title`,
      `${S2_API_BASE}/paper/${encodeURIComponent(s2Target)}?fields=paperId,title`
    ];
    for(const s2Url of s2Endpoints){
      try {
        const s2Headers = S2_API_KEY ? { 'x-api-key': S2_API_KEY } : {};
        const fetchFn = queue ? (u, opts) => queue.fetchWithRateLimit('s2', u, opts) : (u, opts) => fetchWithTimeout(u, opts, METADATA_TIMEOUT_MS);
        const s2Res = await fetchFn(s2Url, { headers: s2Headers, signal });
        if(s2Res && s2Res.ok){
          const result = { valid: true, status: cleanPmid ? 'PMID (source)' : 'Crossref DOI', hitCount: 1, cached: false };
          VALIDATION_CACHE.set(cacheKey, result);
          return result;
        }
        if(s2Res && s2Res.status === 404 && s2Url.startsWith('/api')) continue;
        if(s2Res && s2Res.status === 429){
          if(queue){
            queue.consecutive429.s2 = (queue.consecutive429.s2 || 0) + 1;
            if(queue.consecutive429.s2 >= 2){
              queue.tripCircuitBreaker('s2');
            }
          }
          return { valid: false, status: 'Rate Limited', hitCount: 0, cached: false };
        }
      } catch(e){
        if(e.name === 'AbortError') throw e;
      }
    }
    return null;
  };

  // Helper for Europe PMC validation
  const validateViaEPMC = async () => {
    let q;
    if(cleanPmid){
      q = `EXT_ID:${cleanPmid} AND SRC:MED`;
    } else if(cleanDoi){
      q = `DOI:"${cleanDoi.replace(/["\\]/g, '')}"`;
    } else {
      return null;
    }
    const url = `${EPMC}?query=${encodeURIComponent(q)}&format=json&pageSize=1`;

    try {
      if(signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const fetchFn = queue ? (u, opts) => queue.fetchWithRateLimit('epmc', u, opts) : (u, opts) => fetchWithTimeout(u, opts, METADATA_TIMEOUT_MS);
      const res = await fetchFn(url, { signal });
      if(!res || !res.ok){
        if(res && res.status === 429){
          if(queue){
            queue.consecutive429.epmc = (queue.consecutive429.epmc || 0) + 1;
            if(queue.consecutive429.epmc >= 2){
              queue.tripCircuitBreaker('epmc');
            }
          }
          return { valid: false, status: 'Rate Limited', hitCount: 0, cached: false };
        }
        return null;
      }
      const json = await res.json();
      const found = (json.hitCount || 0) > 0;
      if(found){
        const result = { valid: true, status: cleanPmid ? 'PMID (source)' : 'Crossref DOI', hitCount: json.hitCount || 0, cached: false };
        VALIDATION_CACHE.set(cacheKey, result);
        return result;
      }
    } catch(err) {
      if(err.name === 'AbortError') throw err;
    }
    return null;
  };

  // Helper for Crossref Direct DOI validation
  const validateViaCrossref = async () => {
    if(!cleanDoi) return null;
    try {
      const crUrl = `https://api.crossref.org/works/${encodeURIComponent(cleanDoi)}`;
      const fetchFn = queue ? (u, opts) => queue.fetchWithRateLimit('crossref', u, opts) : (u, opts) => fetchWithTimeout(u, opts, METADATA_TIMEOUT_MS);
      const crRes = await fetchFn(crUrl, { signal });
      if(crRes && crRes.ok){
        const result = { valid: true, status: 'Crossref DOI', hitCount: 1, cached: false };
        VALIDATION_CACHE.set(cacheKey, result);
        return result;
      }
    } catch(e){
      if(e.name === 'AbortError') throw e;
    }
    return null;
  };

  const s2Open = queue ? queue.isCircuitOpen('s2') : false;
  const epmcOpen = queue ? queue.isCircuitOpen('epmc') : false;

  if(preferS2First){
    if(!s2Open){
      queue?.reportStatus('Validating with Semantic Scholar...', { paper, endpoint: 's2' });
      let r = await validateViaS2();
      if(r) return r;
    }
    if(!epmcOpen){
      queue?.reportStatus('Validating with Europe PMC...', { paper, endpoint: 'epmc' });
      let r = await validateViaEPMC();
      if(r) return r;
    }
    queue?.reportStatus('Validating with Crossref...', { paper, endpoint: 'crossref' });
    let r = await validateViaCrossref();
    if(r) return r;
  } else {
    if(!epmcOpen){
      queue?.reportStatus('Validating with Europe PMC...', { paper, endpoint: 'epmc' });
      let r = await validateViaEPMC();
      if(r) return r;
    }
    if(!s2Open){
      queue?.reportStatus('Validating with Semantic Scholar...', { paper, endpoint: 's2' });
      let r = await validateViaS2();
      if(r) return r;
    }
    queue?.reportStatus('Validating with Crossref...', { paper, endpoint: 'crossref' });
    let r = await validateViaCrossref();
    if(r) return r;
  }

  const result = { valid: false, status: 'Unverified', hitCount: 0, cached: false };
  VALIDATION_CACHE.set(cacheKey, result);
  return result;
}

