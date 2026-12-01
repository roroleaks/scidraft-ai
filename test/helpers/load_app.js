const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../..');

function makeElement(id, tag = 'div') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => {
        if (force === true) { classes.add(c); return true; }
        if (force === false) { classes.delete(c); return false; }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c); return true;
      },
      contains: c => classes.has(c),
      toString: () => [...classes].join(' ')
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: k => attrs.delete(k),
    hasAttribute: k => attrs.has(k),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      if (!listeners.has(ev)) return;
      listeners.set(ev, listeners.get(ev).filter(f => f !== fn));
    },
    dispatchEvent: ev => {
      const list = listeners.get(ev?.type) || [];
      list.forEach(fn => fn(ev));
      return true;
    },
    focus: () => {},
    blur: () => {},
    click: () => {
      const list = listeners.get('click') || [];
      list.forEach(fn => fn({ type: 'click', target: el, currentTarget: el, preventDefault: () => {} }));
    },
    scrollIntoView: () => {},
    appendChild: child => { el.children.push(child); child.parentNode = el; return child; },
    removeChild: child => { el.children = el.children.filter(c => c !== child); return child; },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  };
  return el;
}

function makeStorage() {
  const store = new Map();
  return {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
    key: i => Array.from(store.keys())[i] || null,
    get length() { return store.size; }
  };
}

let cachedMods = null;

async function loadAllModules() {
  if (cachedMods) return cachedMods;
  const queryMod = require(path.join(ROOT, 'lib/query.js'));
  const glMod = require(path.join(ROOT, 'lib/guidelines.js'));
  const fontsMod = require(path.join(ROOT, 'lib/pdf_fonts.js'));
  globalThis.SciDraftQuery = queryMod;
  globalThis.SciDraftGuidelines = glMod;
  globalThis.SciDraftPdfFonts = fontsMod;
  if (globalThis.window) {
    globalThis.window.SciDraftQuery = queryMod;
    globalThis.window.SciDraftGuidelines = glMod;
    globalThis.window.SciDraftPdfFonts = fontsMod;
  }

  const synPath = path.join(ROOT, 'lib/synonym-packs.json');
  if (fs.existsSync(synPath) && typeof queryMod.setSynonymPackData === 'function') {
    queryMod.setSynonymPackData(JSON.parse(fs.readFileSync(synPath, 'utf8')));
  }
  const glPath = path.join(ROOT, 'lib/guideline_bodies.json');
  if (fs.existsSync(glPath) && typeof glMod.setRegistryData === 'function') {
    glMod.setRegistryData(JSON.parse(fs.readFileSync(glPath, 'utf8')));
  }

  const urls = [
    'lib/state.js',
    'lib/parse/text.js',
    'lib/parse/authors.js',
    'lib/parse/papers.js',
    'lib/score.js',
    'lib/cite.js',
    'lib/search/fetchers.js',
    'lib/generate.js',
    'lib/export/word.js',
    'lib/export/pdf.js',
    'lib/app.js'
  ].map(rel => pathToFileURL(path.join(ROOT, rel)).href);

  const [state, text, authors, papers, score, cite, fetchers, generate, word, pdf, app] =
    await Promise.all(urls.map(u => import(u)));

  cachedMods = { state, text, authors, papers, score, cite, fetchers, generate, word, pdf, app, queryMod, glMod, fontsMod };
  return cachedMods;
}

async function loadAppSandbox(opts = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  // Seed commonly referenced IDs
  [
    'topic-input', 'step-1', 'step-2', 'step-3', 'step-4',
    'step1-alert', 'step1-explainer', 'step2-error', 'step2-status',
    'step2-progress-fill', 'step2-progress-text', 'step2-stage-timings',
    'step3-meta', 'step3-alert', 'step3-filter-tabs', 'step3-source-chips',
    'step3-scholar-link', 'step3-guidelines-panel', 'step3-prisma-banner',
    'step3-screening-drawer', 'papers-container', 'step4-alert', 'step4-tabs',
    'paper-preview', 'references-list', 'relevance-panel', 'review-panel',
    'adv-query-preview', 'adv-query-pubmed', 'adv-query-epmc',
    'adv-query-openalex', 'adv-query-s2', 'search-strategy-box',
    'citation-style-select', 'article-type-select', 'sticky-more-menu',
    'eval-modal', 'eval-modal-body', 'medline-only-toggle', 'oa-only-toggle'
  ].forEach(id => getEl(id));

  const mockDocument = {
    body: makeElement('body', 'BODY'),
    documentElement: makeElement('html', 'HTML'),
    activeElement: null,
    getElementById: id => getEl(id),
    querySelector: sel => {
      if (sel && sel.startsWith('#')) return getEl(sel.slice(1));
      return null;
    },
    querySelectorAll: opts.querySelectorAll || (() => []),
    createElement: tag => makeElement('created-' + Math.random().toString(36).slice(2, 7), tag),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const localStorage = opts.localStorage || makeStorage();
  const sessionStorage = opts.sessionStorage || makeStorage();

  const mockWindow = {
    location: { protocol: 'http:', host: 'localhost:3000', origin: 'http://localhost:3000', pathname: '/' },
    localStorage,
    sessionStorage,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    scrollTo: () => {},
    open: () => null,
    jspdf: opts.jspdf || undefined,
    docx: opts.docx || undefined
  };

  globalThis.document = mockDocument;
  globalThis.window = mockWindow;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.navigator = { userAgent: 'node-test', clipboard: { writeText: async () => {} } };
  globalThis.fetch = opts.mockFetch || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' }));

  if (typeof globalThis.DOMParser === 'undefined') {
    globalThis.DOMParser = class {
      parseFromString() {
        return { querySelectorAll: () => [], querySelector: () => null };
      }
    };
  }

  const mods = await loadAllModules();

  // Reset shared STATE and caches cleanly for this test
  mods.fetchers.VALIDATION_CACHE.clear();
  if (typeof mods.state.clearCaches === 'function') mods.state.clearCaches();
  mods.state.setState({
    topic: '',
    yearRange: 5,
    paperCount: 15,
    step: 1,
    papers: [],
    allScreenedPapers: [],
    excludedPapers: [],
    guidelines: [],
    paper: null,
    selectedSources: ['pubmed', 'epmc'],
    sourceStatus: {},
    stageTimings: {},
    citationStyle: 'vancouver',
    articleType: 'commentary',
    isRunning: false,
    activePapers: null,
    customQueries: {},
    medlineOnly: false,
    oaOnly: false,
    sortBy: 'relevance',
    filterMode: 'all',
    removedHistory: []
  });

  if (typeof mods.state.resetAppConfig === 'function') mods.state.resetAppConfig();

  // Re-expose window bindings
  Object.assign(mockWindow, mods.text, mods.authors, mods.papers, mods.score, mods.cite, mods.fetchers, mods.generate, mods.word, mods.pdf, mods.app);

  const ctx = Object.assign(
    {},
    mockWindow,
    mods.state,
    mods.text,
    mods.authors,
    mods.papers,
    mods.score,
    mods.cite,
    mods.fetchers,
    mods.generate,
    mods.word,
    mods.pdf,
    mods.app,
    {
      SciDraftQuery: mods.queryMod,
      SciDraftGuidelines: mods.glMod,
      SciDraftPdfFonts: mods.fontsMod
    }
  );

  return {
    ctx,
    mods,
    elements,
    getEl,
    getState: () => mods.state.STATE,
    setState: mods.state.setState,
    setFetch: fn => { globalThis.fetch = fn; },
    html: fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  };
}

module.exports = { loadAppSandbox, loadAllModules, makeElement, ROOT };
