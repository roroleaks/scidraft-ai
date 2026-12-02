// Main UI & Pipeline Controller (ES module)
import { STATE, setState, APP_CONFIG, ensureAppConfigLoaded, cacheGet, cacheSet, S2_API_KEY } from './state.js';
import { esc, cap, lc, cleanHtmlText, normalizeDoi, escapeLuceneQuery } from './parse/text.js';
import { parseAuthorsList } from './parse/authors.js';
import { deduplicatePapers, balanceAndCapRatio, getActiveDatabasesLabel, formatSourceCountsSummary } from './parse/papers.js';
import { scoreHeuristicRelevance, classifyStudyDesign, getCEBMTier } from './score.js';
import { formatVancouver, formatAPA, formatHarvard, formatInTextCitation, formatPaperReferences, repositionVancouverCitations, repositionAuthorDateCitations, computeAuthorYearSuffixes, getSectionHeadings } from './cite.js';
import { fetchPapers, fetchGuidelines, getGoogleScholarSearchUrl, enrichPapersMetadata, batchFetchPubmedMetadata, enrichBatchMetadataAndAbstracts, validatePapersBatch, getFullTextInfo, getManualVerificationWarnings, getValBadgeHTML } from './search/fetchers.js';
import { getDefaultArticleType, setArticleType, PaperGenerator, PaperReviewEngine, describeLLMError } from './generate.js';
import { exportPaperWord } from './export/word.js';
import { installIconReplacer } from './icons.js';
import { exportPaperPDF, exportReferencesPDF } from './export/pdf.js';

let currentAbortController = null;
function applyScholarAvailabilityUI() {
  const configured = Boolean(APP_CONFIG && APP_CONFIG.scholarConfigured);
  const wrap = document.getElementById('source-opt-scholar');
  const cb = document.getElementById('checkbox-source-scholar');
  const statusEl = document.getElementById('scholar-source-status');
  const subEl = document.getElementById('scholar-source-subtitle');

  if (cb) cb.disabled = !configured;
  if (wrap) {
    wrap.style.cursor = configured ? 'pointer' : 'not-allowed';
    wrap.style.opacity = configured ? '1' : '.68';
    if (!configured) {
      wrap.style.background = '#f8fafc';
      wrap.title = 'Google Scholar SERP provider (SERPAPI_KEY) is not configured';
    } else {
      wrap.title = 'Licensed SerpAPI Google Scholar search (1 call per run, cached 24h)';
    }
  }
  if (statusEl) {
    if (configured) {
      statusEl.textContent = 'SerpAPI Ready';
      statusEl.style.background = '#ecfdf5';
      statusEl.style.color = '#047857';
    } else {
      statusEl.textContent = 'Not configured';
      statusEl.style.background = '#e2e8f0';
      statusEl.style.color = '#475569';
    }
  }
  if (subEl) {
    subEl.textContent = configured ? 'Licensed SERP API (num=20, 24h cache)' : 'Requires server SERPAPI_KEY';
  }
  if (!configured && Array.isArray(STATE.selectedSources) && STATE.selectedSources.includes('scholar')) {
    STATE.selectedSources = STATE.selectedSources.filter(s => s !== 'scholar');
    if (cb) cb.checked = false;
    updateSourceOptionsUI();
  }

  // Semantic Scholar (S2_API_KEY) availability
  const s2Known = APP_CONFIG && APP_CONFIG.s2Configured !== null && APP_CONFIG.s2Configured !== undefined;
  const s2Ok = !s2Known || Boolean(APP_CONFIG.s2Configured);
  const s2Wrap = document.getElementById('source-opt-s2');
  const s2Cb = document.getElementById('checkbox-source-s2');
  const s2Status = document.getElementById('s2-source-status');
  const s2Sub = document.getElementById('s2-source-subtitle');
  if (s2Cb) s2Cb.disabled = !s2Ok;
  if (s2Wrap) {
    s2Wrap.style.cursor = s2Ok ? 'pointer' : 'not-allowed';
    s2Wrap.style.opacity = s2Ok ? '1' : '.68';
    s2Wrap.title = s2Ok ? 'Semantic Scholar Academic Research Graph' : 'Semantic Scholar skipped: S2_API_KEY is not configured on the server';
  }
  if (s2Status) {
    if (!s2Known) {
      s2Status.textContent = 'Optional';
    } else if (s2Ok) {
      s2Status.textContent = 'API Key Ready';
      s2Status.style.background = '#ecfdf5';
      s2Status.style.color = '#047857';
    } else {
      s2Status.textContent = 'Skipped (no key)';
      s2Status.style.background = '#e2e8f0';
      s2Status.style.color = '#475569';
    }
  }
  if (s2Sub) {
    s2Sub.textContent = s2Ok ? 'Allen AI Academic Research Graph' : 'Skipped — requires server S2_API_KEY';
  }
  if (!s2Ok && Array.isArray(STATE.selectedSources) && STATE.selectedSources.includes('s2')) {
    STATE.selectedSources = STATE.selectedSources.filter(s => s !== 's2');
    if (s2Cb) s2Cb.checked = false;
    updateSourceOptionsUI();
  }
}

function toggleSearchSource(src, labelEl, evt){
  if (src === 'scholar' && (!APP_CONFIG || !APP_CONFIG.scholarConfigured)) {
    if (evt && evt.preventDefault) evt.preventDefault();
    applyScholarAvailabilityUI();
    return;
  }
  if (src === 's2' && APP_CONFIG && APP_CONFIG.s2Configured === false) {
    if (evt && evt.preventDefault) evt.preventDefault();
    applyScholarAvailabilityUI();
    return;
  }
  if (evt) {
    if (evt.target && evt.target.tagName === 'INPUT') {
      // allow default checkbox toggle
    } else {
      const cb = labelEl.querySelector('input[type="checkbox"]');
      if (cb && !cb.disabled) cb.checked = !cb.checked;
    }
  }
  const checkedBoxes = Array.from(document.querySelectorAll('input[name="searchengine"]:checked'))
    .filter(cb => !cb.disabled)
    .map(cb => cb.value);
  if (checkedBoxes.length === 0) {
    const cb = labelEl.querySelector('input[type="checkbox"]');
    if (cb && !cb.disabled) cb.checked = true;
    STATE.selectedSources = [src];
  } else {
    STATE.selectedSources = checkedBoxes;
  }
  updateSourceOptionsUI();
}

function selectAllSearchSources(all = true){
  const availableAll = APP_CONFIG && APP_CONFIG.scholarConfigured
    ? ['pubmed', 'epmc', 's2', 'crossref', 'openalex', 'scholar']
    : ['pubmed', 'epmc', 's2', 'crossref', 'openalex'];
  if (all) {
    STATE.selectedSources = [...availableAll];
  } else {
    STATE.selectedSources = ['pubmed', 'epmc'];
  }
  const allSources = ['pubmed', 'epmc', 's2', 'crossref', 'openalex', 'scholar'];
  allSources.forEach(s => {
    const el = document.getElementById(`source-opt-${s}`);
    const isSelected = STATE.selectedSources.includes(s);
    if (el) {
      el.classList.toggle('selected', isSelected);
      el.style.background = isSelected ? '#f0fdfa' : (s === 'scholar' && !APP_CONFIG?.scholarConfigured ? '#f8fafc' : '#fff');
      el.style.borderColor = isSelected ? 'var(--accent)' : 'var(--border)';
      const cb = el.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = isSelected;
    }
  });
  updateSourceOptionsUI();
}

function updateSourceOptionsUI(){
  const allSources = ['pubmed', 'epmc', 's2', 'crossref', 'openalex', 'scholar'];
  const availableCount = (APP_CONFIG && APP_CONFIG.scholarConfigured) ? 6 : 5;
  const names = {
    pubmed: 'PubMed',
    epmc: 'Europe PMC',
    s2: 'Semantic Scholar',
    crossref: 'Crossref',
    openalex: 'OpenAlex',
    scholar: 'Google Scholar'
  };
  allSources.forEach(s => {
    const el = document.getElementById(`source-opt-${s}`);
    const isSelected = STATE.selectedSources.includes(s);
    if (el) {
      el.classList.toggle('selected', isSelected);
      el.style.background = isSelected ? '#f0fdfa' : (s === 'scholar' && !APP_CONFIG?.scholarConfigured ? '#f8fafc' : '#fff');
      el.style.borderColor = isSelected ? 'var(--accent)' : 'var(--border)';
      const cb = el.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = isSelected;
    }
  });

  const badge = document.getElementById('source-selection-badge');
  if (badge) {
    const n = STATE.selectedSources.length;
    const listStr = STATE.selectedSources.map(s => names[s] || s).join(' + ');
    badge.textContent = `✔ ${n} of ${availableCount} Databases Active: ${listStr}`;
  }
}

function renderSourceStatusChips(statuses = STATE.sourceStatuses, isSearching = false) {
  const labels = {
    pubmed: 'PubMed',
    epmc: 'Europe PMC',
    s2: 'Semantic Scholar',
    crossref: 'Crossref',
    openalex: 'OpenAlex',
    scholar: 'Google Scholar'
  };
  const active = (Array.isArray(STATE.selectedSources) && STATE.selectedSources.length > 0)
    ? STATE.selectedSources
    : ['pubmed', 'epmc'];

  const chipsHtml = active.map(k => {
    const st = (statuses && statuses[k]) || { state: 'searching', count: 0, label: 'searching' };
    let bg = '#f1f5f9', color = '#475569', border = '#cbd5e1', icon = '⏳';
    if (st.state === 'done') {
      bg = '#ecfdf5'; color = '#047857'; border = '#a7f3d0'; icon = '✔';
    } else if (st.state === 'timed_out' || st.state === 'rate_limited') {
      bg = '#fef3c7'; color = '#92400e'; border = '#fde68a'; icon = '⏱';
    } else if (st.state === 'failed') {
      bg = '#fef2f2'; color = '#b91c1c'; border = '#fecaca'; icon = '✕';
    }
    return `<span style="display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:16px;font-size:.78rem;font-weight:600;background:${bg};color:${color};border:1px solid ${border}">${icon} ${esc(labels[k] || k)}: ${esc(st.label)}</span>`;
  }).join('');

  const cancelHtml = isSearching
    ? `<button type="button" class="alert-btn alert-btn-secondary" id="step3-cancel-btn" onclick="cancelPipeline()" style="margin-left:auto;padding:4px 12px;font-size:.78rem">⏹ Cancel Remaining</button>`
    : '';

  const el2 = document.getElementById('step2-source-chips');
  if (el2) el2.innerHTML = chipsHtml;
  const el3 = document.getElementById('step3-source-chips');
  if (el3) el3.innerHTML = chipsHtml + cancelHtml;
}

function getUpdateStatusBadgeHTML(paper) {
  if (!paper) return '';
  if (paper.isRetracted) {
    return '<span class="badge" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:.7rem;font-weight:700" title="Retracted publication notice detected via Crossref/PubMed">🚫 Retracted</span>';
  }
  const badges = [];
  if (paper.updateStatus) {
    badges.push(`<span class="badge" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;font-size:.7rem;font-weight:700" title="Crossref update/correction notice">${esc('⚠️ ' + paper.updateStatus)}</span>`);
  }
  const isGl = paper.isGuideline || classifyStudyDesign(paper).name === 'Guideline / Consensus';
  if (isGl) {
    const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
    const cur = paper.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(paper) : null);
    if (cur) {
      if (cur.isSuperseded) {
        badges.push('<span class="badge" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:.7rem;font-weight:700" title="This guideline appears superseded or replaced">🚫 Superseded Guideline</span>');
      } else if (cur.isOutdated) {
        badges.push(`<span class="badge" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;font-size:.7rem;font-weight:700" title="Published more than 5 years ago — verify current validity">${esc('⚠️ ' + cur.status)}</span>`);
      } else {
        badges.push(`<span class="badge" style="background:#f5f3ff;color:#6d28d9;border:1px solid #ddd6fe;font-size:.7rem;font-weight:700" title="Published within the past 5 years">${esc('✔ ' + cur.status)}</span>`);
      }
    }
  }
  return badges.join(' ');
}

function getSourceBadgeHTML(paper){
  if(paper.badge === 'cross-verified' || paper.source === 'multi' || paper.source === 'both' || (paper.sources && paper.sources.length > 1)){
    const names = (paper.sources || []).map(s => {
      if(s === 'pubmed' || s === 'PubMed') return 'PubMed';
      if(s === 'epmc' || s === 'Europe PMC') return 'Europe PMC';
      if(s === 's2' || s === 'Semantic Scholar') return 'Semantic Scholar';
      if(s === 'crossref' || s === 'Crossref') return 'Crossref';
      if(s === 'openalex' || s === 'OpenAlex') return 'OpenAlex';
      if(s === 'scholar' || s === 'Google Scholar') return 'Google Scholar';
      return s;
    });
    return `<span class="source-badge source-both" title="Cross-verified across multiple databases: ${names.join(', ')}">🌐 Cross-Verified (${names.join(' + ')})</span>`;
  }
  if(paper.source === 'scholar' || (paper.sources && paper.sources.includes('Google Scholar'))){
    return `<span class="source-badge" style="background:#fef9c3;color:#854d0e;border:1px solid #fde047" title="Retrieved from Google Scholar (SERP API)">🎓 Google Scholar</span>`;
  }
  if(paper.source === 'pubmed' || (paper.sources && paper.sources.includes('PubMed'))){
    return `<span class="source-badge" style="background:#dbeafe;color:#1e3a8a;border:1px solid #93c5fd" title="Retrieved from NCBI PubMed">🧬 PubMed</span>`;
  }
  if(paper.source === 'crossref' || (paper.sources && paper.sources.includes('Crossref'))){
    return `<span class="source-badge" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a" title="Retrieved from Crossref DOI Registry">🔍 Crossref</span>`;
  }
  if(paper.source === 'openalex' || (paper.sources && paper.sources.includes('OpenAlex'))){
    return `<span class="source-badge" style="background:#e0e7ff;color:#3730a3;border:1px solid #c7d2fe" title="Retrieved from OpenAlex Knowledge Graph">🌐 OpenAlex</span>`;
  }
  if(paper.source === 's2' || (paper.sources && paper.sources.includes('Semantic Scholar'))){
    return `<span class="source-badge source-s2" title="Retrieved from Semantic Scholar Academic Graph">🎓 Semantic Scholar</span>`;
  }
  return `<span class="source-badge source-epmc" title="Retrieved from Europe PMC repository">🇪🇺 Europe PMC</span>`;
}

// ═══════════════════════════════════════════════════════════════
// UTILITY
// ═══════════════════════════════════════════════════════════════
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SEARCH_TIMEOUT_MS = 15000;

function clearStep1Alert(){
  const el = document.getElementById('step1-alert');
  if(el){ el.innerHTML = ''; el.classList.add('hidden'); }
  const inp = document.getElementById('topic-input');
  if(inp) inp.style.outline = '';
}

function showStep1Alert(title, reason, advice){
  const el = document.getElementById('step1-alert');
  if(!el) return;
  el.className = 'alert-box alert-error';
  el.innerHTML = `
    <div class="alert-title">❌ ${esc(title)}</div>
    <div class="alert-reason"><strong>Reason:</strong> ${esc(reason)}</div>
    ${advice ? `<div class="alert-advice">💡 ${esc(advice)}</div>` : ''}
    <div class="alert-actions">
      <button class="alert-btn alert-btn-primary" onclick="document.getElementById('topic-input').focus()">✍️ Enter Topic</button>
      <button class="alert-btn alert-btn-secondary" onclick="clearStep1Alert()">✕ Dismiss</button>
    </div>
  `;
  el.classList.remove('hidden');
}

function showStep2Error(info){
  setStep(2);
  showSection('step-2');
  const s2box = document.getElementById('step2-error-box');
  const cancelWrap = document.getElementById('proc-cancel-wrapper');
  const anim = document.getElementById('proc-anim');
  if(anim) anim.style.opacity = '0.25';
  if(cancelWrap) cancelWrap.classList.add('hidden');

  document.getElementById('proc-msg').textContent = 'Pipeline Interrupted';
  document.getElementById('proc-sub').textContent = info.shortSub || 'Search could not be completed';
  document.getElementById('prog-bar').style.width = '0%';

  if(!s2box) return;
  s2box.className = `alert-box ${info.boxClass || 'alert-error'}`;
  s2box.innerHTML = `
    <div class="alert-title">${info.icon || '⚠️'} ${esc(info.title)}</div>
    <div class="alert-reason"><strong>Reason:</strong> ${esc(info.reason)}</div>
    ${info.advice ? `<div class="alert-advice">💡 ${esc(info.advice)}</div>` : ''}
    <div class="alert-actions">
      ${info.actionsHTML || `
        <button class="alert-btn alert-btn-primary" onclick="retrySearch()">🔄 Try Again</button>
        <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">↩ Return to Step 1</button>
      `}
    </div>
  `;
  s2box.classList.remove('hidden');
}

function classifyPipelineError(err, topic, pageSize, yearRange){
  const activeSources = (Array.isArray(STATE.selectedSources) && STATE.selectedSources.length > 0)
    ? STATE.selectedSources
    : ['pubmed', 'epmc'];
  const activeEngine = err?.engine || getActiveDatabasesLabel(activeSources, { rawCounts: null });
  const domainMap = {
    pubmed: 'eutils.ncbi.nlm.nih.gov',
    epmc: 'europepmc.org',
    s2: 'api.semanticscholar.org',
    crossref: 'api.crossref.org',
    openalex: 'api.openalex.org',
    scholar: 'serpapi.com'
  };
  const errKey = err?.engine
    ? Object.keys(domainMap).find(k => err.engine.toLowerCase().includes(k === 's2' ? 'semantic' : k === 'epmc' ? 'europe' : k))
    : null;
  const engineDomain = errKey
    ? domainMap[errKey]
    : activeSources.map(s => domainMap[s]).filter(Boolean).join(', ');

  if(err && (err.name === 'AbortError' || err.message === 'The user aborted a request.' || err.message === 'Aborted')){
    return {
      title: 'Operation Cancelled',
      icon: '⏹',
      boxClass: 'alert-info',
      shortSub: 'Cancelled by user',
      reason: 'The literature search and analysis pipeline was stopped upon request.',
      advice: 'Your research topic and all configuration parameters have been preserved. You can resume at any time or adjust parameters.',
      actionsHTML: `
        <button class="alert-btn alert-btn-primary" onclick="runPipeline()">🔄 Resume Search</button>
        <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">↩ Adjust Settings</button>
      `
    };
  }

  const isRateLimit = (err && (err.status === 429 || /429|rate limit|too many requests/i.test(err.message)));
  if(isRateLimit){
    return {
      title: 'We couldn’t complete the search.',
      icon: '⏳',
      boxClass: 'alert-warn',
      shortSub: `${activeEngine} returned HTTP 429 (Rate Limit)`,
      reason: `${activeEngine} is temporarily throttling high-frequency requests from your network.`,
      advice: 'Wait 10–15 seconds and retry, reduce target papers to 20, or switch to Dual Engine mode.',
      actionsHTML: `
        <button class="alert-btn alert-btn-primary" onclick="retrySearch()">🔄 Try Again</button>
        <button class="alert-btn alert-btn-warn" onclick="reducePapersAndRetry()">📉 Reduce to 20 Papers &amp; Retry</button>
        <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">↩ Edit Settings</button>
      `
    };
  }

  const isNoResults = (err && /no papers found|zero results/i.test(err.message));
  if(isNoResults){
    return {
      title: 'No Publications Found',
      icon: '🔍',
      boxClass: 'alert-warn',
      shortSub: '0 results returned for this query and time filter',
      reason: `${activeEngine} found zero matching records for "${topic}" in the last ${yearRange < 99 ? yearRange + ' years' : 'selected timeframe'}.`,
      advice: 'Try broadening your search keywords, using common medical synonyms, or expanding the publication year range to "All time".',
      actionsHTML: `
        <button class="alert-btn alert-btn-primary" onclick="expandToAllTimeAndRetry()">🌐 Search All Time</button>
        <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">✏️ Refine Topic</button>
      `
    };
  }

  const isNetwork = (err && (err instanceof TypeError || /network|failed to fetch|offline|connection/i.test(err.message)));
  if(isNetwork){
    return {
      title: 'Network Connection Failure',
      icon: '🌐',
      boxClass: 'alert-error',
      shortSub: `Unable to reach ${activeEngine} (${engineDomain})`,
      reason: `The browser could not establish a connection to ${activeEngine}. You may be offline, behind a strict corporate firewall/adblocker, or experiencing DNS connectivity issues.`,
      advice: `Check your internet connection, verify ${engineDomain} is accessible in your browser, or switch search engine options.`,
      actionsHTML: `
        <button class="alert-btn alert-btn-primary" onclick="retrySearch()">🔄 Retry Connection</button>
        <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">↩ Return to Step 1</button>
      `
    };
  }

  return {
    title: 'We couldn’t complete the search.',
    icon: '❌',
    boxClass: 'alert-error',
    shortSub: `${activeEngine} service error`,
    reason: err && err.message ? err.message : `An unexpected error occurred while querying the ${activeEngine} API.`,
    advice: 'Try again in a few seconds, reduce the number of papers, or switch search engines.',
    actionsHTML: `
      <button class="alert-btn alert-btn-primary" onclick="retrySearch()">🔄 Try Again</button>
      <button class="alert-btn alert-btn-warn" onclick="reducePapersAndRetry()">📉 Reduce to 20 Papers</button>
      <button class="alert-btn alert-btn-secondary" onclick="returnToStep1FromError()">↩ Back to Step 1</button>
    `
  };
}

function cancelPipeline(){
  if(currentAbortController){
    currentAbortController.abort();
  }
}

function retrySearch(){
  const s2box = document.getElementById('step2-error-box');
  if(s2box) s2box.classList.add('hidden');
  const anim = document.getElementById('proc-anim');
  if(anim) anim.style.opacity = '1';
  runPipeline();
}

function reducePapersAndRetry(){
  const paperLabels = document.querySelectorAll('.paper-option');
  paperLabels.forEach(l => {
    const radio = l.querySelector('input[type="radio"]');
    if(radio && radio.value === "20"){
      selectPaperCount(l, 20);
    }
  });
  STATE.pageSize = 20;
  retrySearch();
}

function expandToAllTimeAndRetry(){
  const yearLabels = document.querySelectorAll('.year-option');
  yearLabels.forEach(l => {
    const radio = l.querySelector('input[type="radio"]');
    if(radio && radio.value === "99"){
      selectYear(l, 99);
    }
  });
  STATE.yearRange = 99;
  retrySearch();
}

function returnToStep1FromError(){
  setBtnLoading(false);
  const s2box = document.getElementById('step2-error-box');
  if(s2box) s2box.classList.add('hidden');
  const anim = document.getElementById('proc-anim');
  if(anim) anim.style.opacity = '1';
  const cancelWrap = document.getElementById('proc-cancel-wrapper');
  if(cancelWrap) cancelWrap.classList.remove('hidden');

  // Preserve user inputs in form
  if(STATE.topic){
    const inp = document.getElementById('topic-input');
    if(inp && !inp.value) inp.value = STATE.topic;
  }
  showSection('step-1');
  setStep(1);
}

// ═══════════════════════════════════════════════════════════════
// UI HELPERS
// ═══════════════════════════════════════════════════════════════
function setTopic(t){ document.getElementById('topic-input').value=t; }

function selectYear(lbl, val){
  document.querySelectorAll('.year-option').forEach(l => { 
    l.classList.remove('selected'); 
    const r = l.querySelector('input[type="radio"]');
    if (r) r.checked = false;
    const span = l.querySelector('span');
    if (span) span.textContent = span.textContent.replace(' ✓',''); 
  });
  lbl.classList.add('selected');
  const radio = lbl.querySelector('input[type="radio"]');
  if (radio) radio.checked = true;
  const span = lbl.querySelector('span');
  if (span) span.textContent += ' ✓';
  STATE.yearRange = val;
  refreshAdvancedQueryPreview();
}

function selectPaperCount(lbl, val){
  document.querySelectorAll('.paper-option').forEach(l => { 
    l.classList.remove('selected'); 
    const r = l.querySelector('input[type="radio"]');
    if (r) r.checked = false;
    const span = l.querySelector('span');
    if (span) span.textContent = span.textContent.replace(' ✓',''); 
  });
  lbl.classList.add('selected');
  const radio = lbl.querySelector('input[type="radio"]');
  if (radio) radio.checked = true;
  const span = lbl.querySelector('span');
  if (span) span.textContent += ' ✓';
  const pageInp = document.getElementById('page-size');
  // T-09: Clamp pageSize defensively between 5 and 100
  const safeVal = Math.min(Math.max(parseInt(val, 10) || 30, 5), 100);
  if (pageInp) pageInp.value = safeVal;
  STATE.pageSize = safeVal;
}

function setStep(n){
  for(let i=1;i<=4;i++){
    const el = document.getElementById(`ps-${i}`);
    if(!el) continue;
    const tag = el.querySelector('.pipeline-step-tag');
    el.classList.remove('active','done');
    if(tag) tag.classList.remove('active','done','muted');
    if(i<n){
      el.classList.add('done');
      if(tag){ tag.classList.add('done'); tag.textContent=`Step ${i} ✓`; }
    }
    else if(i===n){
      el.classList.add('active');
      if(tag){ tag.classList.add('active'); tag.textContent=`Step ${i} · Active`; }
      if(window.innerWidth <= 640){
        el.scrollIntoView({ behavior:'smooth', inline:'center', block:'nearest' });
      }
    }
    else {
      if(tag){ tag.classList.add('muted'); tag.textContent=`Step ${i}`; }
    }
  }
}

function showSection(id){
  ['step-1','step-2','step-3','step-4'].forEach(s=>{ document.getElementById(s).classList.add('hidden'); });
  document.getElementById(id).classList.remove('hidden');
  window.scrollTo({top:0,behavior:'smooth'});
  if (typeof window !== 'undefined' && typeof window.__onShowSection === 'function') {
    window.__onShowSection(id);
  }
}

function setProc(msg, sub, pct){
  document.getElementById('proc-msg').textContent = msg;
  document.getElementById('proc-sub').textContent = sub || '';
  document.getElementById('prog-bar').style.width  = (pct||0)+'%';
  if (typeof window !== 'undefined' && typeof window.__onSetProc === 'function') {
    window.__onSetProc({ msg, sub, pct });
  }
}

function setBtnLoading(loading){
  const btn = document.getElementById('start-btn');
  if(loading){
    btn.disabled=true;
    btn.innerHTML='<span class="spinner"></span> Processing…';
  } else {
    btn.disabled=false;
    btn.innerHTML='🔍 Fetch Literature &amp; Build Paper Draft ➜';
  }
}

function switchTab(name,btn){
  ['paper','review','references','relevance'].forEach(t=>{
    const el = document.getElementById(`tab-${t}`);
    if(el) el.classList.add('hidden');
  });
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
  const target = document.getElementById(`tab-${name}`);
  if(target) target.classList.remove('hidden');
  if(btn) btn.classList.add('active');
}

function resetApp(){
  clearStep1Alert();
  const s2box = document.getElementById('step2-error-box');
  if(s2box) s2box.classList.add('hidden');
  const valNotice = document.getElementById('partial-validation-alert');
  if(valNotice) valNotice.classList.add('hidden');
  const remNotice = document.getElementById('step3-remove-notice');
  if(remNotice) remNotice.classList.add('hidden');
  lastRemovedPaper = null;
  const s4Alert = document.getElementById('step4-alert');
  if(s4Alert) s4Alert.classList.add('hidden');
  const anim = document.getElementById('proc-anim');
  if(anim) anim.style.opacity = '1';
  const cancelWrap = document.getElementById('proc-cancel-wrapper');
  if(cancelWrap) cancelWrap.classList.remove('hidden');

  setState({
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
    retractedExcludedCount: 0,
    retractedRecords: [],
    guidelineRecords: [],
    selectedSources: ['pubmed', 'epmc'],
    sourceCounts: { pubmed: 0, epmc: 0, s2: 0, crossref: 0, openalex: 0, scholar: 0, merged: 0 },
    rawSourceCounts: null,
    failedEngines: [],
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
  });
  const prismaBanner = document.getElementById('step3-prisma-banner');
  if (prismaBanner) { prismaBanner.innerHTML = ''; prismaBanner.classList.add('hidden'); }
  const screenDrawer = document.getElementById('step3-screening-drawer');
  if (screenDrawer) { screenDrawer.innerHTML = ''; screenDrawer.classList.add('hidden'); screenDrawer.open = false; }
  document.querySelectorAll('input[name="filter_pubtype"]').forEach(cb => { cb.checked = false; });
  const humanCb = document.getElementById('filter-human-only');
  if (humanCb) humanCb.checked = false;
  const medlineCb = document.getElementById('filter-medline-only');
  if (medlineCb) medlineCb.checked = false;
  const procCb = document.getElementById('filter-include-proceedings');
  if (procCb) procCb.checked = false;
  resetAdvancedQueries();
  const srcBanner = document.getElementById('step3-source-banner');
  if (srcBanner) srcBanner.classList.add('hidden');
  const glPanel = document.getElementById('step3-guidelines-panel');
  if (glPanel) { glPanel.innerHTML = ''; glPanel.classList.add('hidden'); }
  selectAllSearchSources(false);
  setBtnLoading(false);
  document.querySelectorAll('.paper-option').forEach(l => {
    l.classList.remove('selected');
    const span = l.querySelector('span');
    if (span) span.textContent = span.textContent.replace(' ✓','');
    const radio = l.querySelector('input[type="radio"]');
    if (radio && radio.value === "30") {
      l.classList.add('selected');
      radio.checked = true;
      if (span) span.textContent += ' ✓';
    } else if (radio) {
      radio.checked = false;
    }
  });
  const pageInp = document.getElementById('page-size');
  if (pageInp) pageInp.value = 30;
  showSection('step-1'); setStep(1);
}

function getStep1QueryFilters() {
  const pubTypes = [];
  if (typeof document !== 'undefined' && document.querySelectorAll) {
    document.querySelectorAll('input[name="filter_pubtype"]:checked').forEach(cb => {
      if (cb && cb.value) pubTypes.push(cb.value);
    });
  }
  const humanCb = typeof document !== 'undefined' ? document.getElementById('filter-human-only') : null;
  const medlineCb = typeof document !== 'undefined' ? document.getElementById('filter-medline-only') : null;
  const procCb = typeof document !== 'undefined' ? document.getElementById('filter-include-proceedings') : null;
  return {
    pubTypes,
    humanOnly: Boolean(humanCb && humanCb.checked),
    medlineOnly: Boolean(medlineCb && medlineCb.checked),
    includeProceedings: Boolean(procCb && procCb.checked),
    yearRange: STATE.yearRange || 5
  };
}

function markQueryEdited(el) {
  if (el && el.dataset) el.dataset.userEdited = 'true';
}

function resetAdvancedQueries() {
  ['adv-query-epmc', 'adv-query-pubmed', 'adv-query-openalex', 'adv-query-crossref', 'adv-query-scholar'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.dataset) delete el.dataset.userEdited;
  });
  STATE.customQueries = {};
  refreshAdvancedQueryPreview(true);
}

function refreshAdvancedQueryPreview(forceReset = false) {
  if (typeof SciDraftQuery === 'undefined' || !SciDraftQuery) return;
  const topicInp = document.getElementById('topic-input');
  const topic = topicInp ? topicInp.value.trim() : (STATE.topic || '');
  const filters = getStep1QueryFilters();
  const plan = SciDraftQuery.buildQueryPlan(topic, { filters });
  STATE.queryPlan = plan;
  STATE.queryFilters = filters;

  const conceptsEl = document.getElementById('query-concepts-preview');
  if (conceptsEl) {
    if (!topic) {
      conceptsEl.innerHTML = '<span style="font-size:.78rem;color:var(--muted)">Enter a research topic above to inspect extracted concepts &amp; synonyms.</span>';
    } else {
      conceptsEl.innerHTML = plan.concepts.map((c, idx) =>
        `<span style="display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:14px;background:var(--accent-light);color:var(--accent);border:1px solid var(--accent);font-size:.76rem;font-weight:600">Concept ${idx + 1}: ${esc(c.label)} (${c.terms.length} terms${c.mesh.length ? `, ${c.mesh.length} MeSH` : ''})</span>`
      ).join(' <span style="font-size:.75rem;font-weight:700;color:var(--muted)">AND</span> ');
    }
  }

  const rendered = SciDraftQuery.renderAllQueries(plan, filters);
  const fieldMap = {
    'adv-query-epmc': rendered.epmc,
    'adv-query-pubmed': rendered.pubmed,
    'adv-query-openalex': rendered.openalex.filter,
    'adv-query-crossref': rendered.crossref.bibliographic,
    'adv-query-scholar': rendered.scholar
  };
  Object.entries(fieldMap).forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (el && (forceReset || el.dataset?.userEdited !== 'true')) {
      el.value = val || '';
    }
  });

  const stratBox = document.getElementById('search-strategy-box');
  if (stratBox) {
    stratBox.value = topic ? SciDraftQuery.formatSearchStrategyText(plan, filters) : '';
  }
}

async function copySearchStrategy() {
  const box = document.getElementById('search-strategy-box');
  const btn = document.getElementById('copy-strategy-btn');
  if (!box || !box.value) return;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(box.value);
    } else {
      box.select();
      document.execCommand('copy');
    }
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = '✔ Copied!';
      setTimeout(() => { btn.textContent = orig; }, 1600);
    }
  } catch (_) {}
}

function renderStep3ScholarLink() {
  const wrap = document.getElementById('step3-scholar-link-bar');
  if (!wrap) return;
  const url = getGoogleScholarSearchUrl(STATE.topic, {
    queryPlan: STATE.queryPlan,
    filters: STATE.queryFilters,
    customQueries: STATE.customQueries
  });
  wrap.innerHTML = `<a id="step3-scholar-link" href="${esc(url)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#f8fafc;color:var(--accent);font-size:.82rem;font-weight:600;text-decoration:none">🎓 Open this search in Google Scholar ↗</a>`;
}

function renderStep3GuidelinesPanel() {
  const panel = document.getElementById('step3-guidelines-panel');
  if (!panel) return;
  const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
  if (!glMod) {
    panel.classList.add('hidden');
    return;
  }

  const matchedGroups = glMod.getMatchingGuidelineBodies(STATE.queryPlan, STATE.topic);
  const retrieved = Array.isArray(STATE.guidelineRecords) && STATE.guidelineRecords.length > 0
    ? STATE.guidelineRecords
    : (STATE.papers || []).filter(p => p && !p.excluded && (p.isGuideline || classifyStudyDesign(p).name === 'Guideline / Consensus'));

  const specChips = matchedGroups.map(g =>
    `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:14px;background:#fdf4ff;color:#86198f;border:1px solid #f0abfc;font-size:.74rem;font-weight:600">🏛️ ${esc(g.label)}</span>`
  ).join(' ');

  const groupsHtml = matchedGroups.map(g => `
    <div style="margin-top:10px">
      <div style="font-size:.78rem;font-weight:700;color:#4c1d95;margin-bottom:6px">${esc(g.label)}:</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${g.bodies.map(b => `
          <a href="${esc(b.searchUrl || b.url)}" target="_blank" rel="noopener" title="${esc(b.fullName)}" style="display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:8px;border:1px solid #ddd6fe;background:#fff;color:#5b21b6;font-size:.76rem;font-weight:600;text-decoration:none">
            <span>${esc(b.name)}</span><span style="opacity:.7">↗</span>
          </a>
        `).join('')}
      </div>
    </div>
  `).join('');

  let retrievedHtml = '';
  if (retrieved.length > 0) {
    retrievedHtml = `
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid #e9d5ff">
        <div style="font-size:.8rem;font-weight:700;color:#4c1d95;margin-bottom:6px">📋 Retrieved Indexed Guidelines &amp; Consensus Records (${retrieved.length}):</div>
        <ul style="margin:0 0 0 18px;padding:0;display:flex;flex-direction:column;gap:6px;font-size:.8rem">
          ${retrieved.map(g => {
            const cur = g.guidelineCurrency || glMod.checkGuidelineCurrency(g);
            const curColor = cur.isSuperseded ? '#b91c1c' : cur.isOutdated ? '#92400e' : '#047857';
            const link = g.doi ? `https://doi.org/${g.doi}` : g.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${g.pmid}/` : '#';
            return `<li>
              <a href="${esc(link)}" target="_blank" rel="noopener" style="color:var(--accent);font-weight:600;text-decoration:none">${esc(g.title)} ↗</a>
              <span style="color:var(--muted)">(${esc(g.journalAbbrev || g.journal || 'Society Publication')}, ${g.year || 'n.d.'})</span>
              <span style="font-weight:700;color:${curColor};margin-left:6px">[${esc(cur.status)}]</span>
            </li>`;
          }).join('')}
        </ul>
      </div>
    `;
  } else {
    retrievedHtml = `
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid #e9d5ff;font-size:.8rem;color:#64748b">
        No guideline or consensus records were retrieved from PubMed or Europe PMC for this specific query. Check the society bodies above directly for official recommendations.
      </div>
    `;
  }

  const repStds = Array.isArray(STATE.reportingStandards) ? STATE.reportingStandards : [];
  const repStdsHtml = repStds.length > 0 ? `
    <div style="margin-top:10px;padding-top:10px;border-top:1px solid #e9d5ff">
      <div style="font-size:.8rem;font-weight:700;color:#4c1d95;margin-bottom:6px">📐 Cited Reporting Standards (${repStds.length}):</div>
      <ul style="margin:0 0 0 18px;padding:0;display:flex;flex-direction:column;gap:4px;font-size:.78rem">
        ${repStds.map(rs => {
          const link = rs.doi ? `https://doi.org/${rs.doi}` : rs.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${rs.pmid}/` : '#';
          return `<li><a href="${esc(link)}" target="_blank" rel="noopener" style="color:var(--accent);font-weight:600;text-decoration:none">${esc(rs.title)} ↗</a> <span style="color:var(--muted)">(${esc(rs.journalAbbrev || rs.journal)}, ${rs.year}; PMID: ${esc(rs.pmid)}, doi:${esc(rs.doi)})</span></li>`;
        }).join('')}
      </ul>
    </div>
  ` : '';

  panel.className = 'alert-box';
  panel.style.cssText = 'margin-bottom:14px;background:#faf5ff;border:1px solid #e9d5ff;border-left:4px solid #86198f;border-radius:10px;padding:14px 16px';
  panel.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px">
      <div style="font-weight:700;font-size:.92rem;color:#581c87">🏛️ Guidelines to check — Societies &amp; Reporting Standards</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${specChips}</div>
    </div>
    ${groupsHtml}
    ${retrievedHtml}
    ${repStdsHtml}
  `;
  panel.classList.remove('hidden');
}
// ═══════════════════════════════════════════════════════════════
function setCardView(compact){
  STATE.compactCards = Boolean(compact);
  try { localStorage.setItem('scidraft:compactCards', STATE.compactCards ? '1' : '0'); } catch (_) {}
  const container = document.getElementById('paper-cards');
  if (container && container.classList) container.classList.toggle('compact', STATE.compactCards);
  const btn = document.getElementById('card-view-toggle');
  if (btn) {
    btn.textContent = STATE.compactCards ? '☰ Detailed view' : '▤ Compact view';
    btn.setAttribute('aria-pressed', STATE.compactCards ? 'true' : 'false');
  }
}

function renderPaperCards(){
  if (typeof STATE.compactCards !== 'boolean') {
    let saved = null;
    try { saved = localStorage.getItem('scidraft:compactCards'); } catch (_) {}
    STATE.compactCards = saved === null ? true : saved === '1';
  }
  setCardView(STATE.compactCards);
  const p = STATE.papers || [], v = STATE.validations || [], r = STATE.relevance || [], rd = STATE.relevanceDetails || [];
  const verified = v.filter(x=>x.valid).length;
  const avgRel = Math.round(r.reduce((a,b)=>a+b,0)/(r.length||1));
  const oaCount = p.filter(paper => Boolean(paper.isOpenAccess)).length;
  const warnCount = p.filter((paper, idx) => !getManualVerificationWarnings(paper, v[idx], r[idx]).isClean).length;
  const incCount = p.filter(paper => !paper.excluded).length;
  const excCount = p.filter(paper => paper.excluded).length;

  const pubmedCount = p.filter(paper => paper.sources?.includes('PubMed') || paper.source === 'pubmed').length;
  const epmcCount = p.filter(paper => paper.sources?.includes('Europe PMC') || paper.source === 'epmc').length;
  const s2Count   = p.filter(paper => paper.sources?.includes('Semantic Scholar') || paper.source === 's2').length;
  const crossrefCount = p.filter(paper => paper.sources?.includes('Crossref') || paper.source === 'crossref').length;
  const openalexCount = p.filter(paper => paper.sources?.includes('OpenAlex') || paper.source === 'openalex').length;
  const scholarCount = p.filter(paper => paper.sources?.includes('Google Scholar') || paper.source === 'scholar').length;
  const multiCount = p.filter(paper => (paper.sources && paper.sources.length > 1) || paper.source === 'both' || paper.source === 'multi').length;

  // Filter toolbar counts
  const countAllEl = document.getElementById('count-filter-all');
  if(countAllEl) countAllEl.textContent = p.length;
  const countIncEl = document.getElementById('count-filter-inc');
  if(countIncEl) countIncEl.textContent = incCount;
  const countExcEl = document.getElementById('count-filter-exc');
  if(countExcEl) countExcEl.textContent = excCount;

  // Stats banner
  const bannerEl = document.getElementById('banner-count');
  if(bannerEl){
    const timeSuffix = STATE.timings && typeof STATE.timings.totalMs === 'number'
      ? ` · Completed in ${(STATE.timings.totalMs / 1000).toFixed(1)}s`
      : '';
    const retSuffix = (STATE.retractedExcludedCount || 0) > 0
      ? ` · ${STATE.retractedExcludedCount} retracted excluded`
      : '';
    bannerEl.textContent = `${p.length} unique papers (${incCount} included, ${excCount} excluded) · ${verified} with PMID/DOI · ${STATE.duplicatesRemoved || 0} duplicates excluded${retSuffix} · Avg heuristic relevance: ${avgRel}%${timeSuffix}`;
  }

  const summaryStatsEl = document.getElementById('summary-stats');
  if(summaryStatsEl){
    summaryStatsEl.innerHTML = `
      <div style="background:var(--accent-light);border:1px solid var(--accent);border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:var(--accent)">${p.length}</div>
        <div style="font-size:.74rem;color:var(--muted)">Total Harvested</div>
      </div>
      <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#047857">${incCount}</div>
        <div style="font-size:.74rem;color:#047857;font-weight:600">✅ Included in Draft</div>
      </div>
      ${excCount > 0 ? `
      <div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#64748b">${excCount}</div>
        <div style="font-size:.74rem;color:#64748b">⭕ Excluded</div>
      </div>` : ''}
      ${pubmedCount > 0 ? `
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#15803d">${pubmedCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">PubMed</div>
      </div>` : ''}
      ${epmcCount > 0 ? `
      <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#1e40af">${epmcCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">Europe PMC</div>
      </div>` : ''}
      ${s2Count > 0 ? `
      <div style="background:#f5f3ff;border:1px solid #ddd6fe;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#6d28d9">${s2Count}</div>
        <div style="font-size:.74rem;color:var(--muted)">Semantic Scholar</div>
      </div>` : ''}
      ${crossrefCount > 0 ? `
      <div style="background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#92400e">${crossrefCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">Crossref</div>
      </div>` : ''}
      ${openalexCount > 0 ? `
      <div style="background:#e0e7ff;border:1px solid #c7d2fe;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#3730a3">${openalexCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">OpenAlex</div>
      </div>` : ''}
      ${scholarCount > 0 ? `
      <div style="background:#fef9c3;border:1px solid #fde047;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#854d0e">${scholarCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">Google Scholar</div>
      </div>` : ''}
      ${multiCount > 0 ? `
      <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:#047857">${multiCount}</div>
        <div style="font-size:.74rem;color:var(--muted)">Cross-Verified</div>
      </div>` : ''}
      <div style="background:var(--good-bg);border:1px solid var(--good);border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:var(--good)">${verified}</div>
        <div style="font-size:.74rem;color:var(--muted)">With PMID / DOI</div>
      </div>
      <div style="background:#fff;border:1px solid var(--border);border-radius:8px;padding:10px 14px;text-align:center;min-width:105px">
        <div style="font-size:1.45rem;font-weight:700;color:var(--ink)">${avgRel}%</div>
        <div style="font-size:.74rem;color:var(--muted)">Avg Heuristic Rel</div>
      </div>`;
  }

  const container = document.getElementById('paper-cards');
  if(!container) return;
  container.innerHTML = '';

  if(!p.length){
    container.innerHTML = `<div class="advisory" style="padding:22px;text-align:center">⚠️ All papers have been removed from the synthesis pool.<br><span style="font-size:.85rem;color:var(--muted)">Use <strong>Undo</strong> above to restore your last paper, or click <strong>New Search</strong> below to start over.</span></div>`;
    return;
  }

  const activeFilter = STATE.step3Filter || 'all';
  let displayedCount = 0;

  p.forEach((paper, i)=>{
    const isExcluded = Boolean(paper.excluded);
    if(activeFilter === 'included' && isExcluded) return;
    if(activeFilter === 'excluded' && !isExcluded) return;
    if(activeFilter === 'all' && paper.excludedByScreening) return;
    displayedCount++;

    const rel      = r[i]||0;
    const relObj   = (rd && rd[i]) ? rd[i] : scoreHeuristicRelevance(paper, STATE.topic);
    const val      = v[i]||{};
    const relColor = rel>=75?'var(--good)':rel>=50?'var(--accent)':'var(--warn)';
    const auth     = paper.authors ? paper.authors.split(',')[0].trim()+(paper.authors.includes(',')?' et al.':'') : '—';
    const link     = paper.doi ? `https://doi.org/${paper.doi}` : paper.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${paper.pmid}/` : paper.s2Url || null;
    const design   = classifyStudyDesign(paper);
    const cebm     = getCEBMTier(design.name);
    const ft       = getFullTextInfo(paper);
    const warnInfo = getManualVerificationWarnings(paper, val, rel);

    const card = document.createElement('div');
    card.className = 'paper-card' + (isExcluded ? ' is-excluded' : '');
    card.id = `paper-card-${i}`;
    card.innerHTML = `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px">
            <span style="background:var(--accent);color:#fff;border-radius:50%;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:.72rem;font-weight:700;flex-shrink:0">${i+1}</span>
            ${getSourceBadgeHTML(paper)}
            ${getUpdateStatusBadgeHTML(paper)}
            ${(paper.isMedline || paper.medlineStatus === 'MEDLINE') ? '<span class="badge" style="background:#f0fdf4;color:#15803d;border:1px solid #86efac;font-size:.7rem;font-weight:700" title="Indexed in MEDLINE (PubMed Status=MEDLINE)">🏅 MEDLINE-indexed</span>' : ''}
            ${getValBadgeHTML(val)}
            <span class="design-badge ${design.class}" title="Study Type / Design">${design.icon} Type: ${design.name}</span>
            <span class="badge" style="background:${cebm.bg};color:${cebm.color};border:1px solid ${cebm.border};font-size:.72rem;font-weight:600" title="${esc(cebm.title)}: ${esc(cebm.desc)}">🏆 ${cebm.tier}</span>
            ${isExcluded ? '<span class="badge" style="background:#fee2e2;color:#b91c1c;font-weight:700;font-size:.72rem">⭕ Excluded from Draft</span>' : '<span class="badge" style="background:#ecfdf5;color:#047857;font-weight:700;font-size:.72rem">✅ Included in Draft</span>'}
            ${ft.url ? `<a href="${esc(ft.url)}" target="_blank" rel="noopener" class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label} ↗</a>` : `<span class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label}</span>`}
          </div>
          <div class="r-title">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none" onmouseover="this.style.textDecoration='underline'" onmouseout="this.style.textDecoration='none'">${esc(paper.title)} <span style="font-size:.78rem;opacity:.7">↗</span></a>` : esc(paper.title)}</div>
          <div class="r-meta">
            <div class="card-detail" style="display:inline-flex;align-items:center;gap:6px;background:rgba(15,107,107,0.08);border:1px solid rgba(15,107,107,0.22);padding:2px 8px;border-radius:4px;font-size:.76rem;margin-bottom:4px">
              <span style="color:#0a4545;font-weight:600">📋 Paper Type:</span>
              <strong style="color:var(--accent)">${design.icon} ${esc(design.name)}</strong>
              <span style="color:${cebm.color};font-weight:600;margin-left:4px">(${cebm.tier})</span>
            </div><br class="card-detail">
            ${esc(auth)} · ${paper.year}${paper.journal?' · <em>'+esc(paper.journal)+'</em>':''}
            ${paper.doi?'<br><span style="font-family:monospace;font-size:.76rem;color:#94a3b8">DOI: '+esc(paper.doi)+'</span>':''}
            ${paper.pmid?'<span style="font-family:monospace;font-size:.76rem;color:#94a3b8;margin-left:8px">PMID: '+esc(paper.pmid)+'</span>':''}
            ${paper.pmcid?'<span style="font-family:monospace;font-size:.76rem;color:#94a3b8;margin-left:8px">PMC: '+esc(paper.pmcid)+'</span>':''}
            ${paper.s2PaperId?'<span style="font-family:monospace;font-size:.76rem;color:#94a3b8;margin-left:8px">S2 ID: '+esc(paper.s2PaperId.substring(0,8))+'…</span>':''}
            ${paper.s2Url?'<a href="'+esc(paper.s2Url)+'" target="_blank" rel="noopener" style="font-size:.74rem;color:#6d28d9;margin-left:8px;text-decoration:none;font-weight:600">🎓 S2 Record ↗</a>':''}
            ${paper.meshTerms&&paper.meshTerms.length?'<br><span style="font-size:.74rem;color:#0d9488">🏷️ MeSH: '+esc(paper.meshTerms.slice(0,3).join(', '))+'</span>':''}
            ${paper.keywords&&paper.keywords.length&&(!paper.meshTerms||!paper.meshTerms.length)?'<br><span style="font-size:.74rem;color:#0d9488">🏷️ Fields: '+esc(paper.keywords.slice(0,3).join(', '))+'</span>':''}
            ${paper.citedBy?'<br>🔖 Cited by '+paper.citedBy+' articles':''}
          </div>
        </div>
        <!-- Heuristic Relevance score & Actions -->
        <div style="text-align:center;flex-shrink:0;min-width:125px;display:flex;flex-direction:column;align-items:center;gap:6px">
          <div style="font-size:1.7rem;font-weight:700;color:${relColor};line-height:1">${rel}%</div>
          <div style="font-size:.72rem;color:var(--muted)">heuristic relevance</div>
          ${link?`<a href="${esc(link)}" target="_blank" rel="noopener" style="font-size:.76rem;color:var(--accent);display:inline-block">View Source →</a>`:''}
          
          <!-- Include / Exclude Toggle Button -->
          <button type="button" class="btn-toggle-inc ${isExcluded ? 'inc-excluded' : 'inc-active'}" onclick="togglePaperInclusion(${i})" title="${isExcluded ? 'Click to Include paper in literature draft' : 'Click to Exclude paper from literature draft'}">
            <span>${isExcluded ? '⭕ Excluded' : '✅ Included'}</span>
          </button>

          <!-- Full Evaluation Modal Button -->
          <button type="button" class="btn-eval-paper" onclick="openPaperEvaluationModal(${i})" title="Open Full Evidence & Quality Evaluation Modal">
            <span>🔬</span> Full Evaluation
          </button>

          <button type="button" class="btn-remove-paper" onclick="removePaper(${i})" title="Remove paper #${i+1} from literature pool">
            <span>🗑️</span> Remove
          </button>
        </div>
      </div>

      <!-- Relevance bars -->
      <div class="card-detail" style="margin:12px 0 8px">
        <div class="score-row">
          <span class="score-name">Title Match</span>
          <div class="bar-bg"><div class="bar" style="width:${relObj.titleMatch}%;background:var(--accent)"></div></div>
          <span class="score-val">${relObj.titleMatch}%</span>
        </div>
        <div class="score-row">
          <span class="score-name">Abstract Match</span>
          <div class="bar-bg"><div class="bar" style="width:${relObj.absMatch}%;background:var(--accent)"></div></div>
          <span class="score-val">${relObj.absMatch}%</span>
        </div>
        <div class="score-row">
          <span class="score-name">Recency Score</span>
          <div class="bar-bg"><div class="bar" style="width:${relObj.recency}%;background:var(--accent)"></div></div>
          <span class="score-val">${relObj.recency}%</span>
        </div>
        <div class="score-row">
          <span class="score-name"><strong>Heuristic Relevance</strong></span>
          <div class="bar-bg"><div class="bar" style="width:${rel}%;background:${relColor}"></div></div>
          <span class="score-val" style="color:${relColor};font-weight:700">${rel}%</span>
        </div>
      </div>

      <!-- Diagnostic Explanations Tags -->
      <div class="htag-container">
        ${relObj.explanations.map(exp => {
          const cls = exp.includes('Weak') ? 'htag-warn' : (exp.includes('High') || exp.includes('Strong')) ? 'htag-good' : exp.includes('Recent') ? 'htag-accent' : 'htag-info';
          const icon = exp.includes('Weak') ? '⚠️' : exp.includes('High') ? '🎯' : exp.includes('Strong') ? '🔬' : exp.includes('Recent') ? '📅' : exp.includes('MeSH') ? '🏷️' : '💡';
          return `<span class="htag ${cls}">${icon} ${esc(exp)}</span>`;
        }).join('')}
      </div>

      ${paper.abstract ? `
      <!-- Abstract -->
      <details class="card-detail" style="margin-top:10px">
        <summary style="cursor:pointer;font-size:.84rem;color:var(--accent);font-weight:600">📖 Abstract &amp; Study Text (click to expand)</summary>
        <p class="abstract-text">${esc(paper.abstract)}</p>
      </details>` : '<p class="card-detail" style="font-size:.82rem;color:var(--muted);margin-top:6px;font-style:italic">No abstract available for this record.</p>'}

      <!-- Manual Verification Warnings / Status -->
      ${warnInfo.isClean ? `
      <div class="manual-box-ok card-detail">
        <span>✔</span>
        <span><strong>Manual Verification:</strong> Complete bibliographic record verified (No manual flags).</span>
      </div>` : `
      <div class="manual-box-warn card-detail">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700">
          <span>⚠️</span>
          <span>Manual Verification Warning (${warnInfo.warnings.length} flag${warnInfo.warnings.length>1?'s':''}):</span>
        </div>
        <ul style="margin-left:22px;margin-top:4px;line-height:1.4">
          ${warnInfo.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}
        </ul>
      </div>`}

      <!-- Vancouver reference -->
      <div class="card-detail" style="margin-top:10px;background:var(--accent-light);border-left:3px solid var(--accent);padding:8px 12px;border-radius:0 6px 6px 0;font-size:.78rem;font-family:monospace;color:var(--ink);word-break:break-word">
        <strong style="font-family:inherit;color:var(--accent)">Vancouver Ref:</strong> ${esc(formatVancouver(paper,i+1))}
      </div>
    `;
    container.appendChild(card);
  });

  if(displayedCount === 0 && p.length > 0){
    const screeningExc = p.filter(paper => paper && paper.excludedByScreening).length;
    if (activeFilter === 'all' && screeningExc > 0) {
      container.innerHTML = `<div class="advisory" style="padding:22px;text-align:center">All ${p.length} candidate records missed one or more required topic concepts and were moved to <strong>Excluded by screening (${screeningExc})</strong> below.<br><button type="button" class="secondary" onclick="restoreAllFromScreening()" style="margin-top:10px;font-size:.82rem">Restore All Screened Records</button></div>`;
    } else {
      container.innerHTML = `<div class="advisory" style="padding:22px;text-align:center">No papers match the <strong>${activeFilter}</strong> filter.<br><button type="button" class="secondary" onclick="setStep3Filter('all')" style="margin-top:10px;font-size:.82rem">Show All (${p.length}) Papers</button></div>`;
    }
  }
  renderStep3PrismaBanner();
  renderScreeningDrawer();
}

function renderStep3PrismaBanner() {
  const banner = document.getElementById('step3-prisma-banner');
  if (!banner) return;
  const p = Array.isArray(STATE.papers) ? STATE.papers : [];
  if (!p.length) {
    banner.innerHTML = '';
    banner.classList.add('hidden');
    return;
  }
  const incCount = p.filter(paper => paper && !paper.excluded).length;
  const screenExcCount = p.filter(paper => paper && paper.excludedByScreening).length;
  const pc = STATE.prismaCounts || {};
  const identified = typeof pc.identified === 'number' ? pc.identified : p.length;
  const deduplicated = typeof pc.deduplicated === 'number' ? pc.deduplicated : p.length;
  const screenedPool = p.length;
  const retCount = STATE.retractedExcludedCount || 0;
  banner.className = 'alert-box alert-info';
  banner.style.marginBottom = '12px';
  banner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
      <div style="font-size:.82rem;color:var(--ink)">
        <strong>📊 PRISMA Screening Flow:</strong>
        <span>${identified.toLocaleString()} identified${(pc.databaseHits && pc.databaseHits > identified) ? ` (top-ranked of ${pc.databaseHits.toLocaleString()} database matches)` : ''}</span>
        <span> → ${deduplicated.toLocaleString()} deduplicated</span>
        <span> → ${screenedPool} screened</span>
        <span> → <strong style="color:#047857">${incCount} included</strong></span>
      </div>
      <div style="font-size:.76rem;color:var(--muted)">
        ${screenExcCount > 0 ? `${screenExcCount} excluded by concept screening` : 'All screened records passed concept coverage'}${retCount > 0 ? ` · ${retCount} retracted removed` : ''}
      </div>
    </div>
  `;
  banner.classList.remove('hidden');
}

function renderScreeningDrawer() {
  const drawer = document.getElementById('step3-screening-drawer');
  if (!drawer) return;
  const p = Array.isArray(STATE.papers) ? STATE.papers : [];
  const r = Array.isArray(STATE.relevance) ? STATE.relevance : [];
  const screenedOut = [];
  p.forEach((paper, idx) => {
    if (paper && paper.excludedByScreening) {
      screenedOut.push({ paper, idx, rel: r[idx] || 0 });
    }
  });
  if (screenedOut.length === 0) {
    drawer.innerHTML = '';
    drawer.classList.add('hidden');
    return;
  }
  const itemsHtml = screenedOut.map(({ paper, idx, rel }) => {
    const reason = paper.excludedReason || 'Missed required topic concept(s)';
    const meta = [paper.year || '', paper.journalAbbrev || paper.journal || '', paper.pmid ? `PMID ${paper.pmid}` : '']
      .filter(Boolean).join(' · ');
    return `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 12px;margin-top:8px;background:#fff;border:1px solid #fecaca;border-radius:8px">
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;font-size:.84rem;color:var(--ink)">${esc(paper.title || 'Untitled')}</div>
          <div style="font-size:.75rem;color:var(--muted);margin-top:2px">${esc(meta)} · Relevance: <strong>${rel}%</strong></div>
          <div style="font-size:.75rem;color:#b91c1c;margin-top:3px">🚫 ${esc(reason)}</div>
        </div>
        <button type="button" class="secondary" onclick="restoreFromScreening(${idx})" style="font-size:.75rem;padding:5px 10px;flex-shrink:0">↩ Restore</button>
      </div>`;
  }).join('');

  drawer.innerHTML = `
    <summary style="cursor:pointer;font-weight:700;font-size:.88rem;color:#991b1b;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
      <span>🚫 Excluded by screening (${screenedOut.length}) — click to inspect reasons or restore</span>
      <span style="font-size:.75rem;font-weight:500;color:#7f1d1d">Off-topic / missing required P04 concept(s)</span>
    </summary>
    <div style="margin-top:8px">${itemsHtml}</div>
  `;
  drawer.classList.remove('hidden');
}

function restoreFromScreening(index) {
  if (!STATE.papers || index < 0 || index >= STATE.papers.length) return;
  const p = STATE.papers[index];
  p.excluded = false;
  p.excludedByScreening = false;
  delete p.excludedReason;
  renderPaperCards();
}

function restoreAllFromScreening() {
  if (!STATE.papers) return;
  STATE.papers.forEach(p => {
    if (p && p.excludedByScreening) {
      p.excluded = false;
      p.excludedByScreening = false;
      delete p.excludedReason;
    }
  });
  renderPaperCards();
}

// ═══════════════════════════════════════════════════════════════
// EVIDENCE CURATION: INCLUDE / EXCLUDE CONTROLS & FILTERING
// ═══════════════════════════════════════════════════════════════
function togglePaperInclusion(index){
  if(index < 0 || !STATE.papers || index >= STATE.papers.length) return;
  const nextExcluded = !STATE.papers[index].excluded;
  STATE.papers[index].excluded = nextExcluded;
  if (!nextExcluded) {
    STATE.papers[index].excludedByScreening = false;
    delete STATE.papers[index].excludedReason;
  }
  renderPaperCards();
}

function bulkSetInclusion(included){
  if(!STATE.papers) return;
  STATE.papers.forEach(p => {
    p.excluded = !included;
    if (included) {
      p.excludedByScreening = false;
      delete p.excludedReason;
    }
  });
  renderPaperCards();
}

function excludeLowRelevance(threshold = 50){
  if(!STATE.papers) return;
  STATE.papers.forEach((p, idx) => {
    const rel = (STATE.relevance && STATE.relevance[idx] !== undefined) ? STATE.relevance[idx] : 0;
    if(rel < threshold) p.excluded = true;
  });
  renderPaperCards();
}

function setStep3Filter(filter, el){
  STATE.step3Filter = filter || 'all';
  ['all', 'included', 'excluded'].forEach(f => {
    const chip = document.getElementById(`filter-chip-${f}`);
    if(chip) chip.classList.toggle('active', f === STATE.step3Filter);
  });
  renderPaperCards();
}

function openPaperEvaluationModal(index){
  if(index < 0 || !STATE.papers || index >= STATE.papers.length) return;
  const p = STATE.papers[index];
  const v = (STATE.validations && STATE.validations[index]) || {};
  const r = (STATE.relevance && STATE.relevance[index]) !== undefined ? STATE.relevance[index] : 0;
  const rd = (STATE.relevanceDetails && STATE.relevanceDetails[index]) || scoreHeuristicRelevance(p, STATE.topic);
  const design = classifyStudyDesign(p);
  const cebm = getCEBMTier(design.name);
  const ft = getFullTextInfo(p);
  const isExcluded = Boolean(p.excluded);

  // Citation previews
  const vancRef = formatVancouver(p, 1, { htmlLinks: true });
  const apaRef = formatAPA(p);
  const harvRef = formatHarvard(p);

  // Extracted finding
  let finding = '';
  try {
    const gen = new PaperGenerator(STATE.topic, [p]);
    finding = gen.extractVerbatimSentence(p.abstract) || 'No findings sentence could be extracted from the abstract — consult the full text.';
  } catch(e){
    finding = 'No findings sentence could be extracted from the abstract — consult the full text.';
  }

  const modalBackdrop = document.getElementById('eval-modal-backdrop');
  const modalTitle = document.getElementById('eval-modal-title');
  const modalBody = document.getElementById('eval-modal-body');

  if(modalTitle){
    modalTitle.innerHTML = `🔬 Comprehensive Evidence & Quality Evaluation — Paper #${index + 1}`;
  }

  if(modalBody){
    modalBody.innerHTML = `
      <!-- Paper Header Overview -->
      <div style="margin-bottom:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="background:var(--accent);color:#fff;border-radius:50%;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;font-size:.78rem;font-weight:700">${index+1}</span>
            ${getSourceBadgeHTML(p)}
            ${getUpdateStatusBadgeHTML(p)}
            ${(p.isMedline || p.medlineStatus === 'MEDLINE') ? '<span class="badge" style="background:#f0fdf4;color:#15803d;border:1px solid #86efac;font-size:.72rem;font-weight:700">🏅 MEDLINE-indexed</span>' : ''}
            ${getValBadgeHTML(v)}
            <span class="design-badge ${design.class}">${design.icon} ${esc(design.name)}</span>
          </div>
          <div>
            <button type="button" class="btn-toggle-inc ${isExcluded ? 'inc-excluded' : 'inc-active'}" onclick="togglePaperInclusion(${index}); openPaperEvaluationModal(${index})" style="font-size:.85rem;padding:6px 14px">
              <span>${isExcluded ? '⭕ Excluded from Synthesis Draft' : '✅ Included in Synthesis Draft'}</span>
              <span style="font-size:.75rem;opacity:.8">(Click to Toggle)</span>
            </button>
          </div>
        </div>
        <h4 style="margin:0 0 6px 0;font-size:1.05rem;line-height:1.4;color:var(--ink)">${esc(p.title)}</h4>
        <div style="font-size:.82rem;color:var(--muted)">
          ${esc(p.authors || 'Unknown Authors')} · ${p.year}${p.journal ? ` · <em>${esc(p.journal)}</em>` : ''}
        </div>
      </div>

      <!-- CEBM Evidence Tier & Quality Grid -->
      <div class="eval-section" style="border-left:4px solid ${cebm.color};background:${cebm.bg}">
        <div class="eval-section-title" style="color:${cebm.color}">
          <span>🏆</span>
          <span>${esc(cebm.title)}</span>
        </div>
        <div style="font-size:.84rem;color:#334155;line-height:1.5">
          ${esc(cebm.desc)}
        </div>
      </div>

      <!-- Quantitative Evaluation Metrics -->
      <div class="eval-section">
        <div class="eval-section-title">📊 Evidence & Heuristic Relevance Breakdown</div>
        <div class="eval-grid">
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center">
            <div style="font-size:1.5rem;font-weight:700;color:var(--accent)">${r}%</div>
            <div style="font-size:.74rem;color:var(--muted)">Overall Relevance</div>
          </div>
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center">
            <div style="font-size:1.3rem;font-weight:700;color:var(--ink)">${rd.titleMatch || 0}%</div>
            <div style="font-size:.74rem;color:var(--muted)">Title Keyword Match</div>
          </div>
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center">
            <div style="font-size:1.3rem;font-weight:700;color:var(--ink)">${rd.absMatch || 0}%</div>
            <div style="font-size:.74rem;color:var(--muted)">Abstract Match</div>
          </div>
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center">
            <div style="font-size:1.3rem;font-weight:700;color:var(--ink)">${rd.recency || 0}%</div>
            <div style="font-size:.74rem;color:var(--muted)">Publication Recency</div>
          </div>
        </div>
        <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px">
          ${(rd.explanations || []).map(exp => `<span class="badge" style="background:#e2e8f0;color:#334155;font-size:.75rem">💡 ${esc(exp)}</span>`).join('')}
        </div>
      </div>

      <!-- Clinical Finding Extraction -->
      <div class="eval-section">
        <div class="eval-section-title">🩺 Extracted Primary Clinical Dimension / Finding</div>
        <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:12px;font-size:.85rem;color:#1e293b;line-height:1.5">
          <strong>Key finding (verbatim from abstract):</strong> ${esc(finding)}
        </div>
      </div>

      <!-- Persistent Identifiers & Open Access Verification -->
      <div class="eval-section">
        <div class="eval-section-title">🔗 Persistent Identifiers & Registry Verification</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:8px;font-size:.82rem">
          <div>
            <strong>DOI:</strong> ${p.doi ? `<a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener" style="color:var(--accent);font-family:monospace">${esc(p.doi)} ↗</a>` : '<span style="color:var(--muted)">Not Available</span>'}
          </div>
          <div>
            <strong>PubMed ID:</strong> ${p.pmid ? `<a href="https://pubmed.ncbi.nlm.nih.gov/${esc(p.pmid)}/" target="_blank" rel="noopener" style="color:var(--accent);font-family:monospace">PMID:${esc(p.pmid)} ↗</a>` : '<span style="color:var(--muted)">Not Indexed</span>'}
          </div>
          <div>
            <strong>PubMed Central:</strong> ${p.pmcid ? `<a href="https://www.ncbi.nlm.nih.gov/pmc/articles/${esc(p.pmcid)}/" target="_blank" rel="noopener" style="color:var(--accent);font-family:monospace">${esc(p.pmcid)} ↗</a>` : '<span style="color:var(--muted)">None</span>'}
          </div>
          <div>
            <strong>Full-Text Access:</strong> ${ft.url ? `<a href="${esc(ft.url)}" target="_blank" rel="noopener" class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label} ↗</a>` : `<span class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label}</span>`}
          </div>
          <div>
            <strong>Citation Count:</strong> ${p.citedBy ? `🔖 ${p.citedBy} peer-reviewed citations` : '<span style="color:var(--muted)">Unspecified</span>'}
          </div>
          <div>
            <strong>Validation Status:</strong> ${v.valid ? `<span style="color:var(--good);font-weight:700">✔ ${esc(v.status || 'PMID (source)')}</span>` : `<span style="color:var(--warn);font-weight:700">⚠️ ${esc(v.status || 'Unverified')}</span>`}
          </div>
        </div>
      </div>

      <!-- Multi-Style Citation Previews -->
      <div class="eval-section">
        <div class="eval-section-title">📚 Multi-Style Formatted Citation Previews</div>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:.82rem">
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:8px 12px">
            <span style="font-weight:700;color:var(--accent)">Vancouver (ICMJE):</span><br>
            <span style="color:#334155">${vancRef}</span>
          </div>
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:8px 12px">
            <span style="font-weight:700;color:#1e40af">APA (7th Edition):</span><br>
            <span style="color:#334155">${esc(apaRef)}</span>
          </div>
          <div style="background:#fff;border:1px solid var(--border);border-radius:6px;padding:8px 12px">
            <span style="font-weight:700;color:#6d28d9">Harvard (Author-Year):</span><br>
            <span style="color:#334155">${esc(harvRef)}</span>
          </div>
        </div>
      </div>

      <!-- Abstract Text -->
      <div class="eval-section" style="margin-bottom:0">
        <div class="eval-section-title">📄 Original Abstract</div>
        <div style="font-size:.82rem;color:#334155;line-height:1.6;max-height:220px;overflow-y:auto;background:#fff;border:1px solid var(--border);border-radius:6px;padding:12px">
          ${p.abstract ? esc(p.abstract) : '<em>No abstract available for this record.</em>'}
        </div>
      </div>
    `;
  }

  if(modalBackdrop) {
    lastFocusedBeforeModal = document.activeElement || null;
    modalBackdrop.classList.remove('hidden');
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', handleModalKeydown);
    }
    const closeBtn = modalBackdrop.querySelector('.eval-modal-close');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
  }
}

function closeEvaluationModal(e){
  if(e && e.target && e.target.closest && e.target.closest('.eval-modal-content')) return;
  const modalBackdrop = document.getElementById('eval-modal-backdrop');
  if(modalBackdrop) modalBackdrop.classList.add('hidden');
  if (typeof document.removeEventListener === 'function') {
    document.removeEventListener('keydown', handleModalKeydown);
  }
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
    lastFocusedBeforeModal.focus();
  }
  lastFocusedBeforeModal = null;
}

let lastRemovedPaper = null;

// ═══════════════════════════════════════════════════════════════
// PAPER REMOVAL & RESTORATION (STEP 3)
// ═══════════════════════════════════════════════════════════════
let lastFocusedBeforeModal = null;

function handleModalKeydown(e) {
  const modalBackdrop = document.getElementById('eval-modal-backdrop');
  if (!modalBackdrop || modalBackdrop.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeEvaluationModal();
    return;
  }
  if (e.key === 'Tab') {
    const content = modalBackdrop.querySelector('.eval-modal-content');
    if (!content) return;
    const focusables = Array.from(content.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

function toggleStickyMoreMenu(menuId, btnEl) {
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const willOpen = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !willOpen);
  if (btnEl) btnEl.setAttribute('aria-expanded', String(willOpen));
}

function renderStep2StageTimings(timings) {
  const el = document.getElementById('step2-stage-timings');
  if (!el || !timings) return;
  const fmt = (ms) => typeof ms === 'number' ? `${(ms / 1000).toFixed(2)}s` : '—';
  const items = [
    ['Search', fmt(timings.searchMs)],
    ['Dedupe', fmt(timings.dedupeMs)],
    ['Enrich', fmt(timings.enrichMs)],
    ['Score', fmt(timings.scoreMs)]
  ];
  el.innerHTML = items.map(([k, v]) => `<span class="stage-timing-pill"><strong>${k}:</strong> ${v}</span>`).join('');
}

function removePaper(index){
  if(index < 0 || !STATE.papers || index >= STATE.papers.length) return;
  const paper = STATE.papers[index];
  const val = STATE.validations ? STATE.validations[index] : null;
  const rel = STATE.relevance ? STATE.relevance[index] : null;
  const relDet = STATE.relevanceDetails ? STATE.relevanceDetails[index] : null;

  lastRemovedPaper = { paper, val, rel, relDet, index };

  STATE.papers.splice(index, 1);
  if(Array.isArray(STATE.validations)) STATE.validations.splice(index, 1);
  if(Array.isArray(STATE.relevance)) STATE.relevance.splice(index, 1);
  if(Array.isArray(STATE.relevanceDetails)) STATE.relevanceDetails.splice(index, 1);

  renderPaperCards();

  const noticeBox = document.getElementById('step3-remove-notice');
  if(noticeBox){
    const titleSnippet = paper.title ? (paper.title.substring(0, 60) + (paper.title.length > 60 ? '…' : '')) : 'Paper';
    noticeBox.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>🗑️ Removed paper #${index + 1}: <strong>"${esc(titleSnippet)}"</strong> (${STATE.papers.length} paper${STATE.papers.length === 1 ? '' : 's'} remaining).</div>
        <div style="display:flex;gap:8px;align-items:center">
          <button type="button" class="alert-btn alert-btn-secondary" onclick="undoRemovePaper()" style="padding:4px 10px;font-size:.76rem;cursor:pointer">↩ Undo</button>
          <button type="button" class="alert-close" onclick="document.getElementById('step3-remove-notice').classList.add('hidden')">×</button>
        </div>
      </div>`;
    noticeBox.className = 'alert-box alert-info';
    noticeBox.classList.remove('hidden');
  }
}

function undoRemovePaper(){
  if(!lastRemovedPaper) return;
  const { paper, val, rel, relDet, index } = lastRemovedPaper;
  const targetIdx = Math.min(index, STATE.papers.length);
  STATE.papers.splice(targetIdx, 0, paper);
  if(Array.isArray(STATE.validations)) STATE.validations.splice(targetIdx, 0, val);
  if(Array.isArray(STATE.relevance)) STATE.relevance.splice(targetIdx, 0, rel);
  if(Array.isArray(STATE.relevanceDetails)) STATE.relevanceDetails.splice(targetIdx, 0, relDet);
  lastRemovedPaper = null;

  renderPaperCards();

  const noticeBox = document.getElementById('step3-remove-notice');
  if(noticeBox){
    noticeBox.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span>✔ Paper restored to synthesis pool (${STATE.papers.length} papers total).</span>
        <button type="button" class="alert-close" onclick="document.getElementById('step3-remove-notice').classList.add('hidden')">×</button>
      </div>`;
    noticeBox.className = 'alert-box alert-good';
    setTimeout(()=>{
      if(noticeBox && !lastRemovedPaper) noticeBox.classList.add('hidden');
    }, 3500);
  }
}

// ═══════════════════════════════════════════════════════════════
// CITATION FORMATTERS & AUTHOR PARSERS (Vancouver / APA / Harvard)
// ═══════════════════════════════════════════════════════════════

const COMPOUND_SURNAME_PREFIXES = new Set(['van', 'von', 'de', 'der', 'di', 'al-', 'el-', 'da', 'del', 'della', 'du', 'la', 'le', 'ter', 'ten']);


function setCitationStyle(style){
  STATE.citationStyle = style;
  
  // Update Step 3 cards
  ['vancouver', 'apa', 'harvard'].forEach(s => {
    const card = document.getElementById(`card-cite-${s}`);
    const radio = document.querySelector(`input[name="citation_style"][value="${s}"]`);
    if(card){
      if(s === style){
        card.style.borderColor = 'var(--accent)';
        card.style.background = '#f0fdfa';
        if(radio) radio.checked = true;
      } else {
        card.style.borderColor = 'var(--border)';
        card.style.background = '#fff';
      }
    }
  });

  // Update Step 4 toggle buttons
  ['vancouver', 'apa', 'harvard'].forEach(s => {
    const btn = document.getElementById(`btn-cite-${s}`);
    if(btn) btn.classList.toggle('active', s === style);
  });

  const badge = document.getElementById('cite-style-active-badge');
  if(badge){
    if(style === 'vancouver'){
      badge.textContent = '✔ Vancouver (Superscript, No Brackets) Active';
    } else if(style === 'apa'){
      badge.textContent = '✔ APA (7th Edition) Author-Date Active';
    } else if(style === 'harvard'){
      badge.textContent = '✔ Harvard Author-Year Active';
    }
  }

  // Update references tab header banner & label
  const styleBanner = document.getElementById('ref-style-banner-text');
  if(styleBanner){
    styleBanner.textContent = style === 'apa' ? 'APA (7th Edition)' : style === 'harvard' ? 'Harvard' : 'Vancouver (ICMJE)';
  }
  const refTabLabel = document.getElementById('tab-ref-label');
  if(refTabLabel){
    refTabLabel.textContent = style === 'apa' ? '📚 APA References' : style === 'harvard' ? '📚 Harvard References' : '📚 Vancouver References';
  }

  if(STATE.paper){
    const citedPapers = (STATE.paper.references && STATE.paper.references.length)
      ? STATE.paper.references.map(r => r.paper).filter(Boolean)
      : (STATE.activePapers || STATE.papers);
    STATE.paper.references = formatPaperReferences(citedPapers, style);
    renderPaperPreview(STATE.paper);
    renderReferencesTab(STATE.paper);
  }
}

// ═══════════════════════════════════════════════════════════════
// RENDER PAPER PREVIEW (HTML)
// ═══════════════════════════════════════════════════════════════
function renderPaperPreview(paper){
  const abs = paper.abstractObj;
  const style = STATE.citationStyle || 'vancouver';
  const activePapers = STATE.activePapers || STATE.papers;
  const suffixMap = (style === 'apa' || style === 'harvard') ? computeAuthorYearSuffixes(activePapers) : null;

  const citify = t => {
    let raw = String(t || '');
    if (style === 'vancouver') {
      raw = repositionVancouverCitations(raw);
    } else {
      raw = repositionAuthorDateCitations(raw);
    }
    let formatted = raw.replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, n) => {
      const parts = n.split(',').map(s => parseInt(s.trim(), 10)).filter(num => !isNaN(num));
      const zeroBased = parts.map(num => num - 1).filter(idx => idx >= 0 && idx < activePapers.length);
      const firstNum = parts[0] || '1';

      if (style === 'apa') {
        const apaText = formatInTextCitation(zeroBased, 'apa', activePapers, suffixMap);
        return `<a href="#ref-anchor-${firstNum}" class="cite-link cite-author-date" title="APA Citation · Click to jump" onclick="event.preventDefault();document.getElementById('ref-anchor-${firstNum}')?.scrollIntoView({behavior:'smooth'})">${esc(apaText)}</a>`;
      } else if (style === 'harvard') {
        const harvardText = formatInTextCitation(zeroBased, 'harvard', activePapers, suffixMap);
        return `<a href="#ref-anchor-${firstNum}" class="cite-link cite-author-date" title="Harvard Citation · Click to jump" onclick="event.preventDefault();document.getElementById('ref-anchor-${firstNum}')?.scrollIntoView({behavior:'smooth'})">${esc(harvardText)}</a>`;
      } else {
        const cleanNums = [...new Set(parts)].join(',');
        return `<a href="#ref-anchor-${firstNum}" class="cite-link" title="Vancouver Reference: ${cleanNums} · Click to jump to bibliography" onclick="event.preventDefault();document.getElementById('ref-anchor-${firstNum}')?.scrollIntoView({behavior:'smooth'})"><sup class="cite-num">${cleanNums}</sup></a>`;
      }
    });

    if (style === 'vancouver') {
      formatted = repositionVancouverCitations(formatted);
    }
    return formatted;
  };

  // Highlight sentences the grounding verifier flagged (matched on citation-free text, since
  // citation numbers are renumbered after verification).
  const flagKeys = (() => {
    const cgx = paper.claimGrounding;
    if (paper.isOutlineOnly || !cgx || cgx.passed !== false) return [];
    return [...new Set([...(cgx.ungroundedSentences || []), ...(cgx.invalidCitations || []).map(x => x.sentence), ...(cgx.numericMismatches || []).map(x => x.sentence), ...(cgx.claimMismatches || []).map(x => x.sentence), ...(cgx.plausibilityOmissions || []).map(x => x.sentence)]
      .filter(Boolean)
      .map(x => String(x).replace(/\[[\d,\s\-–]+\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60))
      .filter(k => k.length >= 20))];
  })();
  const markFlagged = (raw) => {
    let out = String(raw || '');
    flagKeys.forEach(key => {
      const idx = out.indexOf(key);
      if (idx === -1) return;
      const rest = out.slice(idx + key.length);
      const endRel = rest.search(/[.!?](?:\s*\[[\d,\s\-–]+\])?(?=\s|$)/);
      const end = endRel === -1 ? out.length : idx + key.length + endRel + rest.slice(endRel).match(/^[.!?](?:\s*\[[\d,\s\-–]+\])?/)[0].length;
      out = out.slice(0, idx) + '\u0001' + out.slice(idx, end) + '\u0002' + out.slice(end);
    });
    return out;
  };
  const unmark = html => html
    .replace(/\u0001/g, '<mark class="ungrounded-claim" title="Failed source verification: citation or numbers not found in the cited evidence row" style="background:#fef3c7;text-decoration:underline wavy #d97706">')
    .replace(/\u0002/g, '</mark>');
  const sectionHTML = (num, heading, text) => {
    text = markFlagged(text);
    const paras = text.split('\n\n').map(p => {
      if(!p.trim()) return '';
      if(/^\d+\.\d+\s/.test(p.trim())){
        const lines = p.split('\n');
        return `<p class="s-head" style="font-size:.82rem;margin-top:1rem">${esc(lines[0])}</p>${lines.slice(1).map(l => `<p>${unmark(citify(esc(l)))}</p>`).join('')}`;
      }
      return `<p>${unmark(citify(esc(p.trim())))}</p>`;
    }).join('');
    return `<div class="s-head">${num}. ${heading}</div>${paras}`;
  };

  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const srcName = getActiveDatabasesLabel(STATE.selectedSources);
  const citeStyleLabel = style === 'apa' ? 'APA (7th Edition)' : style === 'harvard' ? 'Harvard (Author-Year)' : 'Vancouver (ICMJE Pure Superscript, No Brackets)';

  const uncitedWarningsHTML = (paper.citationWarnings && paper.citationWarnings.length > 0)
    ? `<div class="alert-box alert-warn" style="margin-bottom:18px">
         <div class="alert-title">⚠️ In-Editor Citation Grounding Warning (${paper.citationWarnings.length} Uncited Record${paper.citationWarnings.length===1?'':'s'})</div>
         <div class="alert-reason" style="margin-top:6px">
           ${paper.citationWarnings.map(w => `<div style="margin-bottom:4px">• ${esc(w)}</div>`).join('')}
         </div>
         <div class="alert-advice">💡 Vancouver (ICMJE/NLM) standard requires all listed references to be cited in-text. Chronological renumbering has been applied to cited references.</div>
       </div>`
    : '';

  const outlineNoticeHTML = paper.isOutlineOnly
    ? (paper.llmError
      ? `<div class="alert-box alert-warn" role="alert" style="margin-bottom:16px">
           <div class="alert-title">⚠️ AI synthesis unavailable — showing evidence table &amp; outline only</div>
           <div class="alert-reason">${esc(paper.llmError)} SciDraft compiled the source-traced evidence table and outline instead of narrative prose.</div>
           <div class="alert-actions" style="margin-top:8px"><button type="button" class="alert-btn alert-btn-primary" onclick="goToStep4()">🔄 Retry AI synthesis</button></div>
         </div>`
      : `<div class="alert-box alert-info" style="margin-bottom:16px">
           <div class="alert-title">📋 Evidence Table &amp; Structured Outline Only (No LLM Key Configured)</div>
           <div class="alert-reason">No server-side <code>LLM_API_KEY</code> is configured, so SciDraft AI has compiled the structured per-study evidence table and outline without generating narrative prose.</div>
         </div>`)
    : '';

  const cg = paper.claimGrounding;
  const flaggedSentences = (!paper.isOutlineOnly && cg && cg.passed === false)
    ? [...new Set([
        ...(cg.ungroundedSentences || []),
        ...(cg.invalidCitations || []).map(x => x.sentence),
        ...(cg.numericMismatches || []).map(x => x.sentence),
        ...(cg.claimMismatches || []).map(x => x.sentence),
        ...(cg.plausibilityOmissions || []).map(x => x.sentence)
      ].filter(Boolean))]
    : [];
  const groundingWarningHTML = flaggedSentences.length
    ? `<div class="alert-box alert-warn" role="alert" style="margin-bottom:16px">
         <div class="alert-title">⚠️ ${flaggedSentences.length} sentence(s) failed source verification</div>
         <div class="alert-reason">Their citation, numbers or wording could not be matched to the cited evidence rows, or they report implausibly high performance without caution. They are highlighted in the text below and must be corrected or removed before use.</div>
         <ul style="margin:8px 0 0 18px;font-size:.85rem">${flaggedSentences.slice(0, 10).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
       </div>`
    : '';

  const extractionTableHTML = (Array.isArray(paper.extractions) && paper.extractions.length > 0)
    ? `<div class="s-head">Evidence Extraction Table (${paper.extractions.length} Studies)</div>
       <div style="overflow-x:auto;margin-bottom:16px">
         <table style="width:100%;border-collapse:collapse;font-size:.78rem">
           <thead>
             <tr style="background:#f1f5f9;text-align:left">
               <th style="padding:6px 8px;border:1px solid var(--border)">#</th>
               <th style="padding:6px 8px;border:1px solid var(--border)">Study &amp; Design</th>
               <th style="padding:6px 8px;border:1px solid var(--border)">Validation / n</th>
               <th style="padding:6px 8px;border:1px solid var(--border)">Key Metric / Verbatim Support</th>
               <th style="padding:6px 8px;border:1px solid var(--border)">RoB / Conclusion</th>
             </tr>
           </thead>
           <tbody>
             ${paper.extractions.map(ex => `
               <tr>
                 <td style="padding:6px 8px;border:1px solid var(--border);font-weight:700">[${esc(String(ex.refId || ''))}]</td>
                 <td style="padding:6px 8px;border:1px solid var(--border)"><strong>${esc(ex.citationLabel || '')}</strong><br>${esc(ex.design || '')}</td>
                 <td style="padding:6px 8px;border:1px solid var(--border)">${esc(ex.validation_type || '')}<br>${esc(ex.n || '')}</td>
                 <td style="padding:6px 8px;border:1px solid var(--border)"><strong>${esc(ex.key_metric_with_ci || '')}</strong><br><em>${esc(ex.verbatim_supporting_sentence || '')}</em></td>
                 <td style="padding:6px 8px;border:1px solid var(--border)">${esc(ex.risk_of_bias_notes || '')}<br>${esc(ex.authors_conclusion || '')}</td>
               </tr>
             `).join('')}
           </tbody>
         </table>
       </div>`
    : '';

  document.getElementById('paper-preview').innerHTML = `
    ${uncitedWarningsHTML}
    ${outlineNoticeHTML}
    ${groundingWarningHTML}
    <h1>${esc(paper.title)}</h1>
    <div class="p-meta">SciDraft AI — ${esc(paper.articleType || 'commentary')} · ${today}<br/><em>Data source: ${srcName} · Deduplication: ${STATE.duplicatesRemoved || 0} duplicates excluded · Year filter: last ${STATE.yearRange < 99 ? STATE.yearRange + ' years' : 'all time'} · In-text citations: ${citeStyleLabel}</em></div>
    <hr/>
    <div class="s-head">Abstract</div>
    <p><span class="ab-label">Background:</span> ${citify(esc(abs.background))}</p>
    <p><span class="ab-label">Objective:</span> ${esc(abs.objective)}</p>
    <p><span class="ab-label">Methods:</span> ${esc(abs.methods)}</p>
    <p><span class="ab-label">Results:</span> ${citify(esc(abs.results))}</p>
    <p><span class="ab-label">Conclusion:</span> ${esc(abs.conclusion)}</p>
    <p class="kw"><strong>Keywords:</strong> ${esc(paper.keywords.join('; '))}</p>
    <hr/>
    ${[paper.intro, paper.methods, paper.results, paper.discussion, paper.conclusion]
      .map((txt, i) => sectionHTML(String(i + 1), getSectionHeadings(paper.articleType)[i], txt || '')).join('')}
    ${extractionTableHTML}
    <div class="s-head">References (${esc(citeStyleLabel)})</div>
    ${paper.references.map((r, idx) => {
      const anchorId = style === 'vancouver' ? `ref-anchor-${r.num}` : `ref-anchor-${r.origIdx !== undefined ? (r.origIdx + 1) : (idx + 1)}`;
      const numPrefix = (r.num !== null && r.num !== undefined) ? `<strong>${r.num}.</strong> ` : '';
      return `<p class="ref-e" id="${anchorId}" data-orig-idx="${r.origIdx}" data-ref-num="${r.num ?? ''}">${numPrefix}${r.html ? r.html.replace(/^\d+\.\s*/, '') : esc(r.text.replace(/^\d+\.\s*/, ''))}</p>`;
    }).join('')}
  `;
}

// ═══════════════════════════════════════════════════════════════
// RENDER REFERENCES TAB
// ═══════════════════════════════════════════════════════════════
function renderReferencesTab(paper){
  const style = STATE.citationStyle || 'vancouver';
  document.getElementById('refs-list').innerHTML =
    paper.references.map((r, idx)=>{
      const orig = r.paper || STATE.papers[r.origIdx !== undefined ? r.origIdx : idx];
      const srcBadge = orig ? getSourceBadgeHTML(orig) : '';
      const refContent = r.html ? r.html.replace(/^\d+\.\s*/, '') : esc(r.text);
      const anchorId = style === 'vancouver' ? `ref-tab-${r.num}` : `ref-tab-${r.origIdx !== undefined ? (r.origIdx + 1) : (idx + 1)}`;
      const numPrefix = (r.num !== null && r.num !== undefined) ? `<strong>${r.num}.</strong> ` : '';
      return `<li style="margin-bottom:12px;line-height:1.5;list-style:${style === 'vancouver' ? 'none' : 'none'}" id="${anchorId}" data-orig-idx="${r.origIdx}" data-ref-num="${r.num ?? ''}">
        <div style="margin-bottom:4px;display:flex;align-items:center;gap:6px">${srcBadge}</div>
        <div>${numPrefix}${refContent}</div>
      </li>`;
    }).join('');
}

// ═══════════════════════════════════════════════════════════════
// RENDER RELEVANCE TAB
// ═══════════════════════════════════════════════════════════════
function renderRelevanceTab(){
  const p=STATE.papers,r=STATE.relevance,v=STATE.validations,rd=STATE.relevanceDetails;
  document.getElementById('rel-table').innerHTML = p.map((pp,i)=>{
    const pct=r[i]||0, val=v[i]||{};
    const relObj=(rd&&rd[i]) ? rd[i] : scoreHeuristicRelevance(pp, STATE.topic);
    const col=pct>=75?'var(--good)':pct>=50?'var(--accent)':'var(--warn)';
    const auth=pp.authors?pp.authors.split(',')[0].trim()+(pp.authors.includes(',')?' et al.':''):'—';
    const design=classifyStudyDesign(pp);
    const ft=getFullTextInfo(pp);
    const warnInfo=getManualVerificationWarnings(pp, val, pct);
    const paperUrl = pp.doi
      ? (pp.doi.startsWith('http') ? pp.doi : `https://doi.org/${pp.doi.replace(/^doi:\s*/i, '')}`)
      : pp.pmid
      ? `https://pubmed.ncbi.nlm.nih.gov/${pp.pmid}/`
      : pp.s2Url
      || (pp.pmcid ? `https://europepmc.org/article/PMC/${pp.pmcid}` : null);
    return `
    <div style="border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:12px;background:#fff">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px">
            <span style="background:var(--accent);color:#fff;border-radius:50%;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;font-size:.7rem;font-weight:700">${i+1}</span>
            ${getSourceBadgeHTML(pp)}
            ${getUpdateStatusBadgeHTML(pp)}
            ${(pp.isMedline || pp.medlineStatus === 'MEDLINE') ? '<span class="badge" style="background:#f0fdf4;color:#15803d;border:1px solid #86efac;font-size:.7rem;font-weight:700">🏅 MEDLINE-indexed</span>' : ''}
            ${getValBadgeHTML(val)}
            <span class="design-badge ${design.class}" title="Study Type / Design">${design.icon} Type: ${design.name}</span>
            ${ft.url ? `<a href="${esc(ft.url)}" target="_blank" rel="noopener" class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label} ↗</a>` : `<span class="ft-badge ${ft.badgeClass}">${ft.icon} ${ft.label}</span>`}
          </div>
          <div style="font-size:.92rem;font-weight:600;margin-bottom:4px">
            ${paperUrl
              ? `<a href="${esc(paperUrl)}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none;display:inline-flex;align-items:center;gap:4px" onmouseover="this.style.textDecoration='underline'" onmouseout="this.style.textDecoration='none'">${esc(pp.title)} <span style="font-size:.78rem;opacity:.85">↗</span></a>`
              : `<span style="color:var(--accent)">${esc(pp.title)}</span>`}
          </div>
          <div style="font-size:.8rem;color:var(--muted)">${esc(auth)} · ${pp.year}${pp.journal?' · <em>'+esc(pp.journal)+'</em>':''}</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          <div style="font-size:1.6rem;font-weight:700;color:${col}">${pct}%</div>
          <div style="font-size:.72rem;color:var(--muted)">heuristic relevance</div>
        </div>
      </div>
      <div style="margin-top:10px">
        <div class="score-row"><span class="score-name">Title Match</span><div class="bar-bg"><div class="bar" style="width:${relObj.titleMatch}%"></div></div><span class="score-val">${relObj.titleMatch}%</span></div>
        <div class="score-row"><span class="score-name">Abstract Match</span><div class="bar-bg"><div class="bar" style="width:${relObj.absMatch}%"></div></div><span class="score-val">${relObj.absMatch}%</span></div>
        <div class="score-row"><span class="score-name">Recency</span><div class="bar-bg"><div class="bar" style="width:${relObj.recency}%"></div></div><span class="score-val">${relObj.recency}%</span></div>
        <div class="score-row"><span class="score-name"><strong>Heuristic Relevance</strong></span><div class="bar-bg"><div class="bar" style="width:${pct}%;background:${col}"></div></div><span class="score-val" style="color:${col};font-weight:700">${pct}%</span></div>
      </div>
      <div class="htag-container">
        ${relObj.explanations.map(exp => {
          const cls = exp.includes('Weak') ? 'htag-warn' : (exp.includes('High') || exp.includes('Strong')) ? 'htag-good' : exp.includes('Recent') ? 'htag-accent' : 'htag-info';
          const icon = exp.includes('Weak') ? '⚠️' : exp.includes('High') ? '🎯' : exp.includes('Strong') ? '🔬' : exp.includes('Recent') ? '📅' : exp.includes('MeSH') ? '🏷️' : '💡';
          return `<span class="htag ${cls}">${icon} ${esc(exp)}</span>`;
        }).join('')}
      </div>
      ${warnInfo.isClean ? `
      <div class="manual-box-ok" style="margin-top:8px">
        <span>✔</span>
        <span><strong>Manual Verification:</strong> Complete bibliographic record verified (No manual flags).</span>
      </div>` : `
      <div class="manual-box-warn" style="margin-top:8px">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700">
          <span>⚠️</span>
          <span>Manual Verification Warning (${warnInfo.warnings.length} flag${warnInfo.warnings.length>1?'s':''}):</span>
        </div>
        <ul style="margin-left:22px;margin-top:4px;line-height:1.4">
          ${warnInfo.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}
        </ul>
      </div>`}
    </div>`;
  }).join('');
}

// ═══════════════════════════════════════════════════════════════
// RENDER DRAFT QUALITY CHECKS TAB
// ═══════════════════════════════════════════════════════════════
function renderReviewTab(audit){
  if(!audit) return;
  const allPassed = Boolean(audit.allPassed);
  const pass = audit.passCount;
  const total = audit.totalChecks;
  const badgeText = audit.badgeText || `${pass} of ${total} checks passed${pass < total ? ' – review required' : ' – review recommended'}`;

  // 1. Update banner
  const bTitle = document.getElementById('review-banner-title');
  const bSub = document.getElementById('review-banner-sub');
  if(bTitle && bSub){
    bTitle.innerHTML = allPassed
      ? `✔ Draft quality checks · ${esc(badgeText)}`
      : `⚠️ Draft quality checks · ${esc(badgeText)}`;
    const failedNames = (audit.findings || []).filter(f => f.status !== 'PASS').map(f => f.name);
    bSub.innerHTML = failedNames.length > 0
      ? `Flagged dimensions requiring review: ${esc(failedNames.join(', '))}.`
      : `All ${total} automated checks passed for ${STATE.papers.length} records; human clinical and academic review is still recommended.`;
  }

  // 2. Render review tab report
  const reportContainer = document.getElementById('review-engine-report');
  if(!reportContainer) return;

  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const srcLabel = getActiveDatabasesLabel(STATE.selectedSources);

  let html = `
    <div style="background:#fff;border:1px solid var(--border);border-radius:8px;padding:20px;margin-bottom:16px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--border)">
        <div>
          <div style="display:flex;align-items:center;gap:8px">
            <span style="font-size:1.5rem">🔬</span>
            <h3 style="margin:0;font-size:1.15rem;color:var(--accent-dark,#0a4545)">Draft quality checks</h3>
          </div>
          <p style="margin:4px 0 0;font-size:.82rem;color:var(--muted)">Automated 6-point draft quality checks · ICMJE / Vancouver formatting · Checked on ${today}</p>
        </div>
        <div style="text-align:right">
          <div style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:20px;font-size:.86rem;font-weight:700;${allPassed ? 'background:#e6f4ea;color:#137333;border:1px solid #ceead6' : 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca'}">
            ${allPassed ? '✔' : '⚠️'} ${esc(badgeText)}
          </div>
          <div style="font-size:.72rem;color:var(--muted);margin-top:2px">Primary Source: ${esc(srcLabel)}</div>
        </div>
      </div>

      <!-- Quality Checks Grid -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:12px;margin-bottom:20px">
  `;

  audit.findings.forEach((f, i) => {
    const isPass = f.status === 'PASS';
    const bg = isPass ? '#f8fdf9' : f.status === 'WARN' ? '#fffdf0' : '#fff5f5';
    const borderColor = isPass ? '#a6e9d5' : f.status === 'WARN' ? '#ffe082' : '#fca5a5';
    const icon = isPass ? '✔' : f.status === 'WARN' ? '⚠️' : '❌';
    html += `
      <div style="border:1px solid ${borderColor};border-radius:8px;padding:12px 14px;background:${bg};display:flex;flex-direction:column;justify-content:space-between">
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
            <span style="font-weight:700;font-size:.88rem;color:#1e293b">#${i+1}. ${esc(f.name)}</span>
            <span style="font-size:.76rem;font-weight:700;color:${f.color};padding:2px 8px;border-radius:12px;background:#fff;border:1px solid ${borderColor}">${esc(f.badge)}</span>
          </div>
          <p style="margin:0;font-size:.82rem;color:#475569;line-height:1.45">${esc(f.detail)}</p>
        </div>
        <div style="margin-top:10px;font-size:.74rem;font-weight:600;color:${f.color}">
          ${icon} Status: ${f.status}
        </div>
      </div>
    `;
  });

  html += `
      </div>

      <div style="background:#f1f5f9;border-radius:6px;padding:12px 16px;font-size:.8rem;color:#475569;line-height:1.5">
        <strong>Note:</strong>
        These automated checks verify concept relevance coverage, primary-study vs review evidence mix, persistent identifier integrity, bibliographic field completeness, retraction/concern flags, and sentence-level citation grounding. They do not replace independent peer or clinical review.
      </div>
    </div>
  `;

  reportContainer.innerHTML = html;
}

// ═══════════════════════════════════════════════════════════════
// GO TO STEP 4
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// STEP 4 WAITING ANIMATION
// ═══════════════════════════════════════════════════════════════
const GEN_STAGES = [
  { key: 'extract', label: 'Extract evidence', hint: 'Reading results and conclusions of each study' },
  { key: 'synthesize', label: 'Write the draft', hint: 'Drafting the argument and checking every cited figure' },
  { key: 'expand', label: 'Expand to full length', hint: 'Deepening the appraisal without adding new facts' },
  { key: 'verify', label: 'Check & format', hint: 'Vancouver numbering and draft quality checks' }
];
let genProgressTimer = null;

function renderGenProgress(container, paperCount) {
  if (!container) return () => {};
  const skipExtract = paperCount > 10;
  container.innerHTML = `
    <div class="gen-progress" role="status" aria-live="polite">
      <svg class="gen-anim" viewBox="0 0 160 120" aria-hidden="true" focusable="false">
        <rect class="gen-sheet" x="38" y="10" width="84" height="100" rx="6"/>
        <path class="gen-fold" d="M104 10v14h18"/>
        <line class="gen-line l1" x1="50" y1="34" x2="110" y2="34"/>
        <line class="gen-line l2" x1="50" y1="46" x2="104" y2="46"/>
        <line class="gen-line l3" x1="50" y1="58" x2="110" y2="58"/>
        <line class="gen-line l4" x1="50" y1="70" x2="96" y2="70"/>
        <line class="gen-line l5" x1="50" y1="82" x2="108" y2="82"/>
        <line class="gen-line l6" x1="50" y1="94" x2="88" y2="94"/>
        <g class="gen-lens"><circle cx="0" cy="0" r="10"/><path d="M7 7l9 9"/></g>
        <circle class="gen-dot d1" cx="20" cy="40" r="3"/><circle class="gen-dot d2" cx="140" cy="62" r="3"/><circle class="gen-dot d3" cx="24" cy="88" r="3"/>
      </svg>
      <div class="gen-title">Writing your source-grounded draft</div>
      <ol class="gen-steps">
        ${GEN_STAGES.map(st => `<li data-stage="${st.key}" class="${skipExtract && st.key === 'extract' ? 'skipped' : 'pending'}"><span class="gen-step-mark"></span><span><strong>${st.label}</strong><small>${skipExtract && st.key === 'extract' ? 'Using rule-based extraction for more than 10 papers' : st.hint}</small></span></li>`).join('')}
      </ol>
      <div class="gen-status" id="gen-status-text">Starting…</div>
      <div class="gen-elapsed" id="gen-elapsed">0:00 elapsed · usually 30–90 seconds</div>
    </div>`;
  const started = Date.now();
  clearInterval(genProgressTimer);
  genProgressTimer = setInterval(() => {
    const el = document.getElementById('gen-elapsed');
    if (!el) return clearInterval(genProgressTimer);
    const sec = Math.floor((Date.now() - started) / 1000);
    el.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} elapsed · usually 30–90 seconds`;
  }, 1000);
  return () => clearInterval(genProgressTimer);
}

function updateGenProgress(msg, stage) {
  const statusEl = document.getElementById('gen-status-text');
  if (statusEl && msg) statusEl.textContent = msg;
  if (!stage) return;
  const idx = GEN_STAGES.findIndex(s => s.key === stage);
  if (idx === -1) return;
  document.querySelectorAll('.gen-steps li').forEach((li, i) => {
    if (li.classList.contains('skipped')) return;
    li.className = i < idx ? 'done' : (i === idx ? 'active' : 'pending');
    if (li.dataset.stage === 'expand' && i < idx && li.dataset.used !== '1') {
      li.className = 'skipped';
      const small = li.querySelector('small');
      if (small) small.textContent = 'Not needed — the draft already reached full length';
    }
  });
  if (stage === 'expand') {
    const li = document.querySelector('.gen-steps li[data-stage="expand"]');
    if (li) li.dataset.used = '1';
  }
}

function goToStep4(){
  const activePapers = (STATE.papers || []).filter(p => !p.excluded);
  if (!activePapers || activePapers.length === 0) {
    alert('At least one included paper is required to generate the review draft. Please include at least one paper in Step 3.');
    return;
  }
  const s4Alert = document.getElementById('step4-alert');
  if(s4Alert) s4Alert.classList.add('hidden');
  setStep(4);
  showSection('step-4');

  STATE.activePapers = activePapers;
  const articleType = STATE.articleType || getDefaultArticleType(STATE.topic);
  const gen = new PaperGenerator(STATE.topic, activePapers, { articleType });

  const finalizeStep4 = (draft) => {
    STATE.paper = draft;
    const subtitleEl = document.getElementById('draft-meta-subtitle');
    if (subtitleEl) {
      subtitleEl.textContent = draft.isOutlineOnly
        ? (draft.llmError ? 'AI synthesis unavailable · Evidence table & outline only · Review before use' : 'Evidence table & outline only (no AI key) · Review before use')
        : (draft.claimGrounding && draft.claimGrounding.passed === false
            ? 'AI draft · Some claims failed source verification · Review flagged sentences'
            : 'AI draft · All checked claims matched cited evidence · Expert review still required');
    }
    document.getElementById('draft-title-label').textContent = STATE.paper.title.substring(0,70)+(STATE.paper.title.length>70?'…':'');
    const auditResult = PaperReviewEngine.audit(STATE.paper, activePapers, STATE.topic);
    STATE.auditResult = auditResult;
    renderReviewTab(auditResult);
    renderPaperPreview(STATE.paper);
    renderReferencesTab(STATE.paper);
    renderRelevanceTab();
  };

  if (APP_CONFIG && APP_CONFIG.llmConfigured) {
    const previewEl = document.getElementById('paper-preview');
    const stopProgress = renderGenProgress(previewEl, activePapers.length);
    const setGenStatus = (msg, stage) => updateGenProgress(msg, stage);
    setGenStatus('Preparing the evidence table…', activePapers.length > 10 ? 'synthesize' : 'extract');
    const subtitle = document.getElementById('draft-meta-subtitle');
    if (subtitle) subtitle.textContent = 'Generating AI draft…';
    return gen.generateWithLLM(undefined, { onStatus: setGenStatus }).then(d => { stopProgress(); finalizeStep4(d); }).catch(err => {
      stopProgress();
      if (err?.name === 'AbortError') return;
      console.warn('LLM generation unavailable, falling back to evidence table + outline:', err);
      finalizeStep4(gen.generate({ llmError: describeLLMError(err) }));
    });
  }

  finalizeStep4(gen.generate());
}

async function runPipeline(){
  clearStep1Alert();
  const topicInp = document.getElementById('topic-input');
  const topic   = topicInp ? topicInp.value.trim() : '';
  // T-09: Clamp pageSize defensively between 5 and 100
  const rawPg   = parseInt(document.getElementById('page-size')?.value || STATE.pageSize || 30, 10);
  const pgSize  = Math.min(Math.max(isNaN(rawPg) ? 30 : rawPg, 5), 100);
  const yearRange = STATE.yearRange || 5;

  if(!topic){
    if(topicInp){
      topicInp.style.outline='2px solid #ef4444';
      topicInp.focus();
    }
    showStep1Alert(
      'Topic Required',
      'The research topic field cannot be empty.',
      'Enter a biomedical or clinical research topic (e.g., "CRISPR in oncology", "mRNA vaccine durability", "Gestational diabetes screening").'
    );
    return;
  }

  // Clear previous Step 2 errors and reset visual state
  const s2box = document.getElementById('step2-error-box');
  if(s2box) s2box.classList.add('hidden');
  const cancelWrap = document.getElementById('proc-cancel-wrapper');
  if(cancelWrap) cancelWrap.classList.remove('hidden');
  const anim = document.getElementById('proc-anim');
  if(anim) anim.style.opacity = '1';

  STATE.topic=topic; STATE.yearRange=yearRange; STATE.pageSize=pgSize;
  currentAbortController = new AbortController();
  const signal = currentAbortController.signal;

  setBtnLoading(true);
  setStep(2);
  showSection('step-2');

  try {
    const tPipelineStart = Date.now();
    // ── Fetch (Parallel + Progressive Step 3 Rendering) ─────────────
    const selectedSources = (Array.isArray(STATE.selectedSources) && STATE.selectedSources.length > 0)
      ? [...STATE.selectedSources]
      : ['pubmed', 'epmc'];
    STATE.selectedSources = selectedSources;
    STATE.rawSourceCounts = null;
    STATE.failedEngines = [];
    STATE.retractedExcludedCount = 0;
    STATE.retractedRecords = [];
    STATE.timings = null;
    STATE.sourceStatuses = {};
    selectedSources.forEach(s => {
      STATE.sourceStatuses[s] = { state: 'searching', count: 0, label: 'searching' };
    });
    renderSourceStatusChips(STATE.sourceStatuses, true);

    const s2Key = S2_API_KEY || '';
    const engineName = getActiveDatabasesLabel(selectedSources, { rawCounts: null });
    const filters = getStep1QueryFilters();
    filters.yearRange = yearRange;
    STATE.queryFilters = filters;
    const qp = typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null;
    STATE.queryPlan = qp ? qp.buildQueryPlan(topic, { filters }) : null;
    const customQueries = {};
    const advPubmedEl = document.getElementById('adv-query-pubmed');
    const advEpmcEl = document.getElementById('adv-query-epmc');
    const advOaEl = document.getElementById('adv-query-openalex');
    const advCrEl = document.getElementById('adv-query-crossref');
    const advSchEl = document.getElementById('adv-query-scholar');
    if (advPubmedEl && advPubmedEl.dataset?.userEdited === 'true' && advPubmedEl.value.trim()) customQueries.pubmed = advPubmedEl.value.trim();
    if (advEpmcEl && advEpmcEl.dataset?.userEdited === 'true' && advEpmcEl.value.trim()) customQueries.epmc = advEpmcEl.value.trim();
    if (advOaEl && advOaEl.dataset?.userEdited === 'true' && advOaEl.value.trim()) customQueries.openalex = advOaEl.value.trim();
    if (advCrEl && advCrEl.dataset?.userEdited === 'true' && advCrEl.value.trim()) customQueries.crossref = advCrEl.value.trim();
    if (advSchEl && advSchEl.dataset?.userEdited === 'true' && advSchEl.value.trim()) customQueries.scholar = advSchEl.value.trim();
    STATE.customQueries = customQueries;
    const queryOpts = { queryPlan: STATE.queryPlan, filters, customQueries };

    setProc(`Querying ${engineName}…`, `Query: "${topic}" · Target: ${pgSize} papers · Last ${yearRange<99?yearRange+' years':'all time'}`, 15);

    const partialRawResults = [];
    let showedProgressiveStep3 = false;
    let completedSourcesCount = 0;

    const onSourceDone = (key, update) => {
      if (signal?.aborted) return;
      completedSourcesCount++;
      if (update.status === 'done') {
        const resArr = update.results || [];
        STATE.sourceStatuses[key] = { state: 'done', count: resArr.length, label: `done ${resArr.length}` };
        if (resArr.length > 0) {
          partialRawResults.push(...resArr);
          const { unique: partialUnique, dupCount: partialDups, mergedCount: partialMerged } = deduplicatePapers(partialRawResults);
          const { selected: partialSelected } = balanceAndCapRatio(partialUnique, pgSize, selectedSources);
          STATE.papers = partialSelected;
          STATE.duplicatesRemoved = partialDups;
          STATE.mergedCrossEngine = partialMerged;
          STATE.validations = partialSelected.map(p => {
            if (p.pmid && (p.source === 'epmc' || p.source === 'pubmed' || p.sources?.includes('Europe PMC'))) {
              return { valid: true, status: 'PMID (source)', method: 'pmid_source', hitCount: 1, cached: false };
            }
            return { valid: false, status: 'Checking…', hitCount: 0, cached: false };
          });
          STATE.relevance = [];
          STATE.relevanceDetails = [];
          partialSelected.forEach(p => {
            const relObj = scoreHeuristicRelevance(p, topic);
            STATE.relevance.push(relObj.score);
            STATE.relevanceDetails.push(relObj);
          });
          renderPaperCards();
          renderStep3ScholarLink();
          if (!showedProgressiveStep3) {
            showedProgressiveStep3 = true;
            setStep(3);
            showSection('step-3');
          }
        }
      } else {
        const err = update.error;
        const msg = err?.message || '';
        if (err?.isTimeout || err?.name === 'TimeoutError' || /timed out/i.test(msg)) {
          STATE.sourceStatuses[key] = { state: 'timed_out', count: 0, label: 'timed out' };
        } else if (err?.status === 429 || /429|rate.?limit/i.test(msg)) {
          STATE.sourceStatuses[key] = { state: 'rate_limited', count: 0, label: 'rate-limited' };
        } else {
          STATE.sourceStatuses[key] = { state: 'failed', count: 0, label: 'failed' };
        }
      }
      const stillSearching = completedSourcesCount < selectedSources.length;
      renderSourceStatusChips(STATE.sourceStatuses, stillSearching);
      const progPct = 15 + Math.round((completedSourcesCount / selectedSources.length) * 25);
      setProc(`Querying ${engineName}…`, formatSourceCountsSummary(selectedSources, Object.fromEntries(selectedSources.map(k => [k, STATE.sourceStatuses[k]?.count || 0])), []), progPct);
    };

    const tSearchStart = Date.now();
    const [mainFetchRes, guidelineFetchRes] = await Promise.all([
      fetchPapers(topic, pgSize, yearRange, signal, selectedSources, s2Key, onSourceDone, queryOpts),
      fetchGuidelines(topic, yearRange, signal, selectedSources, queryOpts).catch(() => ({ guidelines: [] }))
    ]);
    const { results: rawPrimaryResults, hitCount, sourceCounts, resultsBySource, failedEngines, retractedRecords: fetchRetracted } = mainFetchRes;
    const fetchedGuidelines = Array.isArray(guidelineFetchRes?.guidelines) ? guidelineFetchRes.guidelines : [];
    STATE.reportingStandards = Array.isArray(guidelineFetchRes?.reportingStandards) ? guidelineFetchRes.reportingStandards : [];
    const results = fetchedGuidelines.length > 0 ? rawPrimaryResults.concat(fetchedGuidelines) : rawPrimaryResults;
    const searchMs = Date.now() - tSearchStart;

    STATE.rawSourceCounts = sourceCounts || { pubmed: 0, epmc: 0, s2: 0, crossref: 0, openalex: 0 };
    STATE.failedEngines = Array.isArray(failedEngines) ? failedEngines : [];

    // ── Dedupe & Balance ───────────────────────────────────────────
    const tDedupeStart = Date.now();
    const { unique, dupCount, mergedCount, retractedRecords: dedupeRetracted } = deduplicatePapers(results);
    const glMod = typeof SciDraftGuidelines !== 'undefined' ? SciDraftGuidelines : null;
    STATE.guidelineRecords = unique.filter(u => u && (u.isGuideline || classifyStudyDesign(u).name === 'Guideline / Consensus')).map(g => {
      g.isGuideline = true;
      g.guidelineCurrency = g.guidelineCurrency || (glMod ? glMod.checkGuidelineCurrency(g) : null);
      return g;
    });
    const allRetractedMap = new Map();
    [...(fetchRetracted || []), ...(dedupeRetracted || [])].forEach(r => {
      if (!r) return;
      const key = r.pmid ? `pmid:${r.pmid}` : (r.doi ? `doi:${r.doi}` : (r.title || Math.random()));
      if (!allRetractedMap.has(key)) allRetractedMap.set(key, r);
    });
    STATE.retractedRecords = [...allRetractedMap.values()];
    STATE.retractedExcludedCount = STATE.retractedRecords.length;
    const { selected, stats } = balanceAndCapRatio(unique, pgSize, selectedSources);
    const dedupeMs = Date.now() - tDedupeStart;

    STATE.papers = selected;
    STATE.duplicatesRemoved = dupCount;
    STATE.mergedCrossEngine = mergedCount;
    STATE.ratioStats = stats;
    STATE.sourceCounts = {
      pubmed: stats.pubmedOnlyCount || 0,
      epmc: stats.epmcOnlyCount || 0,
      s2: stats.s2OnlyCount || 0,
      crossref: stats.crossrefOnlyCount || 0,
      openalex: stats.openalexOnlyCount || 0,
      ...(selectedSources.includes('scholar') ? { scholar: stats.scholarOnlyCount || 0, rawScholar: sourceCounts?.scholar || 0 } : {}),
      merged: stats.bothCount || 0,
      both: stats.bothCount || 0,
      rawPubmed: sourceCounts?.pubmed || 0,
      rawEpmc: sourceCounts?.epmc || 0,
      rawS2: sourceCounts?.s2 || 0,
      rawCrossref: sourceCounts?.crossref || 0,
      rawOpenAlex: sourceCounts?.openalex || 0
    };

    if(!STATE.papers.length){
      throw new Error(`No papers found for "${topic}" in the selected search engine and year range.`);
    }

    const activeEngineName = getActiveDatabasesLabel(selectedSources);
    const sourceSummary = formatSourceCountsSummary(selectedSources, sourceCounts, failedEngines);
    const mergeText = mergedCount > 0 ? ` · ${mergedCount} cross-engine match${mergedCount===1?'':'es'} unified` : '';
    const ratioText = stats.deficitTransferred > 0 ? ` · Auto-reallocated ${stats.deficitTransferred} deficit paper${stats.deficitTransferred===1?'':'s'}` : '';
    setProc(`Found ${hitCount} records (${sourceSummary}) · Deduplicated (${dupCount} duplicate${dupCount===1?'':'s'} removed${mergeText}) · Balanced to target ${STATE.papers.length} papers in unified container${ratioText}…`, `${sourceSummary} · Enriching & verifying ${STATE.papers.length} papers`, 45);

    // ── Batched Enrich + Metadata + Validation ─────────────────────
    const tEnrichStart = Date.now();
    await enrichPapersMetadata(STATE.papers, signal);
    const confirmedPmids = await batchFetchPubmedMetadata(STATE.papers, signal);
    STATE.enrichmentStats = await enrichBatchMetadataAndAbstracts(STATE.papers, signal);
    STATE.validations = await validatePapersBatch(STATE.papers, signal, confirmedPmids, STATE.enrichmentStats);

    // Label identifier-less Scholar records as "Unverified – grey literature" and exclude from manuscript by default
    STATE.papers.forEach((p, idx) => {
      if (!p) return;
      const val = STATE.validations[idx];
      const hasDoi = Boolean(normalizeDoi(p.doi || ''));
      const hasPmid = Boolean(p.pmid && String(p.pmid).trim());
      const fromScholar = p.source === 'scholar' || (Array.isArray(p.sources) && p.sources.includes('Google Scholar'));
      if (fromScholar && !hasDoi && !hasPmid && (!val || !val.valid)) {
        STATE.validations[idx] = {
          valid: false,
          status: 'Unverified – grey literature',
          method: 'grey_literature',
          hitCount: 0,
          cached: false
        };
        p.excluded = true;
        p.excludedReason = 'Unverified – grey literature';
      }
    });

    const enrichMs = Date.now() - tEnrichStart;

    const verifiedCount = STATE.validations.filter(v => v && v.valid).length;
    setProc(`Identifier check complete: ${verifiedCount}/${STATE.papers.length} with PMID/DOI`, 'Computing relevance scores…', 80);

    // Check for partial validation failures to show warning banner on Step 3
    const valAlert = document.getElementById('partial-validation-alert');
    if (valAlert) {
      const unverifiedCount = STATE.papers.length - verifiedCount;
      if (unverifiedCount > 0) {
        valAlert.className = 'alert-box alert-warn';
        const verifierName = getActiveDatabasesLabel(selectedSources);
        const detailMsg = `${verifierName} verified ${verifiedCount} of ${STATE.papers.length} papers. ${unverifiedCount} paper(s) could not be matched to a PMID or DOI registry record.`;
        valAlert.innerHTML = `
          <div class="alert-title">⚠️ Partial Reference Validation Notice</div>
          <div class="alert-reason"><strong>Validation Summary:</strong> ${esc(detailMsg)}</div>
          <div class="alert-advice">💡 All ${STATE.papers.length} retrieved papers are preserved and included in your review draft. Unverified citations should be checked manually before submission.</div>
        `;
        valAlert.classList.remove('hidden');
      } else {
        valAlert.classList.add('hidden');
      }
    }

    // ── Two-Stage Screening & Relevance Ranking (P09) ────────────────
    const tScoreStart = Date.now();
    const ANIMAL_RE = /\b(bovine|cattle|cows?|heifers?|porcine|pigs?|swine|ovine|sheep|ewes?|equine|mares?|horses?|canine|dogs?|feline|caprine|goats?|mice|mouse|murine|rats?|rabbits?|zebrafish|primates?|macaques?|veterinary)\b/i;
    const HUMAN_RE = /\b(women|men|patients?|couples?|human|participants?|infertile (?:women|men|couples)|volunteers?)\b/i;
    const topicMentionsAnimals = ANIMAL_RE.test(topic);
    const isNonHumanStudy = (paper) => {
      const text = `${paper.title || ''} ${paper.abstract || ''}`;
      const mesh = (paper.meshTerms || []).join(' | ');
      const meshAnimalOnly = /\bAnimals\b/.test(mesh) && !/\bHumans\b/.test(mesh);
      return (ANIMAL_RE.test(paper.title || '') || meshAnimalOnly || (ANIMAL_RE.test(text) && !HUMAN_RE.test(text)));
    };
    const scoredEntries = STATE.papers.map((p, idx) => {
      const relObj = scoreHeuristicRelevance(p, topic);
      const val = STATE.validations[idx];
      const hasEmptyAbstractCoreMatch = !(p && p.abstract && String(p.abstract).trim()) && relObj.detectedConceptsCount >= 2 && (relObj.titleMatch >= 50 || relObj.meshMatch >= 50);
      // Guidelines are screened like every other record: a guideline that misses a required topic
      // concept is moved to the restorable "Excluded by screening" drawer instead of being auto-included.
      const curYear = new Date().getFullYear();
      if (p && !p.excluded && p.isGuideline && yearRange < 99 && Number(p.year) && Number(p.year) < curYear - yearRange) {
        p.excluded = true;
        p.excludedByScreening = true;
        p.excludedReason = `Outside the selected ${yearRange}-year publication window (${p.year})`;
      }
      // Guidelines rarely use study-type wording ("prediction", free-text leftovers such as
      // "decision-making"), so for them only the topic's domain concepts are mandatory.
      const planConcepts = (STATE.queryPlan && Array.isArray(STATE.queryPlan.concepts)) ? STATE.queryPlan.concepts : [];
      const isOptionalForGuideline = label => {
        const c = planConcepts.find(pc => pc && (pc.label === label || pc.matchedTrigger === label));
        return Boolean(c && (c.fromPack === false || /prediction|prognos|outcome/i.test(c.id || '')));
      };
      const baseMissing = Array.isArray(relObj.missingRequired) ? relObj.missingRequired : (relObj.missingConcepts || []);
      const blockingMissing = baseMissing.filter(lbl => !(p && p.isGuideline && isOptionalForGuideline(lbl)));
      // Animal / veterinary studies are not evidence for a human clinical question unless the topic asks about animals.
      if (p && !p.excluded && !topicMentionsAnimals && isNonHumanStudy(p)) {
        p.excluded = true;
        p.excludedByScreening = true;
        p.excludedReason = 'Non-human (animal) study — not direct evidence for a human clinical question';
      }
      if (p && !p.excluded && !hasEmptyAbstractCoreMatch && relObj.totalConcepts >= 2 && blockingMissing.length > 0) {
        p.excluded = true;
        p.excludedByScreening = true;
        p.excludedReason = `Missing required concept(s): ${blockingMissing.join(', ')}`;
      }
      return { paper: p, val, relObj };
    });

    // Stage 2: Rank included papers first (relevance -> evidence level -> citations), then excluded
    scoredEntries.sort((a, b) => {
      const aExc = a.paper && a.paper.excluded ? 1 : 0;
      const bExc = b.paper && b.paper.excluded ? 1 : 0;
      if (aExc !== bExc) return aExc - bExc;
      if ((b.relObj.score || 0) !== (a.relObj.score || 0)) {
        return (b.relObj.score || 0) - (a.relObj.score || 0);
      }
      if ((b.relObj.evidenceBoost || 0) !== (a.relObj.evidenceBoost || 0)) {
        return (b.relObj.evidenceBoost || 0) - (a.relObj.evidenceBoost || 0);
      }
      return (Number(b.paper && b.paper.citedBy) || 0) - (Number(a.paper && a.paper.citedBy) || 0);
    });

    STATE.papers = scoredEntries.map(e => e.paper);
    STATE.validations = scoredEntries.map(e => e.val);
    STATE.relevance = scoredEntries.map(e => e.relObj.score);
    STATE.relevanceDetails = scoredEntries.map(e => e.relObj);

    // Only guidelines that survived screening count as retrieved guidance for this question.
    STATE.guidelineRecords = (STATE.guidelineRecords || []).filter(g => g && !g.excluded);
    const screenedOutCount = STATE.papers.filter(x => x && x.excludedByScreening).length;
    const greyOutCount = STATE.papers.filter(x => x && x.excluded && x.excludedReason === 'Unverified – grey literature').length;
    const finalIncludedCount = STATE.papers.filter(x => x && !x.excluded).length;
    STATE.prismaCounts = {
      // 'identified' = records actually retrieved; total database matches are reported separately.
      identified: results.length,
      databaseHits: Math.max(results.length, Number(hitCount) || 0),
      retrieved: results.length,
      deduplicated: unique.length,
      selectedPool: STATE.papers.length,
      excludedByScreening: screenedOutCount,
      excludedByGreyLit: greyOutCount,
      screenedPassed: STATE.papers.length - screenedOutCount,
      included: finalIncludedCount
    };

    const scoreMs = Date.now() - tScoreStart;
    const totalMs = Date.now() - tPipelineStart;
    STATE.timings = { searchMs, dedupeMs, enrichMs, scoreMs, totalMs };
    renderStep2StageTimings(STATE.timings);
    console.log('[SciDraft Pipeline Timings]', STATE.timings);

    // ── Final Render Step 3 ────────────────────────────────────────
    lastRemovedPaper = null;
    const remNotice = document.getElementById('step3-remove-notice');
    if(remNotice) remNotice.classList.add('hidden');
    renderSourceStatusChips(STATE.sourceStatuses, false);
    const srcBanner = document.getElementById('step3-source-banner');
    if (srcBanner) {
      const hasFailure = STATE.failedEngines && STATE.failedEngines.length > 0;
      const es = STATE.enrichmentStats;
      const enrichNote = (es && es.fieldsFilled > 0)
        ? `<div class="alert-advice">🧩 Metadata enrichment filled ${es.fieldsFilled} field(s) (biblio: ${es.biblioFieldsFilled}, abstracts: ${es.abstractsFilled}, update/retraction checks: ${es.updatesFlagged}).</div>`
        : '';
      srcBanner.className = `alert-box ${hasFailure ? 'alert-warn' : 'alert-info'}`;
      srcBanner.style.marginBottom = '14px';
      srcBanner.innerHTML = `
        <div class="alert-title">${hasFailure ? '⚠️' : '🌐'} Literature Database Harvest Summary</div>
        <div class="alert-reason">${esc(sourceSummary)}</div>
        ${enrichNote}
        ${hasFailure ? `<div class="alert-advice">💡 Synthesis and Methods reflect only the databases that returned records (${esc(activeEngineName)}).</div>` : ''}
      `;
      srcBanner.classList.remove('hidden');
    }
    renderStep3ScholarLink();
    renderStep3GuidelinesPanel();
    setArticleType(getDefaultArticleType(topic));
    renderPaperCards();

    setStep(3);
    showSection('step-3');
    setProc('Complete','',100);

  } catch(err){
    setBtnLoading(false);
    const errInfo = classifyPipelineError(err, topic, pgSize, yearRange);
    showStep2Error(errInfo);
    return;
  }

  setBtnLoading(false);
}

// ═══════════════════════════════════════════════════════════════
// KEY HANDLER
// ═══════════════════════════════════════════════════════════════
if (typeof document !== 'undefined') {
  const topicInputEl = document.getElementById('topic-input');
  if (topicInputEl) {
    topicInputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runPipeline(); }
    });
  }
  refreshAdvancedQueryPreview();
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('DOMContentLoaded', () => {
    ensureAppConfigLoaded();
    installIconReplacer(document.body);
  });
  if (typeof document !== 'undefined' && document.readyState !== 'loading' && document.body) {
    installIconReplacer(document.body);
  }
}
if (typeof window !== 'undefined' && window.location && /^https?:/i.test(window.location.protocol) && typeof fetch === 'function') {
  fetch('lib/synonym-packs.json').then(r => r.ok ? r.json() : null).then(data => {
    if (data && typeof SciDraftQuery !== 'undefined' && SciDraftQuery) {
      SciDraftQuery.setSynonymPackData(data);
      refreshAdvancedQueryPreview();
    }
  }).catch(() => {});
  fetch('lib/guideline_bodies.json').then(r => r.ok ? r.json() : null).then(glData => {
    if (glData && typeof SciDraftGuidelines !== 'undefined' && SciDraftGuidelines) {
      SciDraftGuidelines.setRegistryData(glData);
    }
  }).catch(() => {});
}

// Expose handlers on window for inline DOM event attributes & debugging
if (typeof window !== 'undefined') {
  Object.assign(window, {
    STATE, APP_CONFIG,
    ensureAppConfigLoaded, applyScholarAvailabilityUI,
    toggleSearchSource, selectAllSearchSources, updateSourceOptionsUI,
    setTopic, selectYear, selectPaperCount, setStep, showSection, setProc, setBtnLoading, switchTab, resetApp,
    clearStep1Alert, showStep1Alert, showStep2Error, classifyPipelineError,
    cancelPipeline, retrySearch, reducePapersAndRetry, expandToAllTimeAndRetry, returnToStep1FromError,
    getStep1QueryFilters, markQueryEdited, resetAdvancedQueries, refreshAdvancedQueryPreview, copySearchStrategy,
    renderSourceStatusChips, renderStep3ScholarLink, renderStep3GuidelinesPanel, renderPaperCards,
    renderStep3PrismaBanner, renderScreeningDrawer, restoreFromScreening, restoreAllFromScreening,
    togglePaperInclusion, bulkSetInclusion, excludeLowRelevance, setStep3Filter,
    openPaperEvaluationModal, closeEvaluationModal, handleModalKeydown,
    toggleStickyMoreMenu, renderStep2StageTimings, removePaper, undoRemovePaper, setCardView,
    setCitationStyle, setArticleType, renderPaperPreview, renderReferencesTab, renderRelevanceTab, renderReviewTab,
    goToStep4, exportPaperWord, exportPaperPDF, exportReferencesPDF, runPipeline,
    PaperGenerator, PaperReviewEngine
  });
}

export {
  STATE, APP_CONFIG, setState,
  applyScholarAvailabilityUI, refreshAdvancedQueryPreview, getStep1QueryFilters,
  markQueryEdited, resetAdvancedQueries,
  runPipeline, goToStep4, resetApp,
  renderPaperCards, renderPaperPreview, renderReferencesTab, renderRelevanceTab, renderReviewTab,
  setCitationStyle, setArticleType, restoreFromScreening, restoreAllFromScreening,
  togglePaperInclusion, bulkSetInclusion, excludeLowRelevance, setStep3Filter,
  removePaper, undoRemovePaper, switchTab, toggleStickyMoreMenu, renderStep2StageTimings,
  openPaperEvaluationModal, closeEvaluationModal, handleModalKeydown,
  exportPaperWord, exportPaperPDF, exportReferencesPDF,
  PaperGenerator, PaperReviewEngine
};
