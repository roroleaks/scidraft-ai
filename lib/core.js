/**
 * SciDraft AI — Core Logic Engine (lib/core.js)
 * 
 * Provides unified, pure implementation of:
 * 1. Query Hardening & Lucene Escaping
 * 2. Bibliographic Normalization & Compound Author Parsing
 * 3. Title Canonical Fingerprinting & Entity Decoding
 * 4. Study Design & CEBM Evidence Hierarchy Classification
 * 5. Multi-Source Consensus Deduplication & Ratio Balancing
 * 6. Academic Citation Formatting (Vancouver ICMJE, APA 7th, Harvard)
 * 7. Typographical Punctuation Placement & Paragraph Tokenization
 * 8. Asynchronous Rate-Limited Queue Controller
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SciDraftCore = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ─────────────────────────────────────────────────────────────
  // 1. QUERY HARDENING & LUCENE ESCAPING
  // ─────────────────────────────────────────────────────────────
  function escapeLuceneQuery(str) {
    if (!str || typeof str !== 'string') return '';
    return str.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');
  }

  function cleanQueryKeywords(topic) {
    if (!topic) return '';
    return topic
      .replace(/\b(role\s+of|the\s+role\s+of|effect\s+of|impact\s+of|efficacy\s+of|comparison\s+of|compared\s+with|versus|vs\.?|in\s+the|in|of|and|for|with|a|an|the)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ─────────────────────────────────────────────────────────────
  // 2. AUTHOR NORMALIZATION & COMPOUND SURNAME PARSING
  // ─────────────────────────────────────────────────────────────
  const COMPOUND_SURNAME_PREFIXES = new Set([
    'van', 'von', 'de', 'der', 'di', 'al-', 'el-', 'da', 'del', 'della', 'du', 'la', 'le', 'ter', 'ten'
  ]);

  const CORPORATE_AUTHOR_REGEX = /\b(Society|Organization|Association|Committee|Group|Collaborative|Consortium|Working Group|College|Task Force|Network|Initiative|Faculty|Institute|SMFM|ACOG|WHO|CDC|NIH|NICE|RCOG)\b/i;

  function normalizeAuthorName(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let name = raw.replace(/<[^>]+>/g, '').trim();
    if (!name) return '';

    // Corporate / Institutional author check
    const parenMatch = name.match(/^(.*?)\s*(\([A-Za-z0-9\s-]+\))$/);
    if (parenMatch && CORPORATE_AUTHOR_REGEX.test(parenMatch[1])) {
      return name;
    }
    if (CORPORATE_AUTHOR_REGEX.test(name)) {
      return name;
    }

    if (name.includes(',')) {
      const parts = name.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const surname = parts[0];
        const initials = parts.slice(1).join(' ')
          .replace(/[.,]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .split(' ')
          .map(w => w.charAt(0).toUpperCase())
          .join('');
        return `${surname} ${initials}`.trim();
      }
    }

    const tokens = name.replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
    if (tokens.length === 1) return tokens[0];

    const isInitial = t => /^[A-Z]$/i.test(t);
    const trailingInitials = [];
    while (tokens.length > 1 && isInitial(tokens[tokens.length - 1])) {
      trailingInitials.unshift(tokens.pop().toUpperCase());
    }
    if (trailingInitials.length > 0) {
      return `${tokens.join(' ')} ${trailingInitials.join('')}`.trim();
    }

    let pIndex = -1;
    for (let i = tokens.length - 2; i >= 0; i--) {
      const lower = tokens[i].toLowerCase();
      if (COMPOUND_SURNAME_PREFIXES.has(lower) || lower.endsWith('-')) {
        pIndex = i;
      } else {
        if (pIndex !== -1) break;
      }
    }

    if (pIndex !== -1) {
      const surname = tokens.slice(pIndex).join(' ');
      const given = tokens.slice(0, pIndex);
      const initials = given.map(w => w.charAt(0).toUpperCase()).join('');
      return initials ? `${surname} ${initials}` : surname;
    }

    const surname = tokens[tokens.length - 1];
    const given = tokens.slice(0, tokens.length - 1);
    const initials = given.map(w => w.charAt(0).toUpperCase()).join('');
    return initials ? `${surname} ${initials}` : surname;
  }

  function parseAuthorsList(authorsStr) {
    if (!authorsStr || authorsStr === 'Unknown Authors') return [];
    const rawList = authorsStr.split(/\s*;\s*|\s*,\s*(?=[A-Z][a-z]+|\b(?:van|von|de|al-|el-)\b)/);
    const list = rawList.map(a => a.trim()).filter(Boolean);
    if (!list.length) return [];

    return list.map(raw => {
      const norm = normalizeAuthorName(raw);
      const lastSpace = norm.lastIndexOf(' ');
      if (lastSpace > 0) {
        return {
          full: norm,
          surname: norm.substring(0, lastSpace),
          initials: norm.substring(lastSpace + 1)
        };
      }
      return { full: norm, surname: norm, initials: '' };
    });
  }

  // ─────────────────────────────────────────────────────────────
  // 3. HTML ENTITIES, FINGERPRINTING & DOI NORMALIZATION
  // ─────────────────────────────────────────────────────────────
  const GREEK_ENTITY_MAP = {
    'alpha': 'alpha', 'beta': 'beta', 'gamma': 'gamma', 'delta': 'delta',
    'epsilon': 'epsilon', 'zeta': 'zeta', 'eta': 'eta', 'theta': 'theta',
    'iota': 'iota', 'kappa': 'kappa', 'lambda': 'lambda', 'mu': 'mu',
    'nu': 'nu', 'xi': 'xi', 'omicron': 'omicron', 'pi': 'pi',
    'rho': 'rho', 'sigma': 'sigma', 'tau': 'tau', 'upsilon': 'upsilon',
    'phi': 'phi', 'chi': 'chi', 'psi': 'psi', 'omega': 'omega',
    'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta',
    'ε': 'epsilon', 'ζ': 'zeta', 'η': 'eta', 'θ': 'theta',
    'ι': 'iota', 'κ': 'kappa', 'λ': 'lambda', 'μ': 'mu',
    'ν': 'nu', 'ξ': 'xi', 'ο': 'omicron', 'π': 'pi',
    'ρ': 'rho', 'σ': 'sigma', 'ς': 'sigma', 'τ': 'tau',
    'υ': 'upsilon', 'φ': 'phi', 'χ': 'chi', 'ψ': 'psi',
    'ω': 'omega', 'Ω': 'omega'
  };

  // T-10: Decodes HTML entities cleanly without mutating literal '&' to ' and '
  function decodeHtmlEntities(str) {
    if (!str) return '';
    return str
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'")
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  // T-10: Dedicated normalizer for fingerprint deduplication where '&' equals 'and'
  function fingerprintNormalize(str) {
    if (!str) return '';
    return decodeHtmlEntities(str)
      .replace(/\s*&\s*|\s+and\s+/gi, ' and ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function canonicalTitleFingerprint(title) {
    if (!title || typeof title !== 'string') return '';
    let s = fingerprintNormalize(title);
    s = s.replace(/<\/?[a-z0-9]+(?:\s+[^>]*)?>/gi, ' ');
    s = s.normalize('NFKD');
    s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
    s = s.replace(/[\u00A0\u202F\u2007\u2009\u200A]/g, ' ');
    s = s.replace(/[\u2018\u2019\u201A\u201B\u2032\u0060\u00B4]/g, "'");
    s = s.replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"');
    s = s.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, ' ');

    s = s.replace(/&([a-zA-Z]+);/g, (m, entity) => {
      const lower = entity.toLowerCase();
      return GREEK_ENTITY_MAP[lower] ? ` ${GREEK_ENTITY_MAP[lower]} ` : ' ';
    });

    s = s.replace(/[\u0370-\u03FF]/g, (char) => {
      return GREEK_ENTITY_MAP[char] ? ` ${GREEK_ENTITY_MAP[char]} ` : char;
    });

    s = s.toLowerCase();
    s = s.replace(/[^a-z0-9]/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function normalizeDoi(doi) {
    if (!doi || typeof doi !== 'string') return '';
    let d = doi.trim().toLowerCase();
    d = d.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    d = d.replace(/^doi:?\s*\/?/i, '');
    return d.trim();
  }

  // ─────────────────────────────────────────────────────────────
  // 4. STUDY DESIGN & CEBM EVIDENCE HIERARCHY
  // ─────────────────────────────────────────────────────────────
  // T-05: Returns explicit numeric level: 1 | 2 | 3 | 4 | 5
  function getCEBMTier(designName) {
    const d = (designName || '').toLowerCase();
    if (/\b(systematic review|meta-analysis|meta-analytic|umbrella review|guideline|cpg)\b/.test(d)) {
      return {
        level: 1,
        tier: 'Level 1',
        title: 'Level 1 · Highest Evidentiary Hierarchy',
        desc: 'Systematic reviews, meta-analyses, and clinical practice guidelines synthesizing multiple randomized trials with low risk of bias.',
        color: '#047857',
        bg: '#ecfdf5',
        border: '#a7f3d0'
      };
    }
    if (/\b(randomized|rct|controlled trial|clinical trial)\b/.test(d)) {
      return {
        level: 2,
        tier: 'Level 2',
        title: 'Level 2 · High Evidentiary Hierarchy',
        desc: 'Individual randomized controlled trials with robust blinding, allocation concealment, and prospective experimental control.',
        color: '#0d9488',
        bg: '#f0fdfa',
        border: '#99f6e4'
      };
    }
    if (/\b(cohort|prospective|retrospective|case-control|comparative|observational)\b/.test(d)) {
      return {
        level: 3,
        tier: 'Level 3',
        title: 'Level 3 · Moderate Evidentiary Hierarchy',
        desc: 'Controlled cohort or case-control observational studies investigating outcomes over longitudinal follow-up.',
        color: '#2563eb',
        bg: '#eff6ff',
        border: '#bfdbfe'
      };
    }
    if (/\b(cross-sectional|case series|case report|survey)\b/.test(d)) {
      return {
        level: 4,
        tier: 'Level 4',
        title: 'Level 4 · Descriptive Evidentiary Hierarchy',
        desc: 'Descriptive case series, cross-sectional analyses, or post-market surveillance without contemporaneous controls.',
        color: '#d97706',
        bg: '#fffbeb',
        border: '#fde68a'
      };
    }
    return {
      level: 5,
      tier: 'Level 5',
      title: 'Level 5 · Foundational & Scoping Evidence',
      desc: 'Narrative reviews, preclinical or laboratory models, study protocols, and consensus expert opinions.',
      color: '#64748b',
      bg: '#f8fafc',
      border: '#cbd5e1'
    };
  }

  function classifyStudyDesign(paper) {
    const title = (paper.title || '').toLowerCase();
    const abstract = (paper.abstract || '').toLowerCase();
    const pubType = Array.isArray(paper.pubType) ? paper.pubType.join(' ').toLowerCase() : (paper.pubType || '').toLowerCase();
    const text = `${title} ${abstract} ${pubType}`;

    let result = null;

    if (/\b(study protocol|trial protocol|protocol for a|protocol:)\b/.test(text) || /\bprotocol\b/.test(title) || pubType.includes('protocol')) {
      result = { name: 'Protocol', class: 'design-protocol', icon: '📜' };
    } else if (/\b(umbrella review|review of systematic reviews|overview of reviews)\b/.test(text)) {
      result = { name: 'Umbrella Review', class: 'design-meta', icon: '☔' };
    } else if (/\b(scoping review|scoping literature review|scoping study)\b/.test(text)) {
      result = { name: 'Scoping Review', class: 'design-review', icon: '🔭' };
    } else if (/\b(rapid review|rapid evidence assessment|rapid systematic review)\b/.test(text)) {
      result = { name: 'Rapid Review', class: 'design-review', icon: '⚡' };
    } else {
      const hasSysRev = /\b(systematic review|systematic literature review|systematically reviewed|prisma)\b/.test(text);
      const hasMeta = /\b(meta-analysis|meta-analytic|meta-regression|metaanalysis|pooled analysis)\b/.test(text);
      if (hasSysRev && hasMeta) {
        result = { name: 'Systematic Review and Meta-Analysis', class: 'design-meta', icon: '🔬' };
      } else if (hasMeta) {
        result = { name: 'Meta-Analysis', class: 'design-meta', icon: '📊' };
      } else if (hasSysRev) {
        result = { name: 'Systematic Review', class: 'design-meta', icon: '📑' };
      } else if (/\b(clinical practice guideline|clinical guideline|practice guideline|consensus statement|consensus recommendation|clinical guidance)\b/.test(text)) {
        result = { name: 'Clinical Practice Guideline', class: 'design-meta', icon: '📋' };
      } else if (/\b(randomized controlled trial|randomised controlled trial|randomized clinical trial|double-blind|placebo-controlled|\brct\b)\b/.test(text)) {
        result = { name: 'Randomized Controlled Trial', class: 'design-rct', icon: '🎲' };
      } else if (/\b(cohort study|prospective cohort|retrospective cohort|longitudinal study|follow-up study)\b/.test(text)) {
        result = { name: 'Cohort Study', class: 'design-obs', icon: '👥' };
      } else if (/\b(case-control study|case-referent study)\b/.test(text)) {
        result = { name: 'Case-Control Study', class: 'design-obs', icon: '🔍' };
      } else if (/\b(cross-sectional study|prevalence study|cross-sectional survey)\b/.test(text)) {
        result = { name: 'Cross-Sectional Study', class: 'design-obs', icon: '📐' };
      } else if (/\b(case report|case series)\b/.test(text)) {
        result = { name: 'Case Report / Series', class: 'design-obs', icon: '📋' };
      } else if (/\b(narrative review|literature review|scoping overview|state of the art|mini-review)\b/.test(text)) {
        result = { name: 'Narrative Review', class: 'design-review', icon: '📚' };
      } else {
        result = { name: 'Observational Study', class: 'design-obs', icon: '🔬' };
      }
    }

    const cebm = getCEBMTier(result.name);
    result.level = cebm.level;
    result.cebm = cebm;
    return result;
  }

  // ─────────────────────────────────────────────────────────────
  // 5. DEDUPLICATION & DEFICIT-BALANCED ORCHESTRATION
  // ─────────────────────────────────────────────────────────────
  function deduplicatePapers(rawPapers) {
    const seen = new Map();
    const normalizeTitleKey = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    for (const p of rawPapers) {
      const keys = [];
      if (p.doi) keys.push(`doi:${normalizeDoi(p.doi)}`);
      if (p.pmid) keys.push(`pmid:${String(p.pmid).trim()}`);
      if (p.s2PaperId) keys.push(`s2:${p.s2PaperId}`);
      const tk = normalizeTitleKey(p.title);
      if (tk.length >= 10) keys.push(`title:${tk.substring(0, 60)}`);

      let existing = null;
      for (const k of keys) {
        if (seen.has(k)) { existing = seen.get(k); break; }
      }

      if (existing) {
        if (!existing.sources) existing.sources = [existing.source === 's2' ? 'Semantic Scholar' : 'Europe PMC'];
        const incomingSource = p.sources ? p.sources[0] : (p.source === 'crossref' ? 'Crossref' : p.source === 'openalex' ? 'OpenAlex' : p.source === 's2' ? 'Semantic Scholar' : 'Europe PMC');
        if (!existing.sources.includes(incomingSource)) existing.sources.push(incomingSource);

        existing.source = 'multi';
        existing.badge = 'cross-verified';
        if (!existing.abstract && p.abstract) existing.abstract = p.abstract;
        if (!existing.doi && p.doi) existing.doi = p.doi;
        if (!existing.pmid && p.pmid) existing.pmid = p.pmid;
        if (!existing.citedBy && p.citedBy) existing.citedBy = p.citedBy;
        keys.forEach(k => seen.set(k, existing));
      } else {
        if (!p.sources) {
          p.sources = [p.source === 'crossref' ? 'Crossref' : p.source === 'openalex' ? 'OpenAlex' : p.source === 's2' ? 'Semantic Scholar' : 'Europe PMC'];
        }
        keys.forEach(k => seen.set(k, p));
      }
    }

    const unique = Array.from(new Set(seen.values()));
    return { uniquePapers: unique, duplicatesRemoved: rawPapers.length - unique.length };
  }

  function balanceAndCapRatio(uniquePapers, targetCount, selectedSources = ['epmc', 's2', 'crossref', 'openalex']) {
    const activeSources = (Array.isArray(selectedSources) && selectedSources.length > 0)
      ? selectedSources
      : ['epmc', 's2', 'crossref', 'openalex'];

    if (uniquePapers.length <= targetCount) {
      const selected = uniquePapers.slice(0, targetCount);
      return {
        selected,
        stats: {
          bothCount: selected.filter(p => (p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi').length,
          epmcOnlyCount: selected.filter(p => p.source === 'epmc').length,
          s2OnlyCount: selected.filter(p => p.source === 's2').length,
          crossrefOnlyCount: selected.filter(p => p.source === 'crossref').length,
          openalexOnlyCount: selected.filter(p => p.source === 'openalex').length,
          targetRequested: targetCount,
          finalCount: selected.length,
          deficitTransferred: 0
        }
      };
    }

    const multiPool = [];
    const singlePools = { epmc: [], s2: [], crossref: [], openalex: [] };

    for (const p of uniquePapers) {
      if ((p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi') {
        multiPool.push(p);
      } else {
        const s = p.source || 'epmc';
        if (singlePools[s]) singlePools[s].push(p);
        else multiPool.push(p);
      }
    }

    const ranker = (a, b) => (b.citedBy || 0) - (a.citedBy || 0) || (b.year || 0) - (a.year || 0);
    multiPool.sort(ranker);
    Object.values(singlePools).forEach(pool => pool.sort(ranker));

    const selected = [];
    const selectedMulti = multiPool.slice(0, targetCount);
    selected.push(...selectedMulti);

    let remaining = targetCount - selected.length;
    let deficitTransferred = 0;

    if (remaining > 0) {
      const activeSingles = activeSources.filter(s => singlePools[s]);
      let added = true;
      while (selected.length < targetCount && added) {
        added = false;
        for (const s of activeSingles) {
          if (selected.length < targetCount && singlePools[s].length > 0) {
            selected.push(singlePools[s].shift());
            added = true;
          }
        }
      }
    }

    return {
      selected,
      stats: {
        bothCount: selected.filter(p => (p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi').length,
        epmcOnlyCount: selected.filter(p => p.source === 'epmc').length,
        s2OnlyCount: selected.filter(p => p.source === 's2').length,
        crossrefOnlyCount: selected.filter(p => p.source === 'crossref').length,
        openalexOnlyCount: selected.filter(p => p.source === 'openalex').length,
        targetRequested: targetCount,
        finalCount: selected.length,
        deficitTransferred
      }
    };
  }

  // ─────────────────────────────────────────────────────────────
  // 6. CITATION FORMATTERS (Vancouver, APA, Harvard)
  // ─────────────────────────────────────────────────────────────
  function formatAuthorsVancouver(authorsStr) {
    if (!authorsStr || authorsStr === 'Unknown Authors') return 'Anonymous';
    const authors = parseAuthorsList(authorsStr);
    if (!authors.length) return 'Anonymous';
    if (authors.length <= 6) {
      return authors.map(a => a.full).join(', ');
    }
    return authors.slice(0, 6).map(a => a.full).join(', ') + ', et al.';
  }

  function formatVancouver(paper, num, opts = {}) {
    const { htmlLinks = false } = opts;
    let ref = num !== undefined ? `${num}. ` : '';
    ref += `${formatAuthorsVancouver(paper.authors)}. `;

    const title = (paper.title || '').replace(/\.$/, '');
    if (title) ref += `${title}. `;

    const journal = paper.journal || '';
    if (journal) ref += `${journal}. `;

    const year = paper.year || new Date().getFullYear();
    const vol = paper.volume || '';
    const issue = paper.issue || '';
    const pages = paper.pages || '';

    if (year && vol && issue && pages) {
      ref += `${year};${vol}(${issue}):${pages}.`;
    } else if (year && vol && issue) {
      ref += `${year};${vol}(${issue}).`;
    } else if (year && vol && pages) {
      ref += `${year};${vol}:${pages}.`;
    } else if (year && vol) {
      ref += `${year};${vol}.`;
    } else if (year && pages) {
      ref += `${year}:${pages}.`;
    } else if (year) {
      ref += `${year}.`;
    }

    const doi = normalizeDoi(paper.doi);
    if (doi) {
      ref += htmlLinks
        ? ` doi:<a href="https://doi.org/${encodeURI(doi)}" target="_blank" rel="noopener">${doi}</a>.`
        : ` doi:${doi}.`;
    }

    if (paper.pmid) {
      ref += htmlLinks
        ? ` PMID:<a href="https://pubmed.ncbi.nlm.nih.gov/${encodeURI(paper.pmid)}/" target="_blank" rel="noopener">${paper.pmid}</a>.`
        : ` PMID:${paper.pmid}.`;
    }

    return ref.trim();
  }

  function formatAPA(paper, num) {
    let ref = num !== undefined ? `${num}. ` : '';
    const authors = parseAuthorsList(paper.authors);
    if (authors.length === 1) {
      ref += `${authors[0].surname}, ${authors[0].initials ? authors[0].initials + '.' : ''}`;
    } else if (authors.length === 2) {
      ref += `${authors[0].surname}, ${authors[0].initials ? authors[0].initials + '.' : ''}, & ${authors[1].surname}, ${authors[1].initials ? authors[1].initials + '.' : ''}`;
    } else if (authors.length > 2) {
      ref += `${authors[0].surname}, ${authors[0].initials ? authors[0].initials + '.' : ''}, et al.`;
    } else {
      ref += 'Anonymous';
    }
    if (!ref.trimEnd().endsWith('.')) ref += '.';
    ref += ` (${paper.year || 'n.d.'}).`;

    const title = (paper.title || '').replace(/\.$/, '');
    if (title) ref += ` ${title}.`;

    if (paper.journal) ref += ` ${paper.journal}.`;
    if (paper.doi) ref += ` https://doi.org/${normalizeDoi(paper.doi)}`;
    return ref.trim();
  }

  function formatHarvard(paper, num) {
    let ref = num !== undefined ? `${num}. ` : '';
    const authors = parseAuthorsList(paper.authors);
    if (authors.length === 1) {
      ref += `${authors[0].surname}, ${authors[0].initials}`;
    } else if (authors.length === 2) {
      ref += `${authors[0].surname}, ${authors[0].initials} and ${authors[1].surname}, ${authors[1].initials}`;
    } else if (authors.length > 2) {
      ref += `${authors[0].surname}, ${authors[0].initials} et al.`;
    } else {
      ref += 'Anonymous';
    }
    ref += ` ${paper.year || 'n.d.'}`;

    const title = (paper.title || '').replace(/\.$/, '');
    if (title) ref += `, '${title}'`;

    if (paper.journal) ref += `, ${paper.journal}`;
    if (paper.doi) ref += `, viewed ${new Date().getFullYear()}, <https://doi.org/${normalizeDoi(paper.doi)}>`;
    ref += '.';
    return ref.trim();
  }

  function formatInTextCitation(indices, style = 'vancouver', papers = []) {
    if (!indices || !indices.length) return '';
    const validIdxs = indices.filter(i => i >= 0 && i < papers.length);
    if (!validIdxs.length) return '';

    if (style === 'apa') {
      const parts = validIdxs.map(i => {
        const p = papers[i];
        const parsed = parseAuthorsList(p.authors);
        const yr = p.year || 'n.d.';
        if (parsed.length === 1) return `${parsed[0].surname}, ${yr}`;
        if (parsed.length === 2) return `${parsed[0].surname} & ${parsed[1].surname}, ${yr}`;
        return `${parsed[0]?.surname || 'Author'} et al., ${yr}`;
      });
      return `(${parts.join('; ')})`;
    } else if (style === 'harvard') {
      const parts = validIdxs.map(i => {
        const p = papers[i];
        const parsed = parseAuthorsList(p.authors);
        const yr = p.year || 'n.d.';
        if (parsed.length === 1) return `${parsed[0].surname} ${yr}`;
        if (parsed.length === 2) return `${parsed[0].surname} and ${parsed[1].surname} ${yr}`;
        return `${parsed[0]?.surname || 'Author'} et al. ${yr}`;
      });
      return `(${parts.join('; ')})`;
    } else {
      // Vancouver: Pure superscript digits with NO brackets
      return [...new Set(validIdxs.map(i => i + 1))].join(',');
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 7. TYPOGRAPHICAL REPOSITIONING & PARAGRAPH TOKENIZATION
  // ─────────────────────────────────────────────────────────────
  const UNICODE_SUPERSCRIPT_MAP = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
    '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
    ',': '˒', '-': '⁻'
  };

  function toUnicodeSuperscript(numStr) {
    if (!numStr) return '';
    return String(numStr).split('').map(ch => UNICODE_SUPERSCRIPT_MAP[ch] || ch).join('');
  }

  function repositionVancouverCitations(text) {
    if (!text || typeof text !== 'string') return '';
    let s = text;
    s = s.replace(/\[(\d+(?:,\s*\d+)*)\]\s*,?\s*\[(\d+(?:,\s*\d+)*)\]/g, '[$1,$2]');
    s = s.replace(/\s*\[(\d+(?:,\s*\d+)*)\]\s*([.,;:])/g, '$2[$1]');
    s = s.replace(/([.,;:])\s+\[(\d+(?:,\s*\d+)*)\]/g, '$1[$2]');
    s = s.replace(/([.,;:])\[(\d+(?:,\s*\d+)*)\]\s*\1/g, '$1[$2]');
    s = s.replace(/\s*(<sup\b[^>]*>[\d,]+<\/sup>)\s*([.,;:])/gi, '$2$1');
    s = s.replace(/([.,;:])\s+(<sup\b[^>]*>[\d,]+<\/sup>)/gi, '$1$2');
    s = s.replace(/([.,;:])(<sup\b[^>]*>[\d,]+<\/sup>)\s*\1/gi, '$1$2');
    return s;
  }

  function parseParagraphTokens(paraText, citationStyle = 'vancouver', papers = []) {
    const sourceText = citationStyle === 'vancouver' ? repositionVancouverCitations(paraText) : paraText;
    const regex = /\[(\d+(?:,\s*\d+)*)\]/g;
    const tokens = [];
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(sourceText)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({
          type: 'text',
          text: sourceText.substring(lastIndex, match.index)
        });
      }
      const rawNums = match[1];
      const parts = rawNums.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
      const zeroBased = parts.map(n => n - 1).filter(idx => idx >= 0 && idx < papers.length);
      const cleanNums = [...new Set(parts)].join(',');

      if (citationStyle === 'apa') {
        tokens.push({
          type: 'citation',
          style: 'apa',
          text: formatInTextCitation(zeroBased, 'apa', papers),
          nums: parts,
          cleanNums
        });
      } else if (citationStyle === 'harvard') {
        tokens.push({
          type: 'citation',
          style: 'harvard',
          text: formatInTextCitation(zeroBased, 'harvard', papers),
          nums: parts,
          cleanNums
        });
      } else {
        tokens.push({
          type: 'citation',
          style: 'vancouver',
          text: cleanNums,
          nums: parts,
          cleanNums
        });
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < sourceText.length) {
      tokens.push({
        type: 'text',
        text: sourceText.substring(lastIndex)
      });
    }

    return tokens;
  }

  function scoreHeuristicRelevance(paper, topic) {
    const t = (topic || '').toLowerCase().trim();
    const title = (paper.title || '').toLowerCase();
    const abs = (paper.abstract || '').toLowerCase();
    const terms = t.split(/\s+/).filter(w => w.length > 2);

    let titleHits = 0;
    let absHits = 0;
    terms.forEach(w => {
      if (title.includes(w)) titleHits++;
      if (abs.includes(w)) absHits++;
    });

    const titleMatch = terms.length ? Math.min(100, Math.round((titleHits / terms.length) * 100)) : 50;
    const absMatch = terms.length ? Math.min(100, Math.round((absHits / terms.length) * 100)) : 50;
    const currentYear = new Date().getFullYear();
    const recency = paper.year ? Math.max(0, Math.min(100, 100 - (currentYear - paper.year) * 5)) : 50;

    let score = Math.round(titleMatch * 0.45 + absMatch * 0.35 + recency * 0.20);
    const design = classifyStudyDesign(paper);
    if (design.level === 1) score = Math.min(100, score + 10);
    else if (design.level === 2) score = Math.min(100, score + 5);

    const explanations = [];
    if (titleMatch >= 75) explanations.push('🎯 High title match');
    if (absMatch >= 60) explanations.push('🔬 Strong abstract evidence');
    if (recency >= 80) explanations.push('📅 Recent publication');
    if (score < 50) explanations.push('⚠️ Weak match');

    return {
      score: Math.min(100, Math.max(10, score)),
      titleMatch,
      absMatch,
      recency,
      explanations
    };
  }

  // ─────────────────────────────────────────────────────────────
  // 8. ASYNC RATE-LIMITED QUEUE CONTROLLER
  // ─────────────────────────────────────────────────────────────
  class AsyncRateLimitedQueue {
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
      this.concurrency = hasS2Key ? Math.max(1, options.concurrency ?? 2) : 1;
      this.onProgress = options.onProgress || null;
      this.fetchImpl = options.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);

      this.consecutive429 = { epmc: 0, s2: 0, crossref: 0, default: 0 };
      this.circuitBreakers = { epmc: false, s2: false, crossref: false, default: false };
      this.fallbackProvider = null;

      this.lastDispatch = { epmc: 0, s2: 0, crossref: 0, default: 0 };
      this.pausedUntil = { epmc: 0, s2: 0, crossref: 0, default: 0, queue: 0 };
      this.chains = {
        epmc: Promise.resolve(),
        s2: Promise.resolve(),
        crossref: Promise.resolve(),
        default: Promise.resolve()
      };

      this.total = 0;
      this.completed = 0;
      this.verified = 0;
      this.apiErrors = 0;
      this.pendingQueue = [];
      this.isAborted = false;

      if (this.signal) {
        if (this.signal.aborted) {
          this.abort();
        } else {
          this.signal.addEventListener('abort', () => this.abort(), { once: true });
        }
      }
    }

    abort() {
      this.isAborted = true;
      this.pendingQueue = [];
      this.chains = {
        epmc: Promise.resolve(),
        s2: Promise.resolve(),
        crossref: Promise.resolve(),
        default: Promise.resolve()
      };
    }

    _sleep(ms) {
      return new Promise((resolve, reject) => {
        if (this.isAborted || this.signal?.aborted) {
          const err = (typeof DOMException !== 'undefined')
            ? new DOMException('Aborted', 'AbortError')
            : new Error('Aborted');
          err.name = 'AbortError';
          return reject(err);
        }
        const timer = setTimeout(() => {
          if (this.signal) this.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          const err = (typeof DOMException !== 'undefined')
            ? new DOMException('Aborted', 'AbortError')
            : new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (this.signal) {
          this.signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }

    pause(endpoint = 'queue', durationMs = 1000) {
      const until = Date.now() + durationMs;
      if (endpoint in this.pausedUntil) {
        this.pausedUntil[endpoint] = Math.max(this.pausedUntil[endpoint] || 0, until);
      } else {
        this.pausedUntil.queue = Math.max(this.pausedUntil.queue || 0, until);
      }
    }

    tripCircuitBreaker(endpoint) {
      if (endpoint in this.circuitBreakers) {
        this.circuitBreakers[endpoint] = true;
      }
      if (endpoint === 's2') {
        this.fallbackProvider = 'epmc';
      }
    }

    reportStatus(msg, data = {}) {
      if (typeof this.onProgress === 'function') {
        this.onProgress({
          statusMessage: msg,
          ...data
        });
      }
    }

    parseRetryAfter(response) {
      if (!response || !response.headers) return null;
      let val = null;
      if (typeof response.headers.get === 'function') {
        val = response.headers.get('retry-after') || response.headers.get('Retry-After');
      } else if (typeof response.headers === 'object') {
        val = response.headers['retry-after'] || response.headers['Retry-After'];
      }
      if (!val) return null;

      const sec = parseFloat(val);
      if (!isNaN(sec) && sec > 0) {
        return Math.min(30000, Math.round(sec * 1000));
      }
      const parsedDate = Date.parse(val);
      if (!isNaN(parsedDate)) {
        const delta = parsedDate - Date.now();
        if (delta > 0) return Math.min(30000, delta);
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

  return {
    escapeLuceneQuery,
    cleanQueryKeywords,
    COMPOUND_SURNAME_PREFIXES,
    CORPORATE_AUTHOR_REGEX,
    normalizeAuthorName,
    parseAuthorsList,
    decodeHtmlEntities,
    fingerprintNormalize,
    canonicalTitleFingerprint,
    normalizeDoi,
    getCEBMTier,
    classifyStudyDesign,
    deduplicatePapers,
    balanceAndCapRatio,
    formatAuthorsVancouver,
    formatVancouver,
    formatAPA,
    formatHarvard,
    formatInTextCitation,
    toUnicodeSuperscript,
    UNICODE_SUPERSCRIPT_MAP,
    repositionVancouverCitations,
    parseParagraphTokens,
    scoreHeuristicRelevance,
    AsyncRateLimitedQueue
  };
}));
