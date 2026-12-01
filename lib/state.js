// Shared client runtime state & network/cache helpers
export const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
export const S2_API_BASE = 'https://api.semanticscholar.org/graph/v1';
export const S2_API_KEY = '';

export let STATE = {
  topic: '',
  papers: [],
  validations: [],
  relevance: [],
  relevanceDetails: [],
  paper: null,
  activePapers: null,
  yearRange: 5,
  pageSize: 30,
  duplicatesRemoved: 0,
  selectedSources: ['pubmed', 'epmc'],
  sourceCounts: { pubmed: 0, epmc: 0, s2: 0, crossref: 0, openalex: 0, scholar: 0, merged: 0 },
  rawSourceCounts: null,
  failedEngines: [],
  retractedExcludedCount: 0,
  retractedRecords: [],
  guidelineRecords: [],
  reportingStandards: [],
  sourceStatuses: {},
  timings: null,
  queryPlan: null,
  queryFilters: { pubTypes: [], humanOnly: false, medlineOnly: false, includeProceedings: false },
  enrichmentStats: null,
  customQueries: {},
  citationStyle: 'vancouver',
  articleType: 'commentary',
  step3Filter: 'all',
  prismaCounts: null
};

export function setState(next) {
  if (next && typeof next === 'object') {
    Object.assign(STATE, next);
  }
  if (typeof window !== 'undefined') window.STATE = STATE;
  return STATE;
}

export const SEARCH_TIMEOUT_MS = 15000;
export const METADATA_TIMEOUT_MS = 8000;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MEMORY_CACHE = new Map();
export const APP_CONFIG = { contactEmail: '', scholarConfigured: false, s2Configured: null, llmConfigured: false, llmProvider: '' };
let _appConfigPromise = null;

export function resetAppConfig() {
  _appConfigPromise = null;
  APP_CONFIG.contactEmail = '';
  APP_CONFIG.scholarConfigured = false;
  APP_CONFIG.s2Configured = null;
  APP_CONFIG.llmConfigured = false;
  APP_CONFIG.llmProvider = '';
}

export async function ensureAppConfigLoaded(forceRefresh = false) {
  if (_appConfigPromise && !forceRefresh) return _appConfigPromise;
  _appConfigPromise = (async () => {
    try {
      if (typeof fetch !== 'function') return APP_CONFIG;
      const res = await fetchWithTimeout('/api/config', {}, 5000);
      if (res && res.ok) {
        const data = await res.json();
        APP_CONFIG.contactEmail = (data && data.contactEmail) ? String(data.contactEmail).trim() : '';
        APP_CONFIG.scholarConfigured = Boolean(data && data.scholarConfigured);
        if (data && 's2Configured' in data) {
          APP_CONFIG.s2Configured = Boolean(data.s2Configured);
        }
        APP_CONFIG.llmConfigured = Boolean(data && data.llmConfigured);
        APP_CONFIG.llmProvider = (data && data.llmProvider) ? String(data.llmProvider).trim() : '';
      }
    } catch (_) {
    } finally {
      if (typeof window !== 'undefined' && typeof window.applyScholarAvailabilityUI === 'function') {
        window.applyScholarAvailabilityUI();
      }
    }
    return APP_CONFIG;
  })();
  return _appConfigPromise;
}

export function getPoliteMailtoParam() {
  return APP_CONFIG.contactEmail ? `&mailto=${encodeURIComponent(APP_CONFIG.contactEmail)}` : '';
}

export function cacheGet(key) {
  const now = Date.now();
  const mem = MEMORY_CACHE.get(key);
  if (mem && (now - mem.ts) < CACHE_TTL_MS) return mem.data;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (now - parsed.ts) < CACHE_TTL_MS) {
          MEMORY_CACHE.set(key, parsed);
          return parsed.data;
        }
        sessionStorage.removeItem(key);
      }
    }
  } catch (_) {}
  return null;
}

export function cacheSet(key, data) {
  const entry = { ts: Date.now(), data };
  MEMORY_CACHE.set(key, entry);
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      sessionStorage.setItem(key, JSON.stringify(entry));
    }
  } catch (_) {}
}

export function clearCaches() {
  MEMORY_CACHE.clear();
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage && typeof sessionStorage.clear === 'function') {
      sessionStorage.clear();
    }
  } catch (_) {}
}

export async function fetchWithTimeout(url, opts = {}, ms = SEARCH_TIMEOUT_MS) {
  if (typeof window !== 'undefined' && typeof window.__testTimeoutOverride === 'function') {
    ms = window.__testTimeoutOverride(ms);
  }
  const userSignal = opts && opts.signal ? opts.signal : null;
  if (userSignal && userSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  let timeoutSignal = null;
  let timerId = null;
  let localController = null;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && typeof AbortSignal.any === 'function') {
    timeoutSignal = AbortSignal.timeout(ms);
  } else if (typeof AbortController !== 'undefined') {
    localController = new AbortController();
    timerId = setTimeout(() => {
      try {
        localController.abort(new DOMException('Request timed out', 'TimeoutError'));
      } catch (_) {
        localController.abort();
      }
    }, ms);
    if (userSignal && typeof userSignal.addEventListener === 'function') {
      userSignal.addEventListener('abort', () => localController.abort(userSignal.reason), { once: true });
    }
  }

  let combinedSignal = userSignal;
  if (timeoutSignal && userSignal && typeof AbortSignal.any === 'function') {
    combinedSignal = AbortSignal.any([userSignal, timeoutSignal]);
  } else if (timeoutSignal) {
    combinedSignal = timeoutSignal;
  } else if (localController) {
    combinedSignal = localController.signal;
  }

  try {
    return await fetch(url, { ...opts, signal: combinedSignal });
  } catch (err) {
    if (timeoutSignal && timeoutSignal.aborted && !(userSignal && userSignal.aborted)) {
      const te = new DOMException(`Request timed out after ${ms}ms`, 'TimeoutError');
      throw te;
    }
    throw err;
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException('Aborted', 'AbortError'));
    }
    const id = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}
