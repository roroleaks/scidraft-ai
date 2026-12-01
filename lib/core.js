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
    let QueryMod = null;
    try { QueryMod = require('./query.js'); } catch (_) {}
    module.exports = factory(QueryMod);
  } else {
    root.SciDraftCore = factory(root.SciDraftQuery || null);
  }
}(typeof self !== 'undefined' ? self : this, function (QueryModArg) {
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
      .replace(/\b(are\s+current|is\s+current|ready\s+for|ready\s+to|the\s+role\s+of|role\s+of|the\s+impact\s+of|impact\s+of|effect\s+of|effects\s+of|efficacy\s+of|comparison\s+of|compared\s+with|versus|vs\.?|in\s+the|current|ready|models?|outcomes?|in|of|and|for|with|a|an|the)\b/gi, ' ')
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

    // Recognize 1-4 uppercase Unicode initials at end (e.g., "Öz ÖF", "Smith JA")
    if (/^\p{Lu}{1,4}$/u.test(tokens[tokens.length - 1])) {
      const init = tokens.pop();
      return `${tokens.join(' ')} ${init}`.trim();
    }

    const isInitial = t => /^\p{Lu}$/u.test(t);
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
    const rawList = authorsStr.split(/\s*;\s*|\s*,\s*(?=[\p{Lu}]\p{L}+(?:\s+\p{Lu}{1,4}\b)?|\b(?:van|von|de|al-|el-)\b)/u);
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
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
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
  // P09 / OCEBM 2011: Evidence levels by question type (Therapy vs Diagnosis vs Prognosis)
  // Guidelines sit in their own standalone tier (never Level 1).
  // Diagnostic-accuracy & prediction-model studies sit on Diagnosis/Prognosis ladders (Level 2/3), never Level 5.
  function getCEBMTier(designName) {
    const d = (designName || '').toLowerCase();
    if (/\b(guideline|consensus|position statement|good practice|cpg)\b/.test(d)) {
      return {
        level: null,
        tier: 'Guideline / Consensus',
        questionType: 'Guideline',
        title: 'Guideline / Consensus · Society & Reporting Standard Tier',
        desc: 'Clinical practice guidelines, society position statements, and consensus recommendations (classified separately from primary/secondary study levels 1–5).',
        color: '#86198f',
        bg: '#fdf4ff',
        border: '#f0abfc'
      };
    }
    if (/\b(systematic review|meta-analysis|meta-analytic|umbrella review)\b/.test(d)) {
      return {
        level: 1,
        tier: 'Level 1',
        questionType: 'Synthesis',
        title: 'OCEBM 2011 Level 1 · Systematic Review / Meta-Analysis',
        desc: 'Systematic reviews and meta-analyses of randomized trials, inception cohorts, or cross-sectional diagnostic studies.',
        color: '#047857',
        bg: '#ecfdf5',
        border: '#a7f3d0'
      };
    }
    if (/\b(diagnostic accuracy|diagnostic test)\b/.test(d)) {
      return {
        level: 2,
        tier: 'Level 2',
        questionType: 'Diagnosis',
        title: 'OCEBM 2011 Level 2 · Diagnosis (Cross-Sectional Diagnostic Study)',
        desc: 'Cross-sectional diagnostic accuracy studies applying a valid reference standard consistently (OCEBM 2011 Diagnosis ladder).',
        color: '#0d9488',
        bg: '#f0fdfa',
        border: '#99f6e4'
      };
    }
    if (/\b(prediction model|prognostic study|validation study|prospective cohort)\b/.test(d)) {
      return {
        level: 2,
        tier: 'Level 2',
        questionType: 'Prognosis',
        title: 'OCEBM 2011 Level 2 · Prognosis (Inception Cohort / Prediction Model)',
        desc: 'Inception cohort, prognostic, or validated clinical prediction-model studies (OCEBM 2011 Prognosis ladder).',
        color: '#0d9488',
        bg: '#f0fdfa',
        border: '#99f6e4'
      };
    }
    if (/\b(randomized controlled trial|randomized clinical trial|randomised controlled trial|randomised clinical trial|\brct\b)\b/.test(d)) {
      return {
        level: 2,
        tier: 'Level 2',
        questionType: 'Therapy',
        title: 'OCEBM 2011 Level 2 · Therapy (Randomized Controlled Trial)',
        desc: 'Individual randomized controlled trials evaluating clinical interventions (OCEBM 2011 Therapy ladder).',
        color: '#0d9488',
        bg: '#f0fdfa',
        border: '#99f6e4'
      };
    }
    if (/\b(retrospective cohort|cohort|retrospective|prospective|non-randomized|quasi-experimental|clinical trial|controlled trial|before-and-after|comparative)\b/.test(d)) {
      return {
        level: 3,
        tier: 'Level 3',
        questionType: 'Prognosis / Therapy',
        title: 'OCEBM 2011 Level 3 · Cohort / Non-Randomized Study',
        desc: 'Retrospective cohorts, observational comparative cohorts, or non-randomized controlled studies (OCEBM 2011).',
        color: '#2563eb',
        bg: '#eff6ff',
        border: '#bfdbfe'
      };
    }
    if (/\b(case-control|cross-sectional|case series|case report|registry-based|population-based|observational|survey)\b/.test(d)) {
      return {
        level: 4,
        tier: 'Level 4',
        questionType: 'Descriptive / Observational',
        title: 'OCEBM 2011 Level 4 · Case-Series / Case-Control / Descriptive Study',
        desc: 'Case-control studies, case series, case reports, or descriptive cross-sectional analyses (OCEBM 2011).',
        color: '#d97706',
        bg: '#fffbeb',
        border: '#fde68a'
      };
    }
    return {
      level: 5,
      tier: 'Level 5',
      questionType: 'Mechanism / Scoping',
      title: 'OCEBM 2011 Level 5 · Mechanism-Based / Narrative / Scoping Review',
      desc: 'Narrative reviews, scoping/rapid reviews, preclinical in vitro/animal models, protocols, and expert reasoning (OCEBM 2011).',
      color: '#64748b',
      bg: '#f8fafc',
      border: '#cbd5e1'
    };
  }

  function stripNegatedDesignPhrases(str) {
    return String(str || '').replace(
      /\b(?:not|no|never|neither|without)\s+(?:a|an|being|the)?\s*(?:systematic review|meta-analysis|meta-analytic|metaanalysis|randomized controlled trial|randomised controlled trial|randomized trial|\brct\b)\b/gi,
      ' '
    );
  }

  function extractAbstractMethodsText(paper) {
    if (!paper) return '';
    if (Array.isArray(paper.structuredSections) && paper.structuredSections.length > 0) {
      const mSecs = paper.structuredSections.filter(s =>
        /^(?:methods?|methodology|materials?\s*(?:&|and)\s*methods?|study\s*design|patients?\s*(?:&|and)\s*methods?|design|setting|participants?)$/i.test(String(s.label || '').trim())
      );
      if (mSecs.length > 0) {
        return stripNegatedDesignPhrases(mSecs.map(s => s.text || '').join(' ').toLowerCase());
      }
    }
    const rawAbs = String(paper.abstract || '');
    const inlineMatch = rawAbs.match(/\b(?:MATERIALS?\s+AND\s+METHODS?|PATIENTS?\s+AND\s+METHODS?|STUDY\s+DESIGN|METHODS?|DESIGN)\s*:\s*([\s\S]*?)(?=\b(?:RESULTS?|FINDINGS?|CONCLUSIONS?|DISCUSSION|INTERPRETATION|FUNDING|TRIAL\s+REGISTRATION)\s*:|$)/i);
    if (inlineMatch && inlineMatch[1]) {
      return stripNegatedDesignPhrases(inlineMatch[1].toLowerCase());
    }
    // Unstructured abstract: drop sentences discussing prior/previous RCTs or meta-analyses
    const sentences = rawAbs.split(/(?<=[.!?])\s+/);
    const filtered = sentences.filter(s =>
      !/\b(previous(?:ly)?\s+(?:studies|trials|rcts|meta-analyses|reviews)|prior\s+(?:studies|trials|rcts|meta-analyses)|background|has\s+been\s+studied|literature\s+(?:has|have)\s+shown)\b/i.test(s)
    );
    return stripNegatedDesignPhrases((filtered.length ? filtered.join(' ') : rawAbs).toLowerCase());
  }

  function classifyStudyDesign(paper) {
    const rawTitle = (paper.title || '').toLowerCase();
    const cleanTitle = stripNegatedDesignPhrases(rawTitle);
    const methodsText = extractAbstractMethodsText(paper);
    const pubTypesArr = Array.isArray(paper.pubTypes) && paper.pubTypes.length
      ? paper.pubTypes.map(x => String(x || '').toLowerCase())
      : (Array.isArray(paper.pubType) ? paper.pubType.map(x => String(x || '').toLowerCase()) : String(paper.pubType || '').toLowerCase().split(/[,;]+/).map(x => x.trim()).filter(Boolean));
    const pubTypeStr = pubTypesArr.join(' ');
    const meshArr = Array.isArray(paper.meshTerms) ? paper.meshTerms.map(m => String(m || '').toLowerCase()) : [];
    const nonTopicMesh = meshArr.filter(m => !/\bas topic\b/i.test(m)).join(' ');

    const isGuidelinePt = /\b(guideline|practice guideline|consensus development conference)\b/.test(pubTypeStr);
    const isGuidelineTitle = /\b(clinical practice guideline|clinical guideline|practice guideline|consensus statement|consensus development conference|consensus recommendation|position statement|good practice recommendations?|clinical guidance|reporting guideline)\b/.test(cleanTitle);

    let result = null;

    // 1. Structured Publication Type (PubMed PublicationTypeList / Europe PMC pubTypeList) FIRST
    if (/\b(study protocol|trial protocol|protocol for a|protocol:)\b/.test(cleanTitle) || /\bprotocol\b/.test(cleanTitle) || pubTypeStr.includes('protocol')) {
      result = { name: 'Protocol', class: 'design-protocol', icon: '📜' };
    } else if (paper.isGuideline || isGuidelinePt || (isGuidelineTitle && !/\b(systematic review|meta-analysis)\b/.test(cleanTitle))) {
      result = { name: 'Guideline / Consensus', class: 'design-guideline', icon: '🏛️' };
    } else if (pubTypesArr.some(pt => /\breview\b/.test(pt)) && !/\b(systematic review|meta-analysis)\b/.test(pubTypeStr)) {
      // Reviews stay reviews unless explicitly designated systematic review / meta-analysis positively in title
      if (/\bsystematic review\b/.test(cleanTitle) && /\bmeta-analysis\b/.test(cleanTitle)) {
        result = { name: 'Systematic Review and Meta-Analysis', class: 'design-meta', icon: '🔬' };
      } else if (/\bumbrella review\b/.test(cleanTitle)) {
        result = { name: 'Umbrella Review', class: 'design-meta', icon: '☔' };
      } else if (/\bscoping review\b/.test(cleanTitle)) {
        result = { name: 'Scoping Review', class: 'design-review', icon: '🔭' };
      } else if (/\brapid review\b/.test(cleanTitle)) {
        result = { name: 'Rapid Review', class: 'design-review', icon: '⚡' };
      } else if (/\bsystematic review\b/.test(cleanTitle)) {
        result = { name: 'Systematic Review', class: 'design-meta', icon: '📑' };
      } else if (/\bmeta-analysis\b/.test(cleanTitle)) {
        result = { name: 'Meta-Analysis', class: 'design-meta', icon: '📊' };
      } else {
        result = { name: 'Narrative Review', class: 'design-review', icon: '📖' };
      }
    } else if (pubTypeStr.includes('systematic review') && pubTypeStr.includes('meta-analysis')) {
      result = { name: 'Systematic Review and Meta-Analysis', class: 'design-meta', icon: '🔬' };
    } else if (pubTypeStr.includes('meta-analysis')) {
      result = { name: 'Meta-Analysis', class: 'design-meta', icon: '📊' };
    } else if (pubTypeStr.includes('systematic review')) {
      result = { name: 'Systematic Review', class: 'design-meta', icon: '📑' };
    } else if (pubTypeStr.includes('randomized controlled trial') || pubTypeStr.includes('controlled clinical trial')) {
      result = { name: 'Randomized Controlled Trial', class: 'design-rct', icon: '🎲' };
    } else if (/\bcase reports?\b/.test(pubTypeStr)) {
      result = { name: 'Case Report', class: 'design-case', icon: '📝' };
    } else if (/\bumbrella review\b/.test(cleanTitle)) {
      result = { name: 'Umbrella Review', class: 'design-meta', icon: '☔' };
    } else if (/\bscoping review\b/.test(cleanTitle)) {
      result = { name: 'Scoping Review', class: 'design-review', icon: '🔭' };
    } else if (/\brapid review\b/.test(cleanTitle)) {
      result = { name: 'Rapid Review', class: 'design-review', icon: '⚡' };
    } else if (/\bsystematic review\b/.test(cleanTitle) && /\bmeta-analysis\b/.test(cleanTitle)) {
      result = { name: 'Systematic Review and Meta-Analysis', class: 'design-meta', icon: '🔬' };
    } else if (/\bmeta-analysis\b/.test(cleanTitle)) {
      result = { name: 'Meta-Analysis', class: 'design-meta', icon: '📊' };
    } else if (/\bsystematic review\b/.test(cleanTitle)) {
      result = { name: 'Systematic Review', class: 'design-meta', icon: '📑' };
    } else if (/\b(narrative review|literature review|critical review|state-of-the-art review|\breview\b)\b/.test(cleanTitle)) {
      result = { name: 'Narrative Review', class: 'design-review', icon: '📖' };
    } else if (/\b(randomized controlled trial|randomised controlled trial|randomized clinical trial|randomised clinical trial)\b/.test(cleanTitle)) {
      result = { name: 'Randomized Controlled Trial', class: 'design-rct', icon: '🎲' };
    } else if (/\bretrospective studies\b/.test(nonTopicMesh)) {
      result = { name: 'Retrospective Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\bprospective studies\b/.test(nonTopicMesh)) {
      result = /\b(predict|prediction|predictive|prognostic|model)\b/.test(`${cleanTitle} ${methodsText}`)
        ? { name: 'Prediction Model Study', class: 'design-diag', icon: '🔮' }
        : { name: 'Prospective Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\bcohort studies\b/.test(nonTopicMesh)) {
      result = { name: 'Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\bcase-control studies\b/.test(nonTopicMesh)) {
      result = { name: 'Case-Control Study', class: 'design-casecontrol', icon: '⚖️' };
    } else if (/\bcross-sectional studies\b/.test(nonTopicMesh)) {
      result = /\b(diagnostic accuracy|roc curve|sensitivity and specificity|auc)\b/.test(`${cleanTitle} ${methodsText}`)
        ? { name: 'Diagnostic Accuracy Study', class: 'design-diag', icon: '🎯' }
        : { name: 'Cross-Sectional Study', class: 'design-cross', icon: '📐' };
    } else if (/\bcase reports?\b/.test(nonTopicMesh)) {
      result = { name: 'Case Report', class: 'design-case', icon: '📝' };
    } else if (/\b(diagnostic accuracy|diagnostic test|roc curve|sensitivity and specificity|area under the curve)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Diagnostic Accuracy Study', class: 'design-diag', icon: '🎯' };
    } else if (/\b(prediction model|predictive model|predicting .* outcomes?|risk prediction|nomogram|prognostic study|validation study)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = /\bretrospective\b/.test(`${cleanTitle} ${methodsText}`)
        ? { name: 'Retrospective Cohort Study', class: 'design-cohort', icon: '👥' }
        : { name: 'Prediction Model Study', class: 'design-diag', icon: '🔮' };
    } else if (/\b(randomized controlled trial|randomised controlled trial|randomly assigned|double-blind|placebo-controlled)\b/.test(methodsText)) {
      result = { name: 'Randomized Controlled Trial', class: 'design-rct', icon: '🎲' };
    } else if (/\bretrospective\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Retrospective Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\b(prospective cohort|prospective study|inception cohort)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Prospective Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\b(cohort study|cohort|longitudinal|follow-up study)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Cohort Study', class: 'design-cohort', icon: '👥' };
    } else if (/\b(case-control|case control)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Case-Control Study', class: 'design-casecontrol', icon: '⚖️' };
    } else if (/\b(cross-sectional|cross sectional)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Cross-Sectional Study', class: 'design-cross', icon: '📐' };
    } else if (/\bcase series\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Case Series', class: 'design-case', icon: '📁' };
    } else if (/\bcase report\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Case Report', class: 'design-case', icon: '📝' };
    } else if (/\b(in vitro(?!\s+fertili[sz]ation|\s+maturation)|cell culture|cell line|ex vivo)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'In Vitro Study', class: 'design-exp', icon: '🧫' };
    } else if (/\b(animal model|murine|mouse model|rat model|xenograft)\b/.test(`${cleanTitle} ${methodsText}`)) {
      result = { name: 'Animal Study', class: 'design-exp', icon: '🐁' };
    } else if (pubTypeStr.includes('clinical trial')) {
      result = { name: 'Clinical Trial', class: 'design-rct', icon: '🩺' };
    } else {
      result = { name: 'Observational Study', class: 'design-obs', icon: '🔬' };
    }

    const cebm = getCEBMTier(result.name);
    result.level = cebm.level;
    result.questionType = cebm.questionType;
    result.cebm = cebm;
    return result;
  }

  function parsePubMedXml(xmlText) {
    if (!xmlText || typeof xmlText !== 'string') return [];

    const stripTags = (s) => decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();

    const getTag = (block, tag) => {
      const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return m ? m[1] : '';
    };

    const articles = xmlText.match(/<PubmedArticle\b[\s\S]*?<\/PubmedArticle>/gi) || [];
    return articles.map(artXml => {
      // Remove <ReferenceList> so cited references' IDs/PMIDs/DOIs never pollute the article's own metadata
      const cleanArt = artXml.replace(/<ReferenceList\b[\s\S]*?<\/ReferenceList>/gi, '');

      const medlineMatch = cleanArt.match(/<MedlineCitation\b([^>]*)>([\s\S]*?)<\/MedlineCitation>/i);
      const medlineAttrs = medlineMatch ? medlineMatch[1] : '';
      const medlineBody = medlineMatch ? medlineMatch[2] : cleanArt;
      const statusMatch = medlineAttrs.match(/\bStatus="([^"]+)"/i);
      const medlineStatus = statusMatch ? statusMatch[1].trim() : '';
      const isMedline = medlineStatus === 'MEDLINE';

      // Article PMID is the first <PMID> inside <MedlineCitation> (before <Article> or <CommentsCorrectionsList>)
      const pmidMatch = medlineBody.match(/^\s*(?:<[^>]+>)*?<PMID\b[^>]*>(\d+)<\/PMID>/i) || medlineBody.match(/<PMID\b[^>]*>(\d+)<\/PMID>/i);
      const pmid = pmidMatch ? pmidMatch[1].trim() : '';

      const articleBlock = getTag(medlineBody, 'Article') || medlineBody;
      const title = stripTags(getTag(articleBlock, 'ArticleTitle')).replace(/\.$/, '') || 'Untitled';

      // Structured Abstract (preserve section labels like BACKGROUND, METHODS, RESULTS, CONCLUSIONS)
      const abstractBlock = getTag(articleBlock, 'Abstract');
      const absMatches = [...abstractBlock.matchAll(/<AbstractText\b([^>]*)>([\s\S]*?)<\/AbstractText>/gi)];
      const structuredSections = [];
      let abstract = '';
      if (absMatches.length > 0) {
        abstract = absMatches.map(m => {
          const attrs = m[1] || '';
          const labelMatch = attrs.match(/\bLabel="([^"]+)"/i);
          const label = labelMatch ? decodeHtmlEntities(labelMatch[1]).trim() : '';
          const txt = stripTags(m[2]);
          if (!txt) return '';
          if (label && !/^UNLABELLED$/i.test(label)) {
            structuredSections.push({ label, text: txt });
            return `${label}: ${txt}`;
          }
          return txt;
        }).filter(Boolean).join(' ');
      } else {
        abstract = stripTags(abstractBlock);
      }

      // Authors: LastName + Initials or CollectiveName
      const authorListBlock = getTag(articleBlock, 'AuthorList');
      const authorBlocks = authorListBlock.match(/<Author\b[\s\S]*?<\/Author>/gi) || [];
      const authorsArr = authorBlocks.map(ab => {
        const coll = stripTags(getTag(ab, 'CollectiveName')).replace(/\.?\s*Electronic address:\s*\S+@\S+/gi, '').replace(/[\s.,;]+$/, '').trim();
        if (coll) return coll;
        const last = stripTags(getTag(ab, 'LastName'));
        const init = stripTags(getTag(ab, 'Initials')).replace(/\./g, '');
        if (last && init) return `${last} ${init}`;
        if (last) {
          const fore = stripTags(getTag(ab, 'ForeName'));
          if (fore) {
            const derived = fore.split(/[\s-]+/).filter(Boolean).map(w => w[0].toUpperCase()).join('');
            return derived ? `${last} ${derived}` : last;
          }
          return last;
        }
        return '';
      }).filter(Boolean);
      const authors = authorsArr.length ? authorsArr.join(', ') : 'Unknown Authors';

      // Journal & Publication Anatomy
      const journalBlock = getTag(articleBlock, 'Journal');
      const journal = stripTags(getTag(journalBlock, 'Title'));
      const isoAbbrev = stripTags(getTag(journalBlock, 'ISOAbbreviation'));
      const medlineTA = stripTags(getTag(getTag(medlineBody, 'MedlineJournalInfo'), 'MedlineTA'));
      const journalAbbrev = isoAbbrev || medlineTA || journal;
      const issueBlock = getTag(journalBlock, 'JournalIssue');
      const volume = stripTags(getTag(issueBlock, 'Volume'));
      const issue = stripTags(getTag(issueBlock, 'Issue'));
      const pubDateBlock = getTag(issueBlock, 'PubDate');
      const rawYear = stripTags(getTag(pubDateBlock, 'Year')) || stripTags(getTag(pubDateBlock, 'MedlineDate'));
      const yearMatch = rawYear.match(/\b(19|20)\d{2}\b/);
      const year = yearMatch ? parseInt(yearMatch[0], 10) : new Date().getFullYear();

      const pages = stripTags(getTag(getTag(articleBlock, 'Pagination'), 'MedlinePgn'));

      // DOI & PMCID from <PubmedData><ArticleIdList> and <ELocationID>
      const pubmedDataBlock = getTag(cleanArt, 'PubmedData') || cleanArt;
      const artIdListBlock = getTag(pubmedDataBlock, 'ArticleIdList');
      const doiMatch = artIdListBlock.match(/<ArticleId\b[^>]*IdType="doi"[^>]*>([\s\S]*?)<\/ArticleId>/i)
        || articleBlock.match(/<ELocationID\b[^>]*EIdType="doi"[^>]*>([\s\S]*?)<\/ELocationID>/i);
      const doi = doiMatch ? normalizeDoi(stripTags(doiMatch[1])) : '';
      const pmcMatch = artIdListBlock.match(/<ArticleId\b[^>]*IdType="pmc"[^>]*>([\s\S]*?)<\/ArticleId>/i);
      const pmcid = pmcMatch ? stripTags(pmcMatch[1]).toUpperCase() : '';

      // PublicationTypeList
      const ptBlock = getTag(articleBlock, 'PublicationTypeList');
      const pubTypes = [...ptBlock.matchAll(/<PublicationType\b[^>]*>([\s\S]*?)<\/PublicationType>/gi)]
        .map(m => stripTags(m[1]))
        .filter(Boolean);

      // MeshHeadingList
      const meshBlock = getTag(medlineBody, 'MeshHeadingList');
      const meshTerms = [...meshBlock.matchAll(/<DescriptorName\b[^>]*>([\s\S]*?)<\/DescriptorName>/gi)]
        .map(m => stripTags(m[1]))
        .filter(Boolean);

      // CommentsCorrections (RetractionIn / ErratumIn)
      const ccBlock = getTag(medlineBody, 'CommentsCorrectionsList');
      const ccMatches = [...ccBlock.matchAll(/<CommentsCorrections\b([^>]*)>([\s\S]*?)<\/CommentsCorrections>/gi)];
      const retractionNotices = [];
      const erratumNotices = [];
      ccMatches.forEach(m => {
        const refTypeMatch = (m[1] || '').match(/\bRefType="([^"]+)"/i);
        const refType = refTypeMatch ? refTypeMatch[1] : '';
        const refSrc = stripTags(getTag(m[2], 'RefSource'));
        const refPmid = stripTags(getTag(m[2], 'PMID'));
        const note = { refType, refSource: refSrc, pmid: refPmid };
        if (/^RetractionIn$|^RetractionOf$/i.test(refType)) retractionNotices.push(note);
        if (/^ErratumIn$/i.test(refType)) erratumNotices.push(note);
      });

      const isRetracted = retractionNotices.length > 0 || pubTypes.some(pt => /retracted publication/i.test(pt));

      return {
        id: pmid ? `pubmed_${pmid}` : (doi ? `pubmed_${doi}` : `pubmed_${Math.random().toString(36).slice(2, 9)}`),
        source: 'pubmed',
        sources: ['PubMed'],
        title,
        authors,
        year,
        abstract,
        structuredSections,
        journal,
        journalAbbrev,
        journalAbbr: journalAbbrev,
        volume,
        issue,
        pages,
        doi,
        pmid,
        pmcid,
        medlineStatus,
        isMedline,
        isOpenAccess: false,
        hasPDF: false,
        pubTypes,
        pubType: pubTypes.join(', '),
        meshTerms,
        keywords: [],
        citedBy: 0,
        isRetracted,
        retractionNotices,
        erratumNotices
      };
    });
  }

  // ─────────────────────────────────────────────────────────────
  // 5. DEDUPLICATION & DEFICIT-BALANCED ORCHESTRATION
  // ─────────────────────────────────────────────────────────────
  function deduplicatePapers(rawPapers) {
    const seen = new Map();
    const normalizeTitleKey = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const mapSourceName = (s) => {
      if (s === 'pubmed') return 'PubMed';
      if (s === 'epmc') return 'Europe PMC';
      if (s === 's2') return 'Semantic Scholar';
      if (s === 'crossref') return 'Crossref';
      if (s === 'openalex') return 'OpenAlex';
      if (s === 'scholar') return 'Google Scholar';
      return s;
    };
    const retractedRecords = [];

    for (const p of rawPapers) {
      if (p && p.isRetracted) {
        retractedRecords.push({ pmid: p.pmid || '', doi: p.doi || '', title: p.title || '' });
        continue;
      }
      const keys = [];
      // 1. PMID first
      if (p.pmid) keys.push(`pmid:${String(p.pmid).trim()}`);
      // 2. DOI second
      if (p.doi) keys.push(`doi:${normalizeDoi(p.doi)}`);
      // 3. Title fingerprint third
      const tk = normalizeTitleKey(p.title);
      if (tk.length >= 10) keys.push(`title:${tk.substring(0, 60)}`);
      // 4. S2 Paper ID fourth
      if (p.s2PaperId) keys.push(`s2:${p.s2PaperId}`);

      let existing = null;
      for (const k of keys) {
        if (seen.has(k)) { existing = seen.get(k); break; }
      }

      if (existing) {
        if (!existing.sources) existing.sources = [mapSourceName(existing.source || 'epmc')];
        const incomingSources = Array.isArray(p.sources) && p.sources.length ? p.sources.map(mapSourceName) : [mapSourceName(p.source || 'epmc')];
        incomingSources.forEach(src => {
          if (src && !existing.sources.includes(src)) existing.sources.push(src);
        });

        existing.source = 'multi';
        existing.badge = 'cross-verified';
        if (!existing.abstract || (p.abstract && p.abstract.length > existing.abstract.length)) existing.abstract = p.abstract || existing.abstract;
        if (!existing.doi && p.doi) existing.doi = normalizeDoi(p.doi);
        if (!existing.pmid && p.pmid) existing.pmid = String(p.pmid).trim();
        if (!existing.pmcid && p.pmcid) existing.pmcid = String(p.pmcid).trim();
        if (!existing.journal && p.journal) existing.journal = p.journal;
        if (!existing.journalAbbrev && p.journalAbbrev) { existing.journalAbbrev = p.journalAbbrev; existing.journalAbbr = p.journalAbbrev; }
        if (!existing.volume && p.volume) existing.volume = p.volume;
        if (!existing.issue && p.issue) existing.issue = p.issue;
        if (!existing.pages && p.pages) existing.pages = p.pages;
        if (p.isMedline) { existing.isMedline = true; existing.medlineStatus = 'MEDLINE'; }
        if (p.isRetracted) existing.isRetracted = true;
        if (!existing.updateStatus && p.updateStatus) existing.updateStatus = p.updateStatus;
        if (Array.isArray(p.updateNotices) && p.updateNotices.length) {
          existing.updateNotices = [...(existing.updateNotices || []), ...p.updateNotices];
        }
        if (!existing.citedBy && p.citedBy) existing.citedBy = p.citedBy;
        keys.forEach(k => seen.set(k, existing));
      } else {
        if (!p.sources) {
          p.sources = [mapSourceName(p.source || 'epmc')];
        } else {
          p.sources = p.sources.map(mapSourceName);
        }
        keys.forEach(k => seen.set(k, p));
      }
    }

    const unique = Array.from(new Set(seen.values()));
    return {
      uniquePapers: unique,
      duplicatesRemoved: rawPapers.length - unique.length - retractedRecords.length,
      retractedCount: retractedRecords.length,
      retractedRecords
    };
  }

  function balanceAndCapRatio(uniquePapers, targetCount, selectedSources = ['pubmed', 'epmc']) {
    const activeSources = (Array.isArray(selectedSources) && selectedSources.length > 0)
      ? selectedSources
      : ['pubmed', 'epmc'];

    if (uniquePapers.length <= targetCount) {
      const selected = uniquePapers.slice(0, targetCount);
      return {
        selected,
        stats: {
          bothCount: selected.filter(p => (p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi').length,
          pubmedOnlyCount: selected.filter(p => p.source === 'pubmed').length,
          epmcOnlyCount: selected.filter(p => p.source === 'epmc').length,
          s2OnlyCount: selected.filter(p => p.source === 's2').length,
          crossrefOnlyCount: selected.filter(p => p.source === 'crossref').length,
          openalexOnlyCount: selected.filter(p => p.source === 'openalex').length,
          scholarOnlyCount: selected.filter(p => p.source === 'scholar').length,
          targetRequested: targetCount,
          finalCount: selected.length,
          deficitTransferred: 0
        }
      };
    }

    const multiPool = [];
    const singlePools = { pubmed: [], epmc: [], s2: [], crossref: [], openalex: [], scholar: [] };

    for (const p of uniquePapers) {
      if (p.isGuideline || (p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi') {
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
        pubmedOnlyCount: selected.filter(p => p.source === 'pubmed').length,
        epmcOnlyCount: selected.filter(p => p.source === 'epmc').length,
        s2OnlyCount: selected.filter(p => p.source === 's2').length,
        crossrefOnlyCount: selected.filter(p => p.source === 'crossref').length,
        openalexOnlyCount: selected.filter(p => p.source === 'openalex').length,
        scholarOnlyCount: selected.filter(p => p.source === 'scholar').length,
        targetRequested: targetCount,
        finalCount: selected.length,
        deficitTransferred
      }
    };
  }

  function getActiveDatabasesLabel(sources = ['pubmed', 'epmc'], options = {}) {
    const active = Array.isArray(sources) && sources.length > 0 ? sources : ['pubmed', 'epmc'];
    const labels = {
      pubmed: 'PubMed',
      epmc: 'Europe PMC',
      s2: 'Semantic Scholar',
      crossref: 'Crossref',
      openalex: 'OpenAlex',
      scholar: 'Google Scholar'
    };

    let effective = active;
    const counts = options && options.rawCounts !== undefined
      ? options.rawCounts
      : (typeof STATE !== 'undefined' && STATE ? STATE.rawSourceCounts : null);
    if (counts && typeof counts === 'object') {
      const returned = active.filter(k => (counts[k] || 0) > 0);
      if (returned.length > 0) {
        effective = returned;
      }
    }

    const activeNames = effective.map(k => labels[k] || k);
    let listText;
    if (activeNames.length === 1) {
      listText = activeNames[0];
    } else if (activeNames.length === 2) {
      listText = `${activeNames[0]} and ${activeNames[1]}`;
    } else {
      listText = `${activeNames.slice(0, -1).join(', ')}, and ${activeNames[activeNames.length - 1]}`;
    }

    if (options && options.prose) {
      return activeNames.length === 1 ? `the ${listText} database` : `the ${listText} databases`;
    }
    return listText;
  }

  function formatSourceCountsSummary(sources = ['pubmed', 'epmc'], sourceCounts = {}, failedEngines = []) {
    const active = Array.isArray(sources) && sources.length > 0 ? sources : ['pubmed', 'epmc'];
    const labels = {
      pubmed: 'PubMed',
      epmc: 'Europe PMC',
      s2: 'Semantic Scholar',
      crossref: 'Crossref',
      openalex: 'OpenAlex',
      scholar: 'Google Scholar'
    };
    const failureMap = {};
    if (Array.isArray(failedEngines)) {
      failedEngines.forEach(entry => {
        const m = String(entry || '').match(/^([a-z0-9]+)\s*\((.+)\)$/i);
        if (m) {
          const key = m[1].toLowerCase();
          const rawReason = m[2];
          if (/timed?\s*out|TimeoutError/i.test(rawReason)) {
            failureMap[key] = 'timed out';
          } else if (/429|rate.?limit|too many requests/i.test(rawReason)) {
            failureMap[key] = 'rate-limited';
          } else {
            const httpMatch = rawReason.match(/HTTP\s*(\d{3})/i);
            if (httpMatch) {
              failureMap[key] = `HTTP ${httpMatch[1]}`;
            } else if (/network|failed to fetch|offline/i.test(rawReason)) {
              failureMap[key] = 'network error';
            } else {
              failureMap[key] = 'failed';
            }
          }
        }
      });
    }
    return active.map(k => {
      const name = labels[k] || k;
      const count = (sourceCounts && typeof sourceCounts[k] === 'number') ? sourceCounts[k] : 0;
      const failReason = failureMap[k];
      return failReason ? `${name} ${count} (${failReason})` : `${name} ${count}`;
    }).join(' · ');
  }

  // ─────────────────────────────────────────────────────────────
  // 6. CITATION FORMATTERS (Vancouver, APA 7, Harvard Cite Them Right)
  // ─────────────────────────────────────────────────────────────
  function abbreviatePageRange(pagesStr) {
    const raw = String(pagesStr || '').trim();
    if (!raw) return '';
    // Only abbreviate standard numeric page ranges like 731-739 -> 731-9, 422-434 -> 422-34
    const m = raw.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (!m) return raw;
    const start = m[1];
    const end = m[2];
    if (start.length !== end.length || start === end) return `${start}-${end}`;
    let i = 0;
    while (i < start.length - 1 && start[i] === end[i]) {
      i++;
    }
    return `${start}-${end.slice(i)}`;
  }

  function formatInitialsSpaced(initials) {
    const clean = String(initials || '').replace(/\./g, '').trim();
    if (!clean) return '';
    // Handle hyphenated initials like "J-L" -> "J.-L."
    if (clean.includes('-')) {
      return clean
        .split('-')
        .map(part => Array.from(part.trim()).map(ch => `${ch}.`).join(' '))
        .join('-');
    }
    return Array.from(clean.replace(/\s+/g, '')).map(ch => `${ch}.`).join(' ');
  }

  function isNoAuthorPaper(paper) {
    const raw = String(paper?.authors || '').trim();
    const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
    if (corp) return false;
    if (!raw || /^unknown authors?$/i.test(raw) || /^anonymous$/i.test(raw) || raw === '—') return true;
    return parseAuthorsList(raw).every(a => /^anonymous$/i.test(a.surname));
  }

  function getCitationSortKeyAndYear(paper) {
    const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
    const noAuth = isNoAuthorPaper(paper);
    const yr = paper?.year ? String(paper.year) : 'n.d.';
    if (noAuth) {
      const titleKey = String(paper?.title || 'untitled').replace(/^(a|an|the)\s+/i, '').toLowerCase();
      return { authorKey: `title:${titleKey}`, sortKey: titleKey, year: yr };
    }
    if (corp && (!paper?.authors || /^unknown authors?$/i.test(paper.authors))) {
      return { authorKey: corp.toLowerCase(), sortKey: corp.toLowerCase(), year: yr };
    }
    const parsed = parseAuthorsList(paper.authors);
    const first = parsed[0] || { surname: 'Unknown', initials: '' };
    const leadKey = parsed.length >= 3
      ? `${first.surname.toLowerCase()}_etal`
      : parsed.map(a => a.surname.toLowerCase()).join('_');
    return { authorKey: leadKey, sortKey: first.surname.toLowerCase(), year: yr };
  }

  function computeAuthorYearSuffixes(papers = []) {
    const groups = new Map();
    papers.forEach((p, idx) => {
      if (!p) return;
      const { authorKey, year } = getCitationSortKeyAndYear(p);
      const gk = `${authorKey}|${year}`;
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(idx);
    });
    const suffixMap = new Map();
    groups.forEach(idxs => {
      if (idxs.length > 1) {
        idxs.forEach((paperIdx, pos) => {
          suffixMap.set(paperIdx, String.fromCharCode(97 + pos)); // a, b, c...
        });
      }
    });
    return suffixMap;
  }

  function formatAuthorsVancouver(authorsStr, paper = null) {
    const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
    if ((!authorsStr || /^unknown authors?$/i.test(authorsStr) || /^anonymous$/i.test(authorsStr)) && corp) {
      return corp;
    }
    if (!authorsStr || /^unknown authors?$/i.test(authorsStr) || /^anonymous$/i.test(authorsStr)) {
      return '';
    }
    const authors = parseAuthorsList(authorsStr).filter(a => !/^anonymous$/i.test(a.surname));
    if (!authors.length) return corp || '';
    if (authors.length <= 6) {
      return authors.map(a => a.full).join(', ');
    }
    return authors.slice(0, 6).map(a => a.full).join(', ') + ', et al.';
  }

  function formatVancouver(paper, num, opts = {}) {
    const { htmlLinks = false } = opts;
    let ref = (num !== null && num !== undefined) ? `${num}. ` : '';
    const authText = formatAuthorsVancouver(paper.authors, paper);
    if (authText) {
      ref += `${authText.replace(/\.$/, '')}. `;
    }

    const title = decodeHtmlEntities(String(paper.title || '')).trim().replace(/\.$/, '');
    if (title) ref += `${title}. `;

    const journal = decodeHtmlEntities(String(paper.journalAbbrev || paper.journalAbbr || paper.medlineAbbr || paper.journal || '')).trim().replace(/\.$/, '');
    if (journal) ref += `${journal}. `;

    const year = paper.year || new Date().getFullYear();
    const vol = String(paper.volume || '').trim();
    const issue = String(paper.issue || '').trim();
    const pages = abbreviatePageRange(paper.pages || paper.articleNumber || '');

    if (year && vol && issue && pages) {
      ref += `${year};${vol}(${issue}):${pages}.`;
    } else if (year && vol && issue) {
      ref += `${year};${vol}(${issue}).`;
    } else if (year && vol && pages) {
      ref += `${year};${vol}:${pages}.`;
    } else if (year && vol) {
      ref += `${year};${vol}.`;
    } else if (year && pages) {
      ref += `${year};${pages}.`;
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
      const pmidClean = String(paper.pmid).trim();
      ref += htmlLinks
        ? ` PMID: <a href="https://pubmed.ncbi.nlm.nih.gov/${encodeURI(pmidClean)}/" target="_blank" rel="noopener">${pmidClean}</a>.`
        : ` PMID: ${pmidClean}.`;
    }

    return ref.replace(/\s+/g, ' ').trim();
  }

  function formatAPA(paper, num = null, opts = {}) {
    const { htmlLinks = false, yearSuffix = '' } = opts || {};
    let ref = (num !== null && num !== undefined) ? `${num}. ` : '';
    const noAuth = isNoAuthorPaper(paper);
    const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
    const yr = `${paper.year || 'n.d.'}${yearSuffix}`;
    const title = decodeHtmlEntities(String(paper.title || '')).trim().replace(/\.$/, '');

    if (noAuth) {
      if (title) ref += `${title}.`;
      ref += ` (${yr}).`;
    } else {
      const authors = (!paper.authors || /^unknown authors?$/i.test(paper.authors)) && corp
        ? [{ surname: corp, initials: '' }]
        : parseAuthorsList(paper.authors);
      const fmtOne = (a) => {
        const init = formatInitialsSpaced(a.initials);
        return init ? `${a.surname}, ${init}` : a.surname;
      };
      if (authors.length === 1) {
        ref += fmtOne(authors[0]);
      } else if (authors.length === 2) {
        ref += `${fmtOne(authors[0])}, & ${fmtOne(authors[1])}`;
      } else if (authors.length <= 20) {
        ref += `${authors.slice(0, -1).map(fmtOne).join(', ')}, & ${fmtOne(authors[authors.length - 1])}`;
      } else {
        ref += `${authors.slice(0, 19).map(fmtOne).join(', ')}, ... ${fmtOne(authors[authors.length - 1])}`;
      }
      if (!ref.trimEnd().endsWith('.')) ref += '.';
      ref += ` (${yr}).`;
      if (title) ref += ` ${title}.`;
    }

    const journal = decodeHtmlEntities(String(paper.journal || paper.journalAbbrev || '')).trim().replace(/\.$/, '');
    const vol = String(paper.volume || '').trim();
    const issue = String(paper.issue || '').trim();
    const pages = String(paper.pages || paper.articleNumber || '').trim();
    if (journal) {
      const jPart = htmlLinks ? `<em>${journal}</em>` : journal;
      ref += ` ${jPart}`;
      if (vol) {
        const vPart = htmlLinks ? `<em>${vol}</em>` : vol;
        ref += `, ${vPart}`;
        if (issue) ref += `(${issue})`;
      }
      if (pages) {
        ref += `, ${pages}`;
      }
      ref += '.';
    }

    const doi = normalizeDoi(paper.doi);
    if (doi) {
      const doiUrl = `https://doi.org/${doi}`;
      ref += htmlLinks
        ? ` <a href="${doiUrl}" target="_blank" rel="noopener">${doiUrl}</a>`
        : ` ${doiUrl}`;
    } else if (paper.pmid) {
      const pmUrl = `https://pubmed.ncbi.nlm.nih.gov/${String(paper.pmid).trim()}/`;
      ref += htmlLinks
        ? ` <a href="${pmUrl}" target="_blank" rel="noopener">${pmUrl}</a>`
        : ` ${pmUrl}`;
    }
    return ref.replace(/\s+/g, ' ').trim();
  }

  // Harvard (Cite Them Right variant, unnumbered)
  function formatHarvard(paper, num = null, opts = {}) {
    const { htmlLinks = false, yearSuffix = '' } = opts || {};
    let ref = (num !== null && num !== undefined) ? `${num}. ` : '';
    const noAuth = isNoAuthorPaper(paper);
    const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
    const yr = `${paper.year || 'n.d.'}${yearSuffix}`;
    const title = decodeHtmlEntities(String(paper.title || '')).trim().replace(/\.$/, '');

    if (noAuth) {
      if (title) ref += `'${title}'`;
      ref += ` (${yr})`;
    } else {
      const authors = (!paper.authors || /^unknown authors?$/i.test(paper.authors)) && corp
        ? [{ surname: corp, initials: '' }]
        : parseAuthorsList(paper.authors);
      const fmtOne = (a) => {
        const init = formatInitialsSpaced(a.initials);
        return init ? `${a.surname}, ${init}` : a.surname;
      };
      if (authors.length === 1) {
        ref += fmtOne(authors[0]);
      } else if (authors.length === 2) {
        ref += `${fmtOne(authors[0])} and ${fmtOne(authors[1])}`;
      } else if (authors.length === 3) {
        ref += `${fmtOne(authors[0])}, ${fmtOne(authors[1])} and ${fmtOne(authors[2])}`;
      } else {
        ref += `${fmtOne(authors[0])} et al.`;
      }
      ref += ` (${yr})`;
      if (title) ref += ` '${title}'`;
    }

    const journal = decodeHtmlEntities(String(paper.journal || paper.journalAbbrev || '')).trim().replace(/\.$/, '');
    const vol = String(paper.volume || '').trim();
    const issue = String(paper.issue || '').trim();
    const pages = String(paper.pages || paper.articleNumber || '').trim();
    if (journal) {
      const jPart = htmlLinks ? `<em>${journal}</em>` : journal;
      ref += `, ${jPart}`;
      if (vol) {
        ref += `, ${vol}`;
        if (issue) ref += `(${issue})`;
      }
      if (pages) {
        ref += `, pp. ${pages}`;
      }
    }
    ref += '.';

    const doi = normalizeDoi(paper.doi);
    if (doi) {
      const doiUrl = `https://doi.org/${doi}`;
      ref += htmlLinks
        ? ` Available at: <a href="${doiUrl}" target="_blank" rel="noopener">${doiUrl}</a>.`
        : ` Available at: ${doiUrl}.`;
    } else if (paper.pmid) {
      const pmUrl = `https://pubmed.ncbi.nlm.nih.gov/${String(paper.pmid).trim()}/`;
      ref += htmlLinks
        ? ` Available at: <a href="${pmUrl}" target="_blank" rel="noopener">${pmUrl}</a>.`
        : ` Available at: ${pmUrl}.`;
    }
    return ref.replace(/\s+/g, ' ').replace(/\.\./g, '.').trim();
  }

  function formatInTextCitation(indices, style = 'vancouver', papers = [], suffixMap = null) {
    if (!indices || !indices.length) return '';
    const validIdxs = indices.filter(i => i >= 0 && i < papers.length);
    if (!validIdxs.length) return '';

    if (style === 'apa' || style === 'harvard') {
      const sMap = suffixMap || computeAuthorYearSuffixes(papers);
      const parts = validIdxs.map(i => {
        const p = papers[i];
        const yr = `${p.year || 'n.d.'}${sMap.get(i) || ''}`;
        if (isNoAuthorPaper(p)) {
          const shortT = String(p.title || 'Untitled').split(/\s+/).slice(0, 3).join(' ');
          return style === 'apa' ? `"${shortT}", ${yr}` : `'${shortT}' ${yr}`;
        }
        const corp = String(p?.institution || p?.corporateAuthor || p?.organization || '').trim();
        const parsed = (!p.authors || /^unknown authors?$/i.test(p.authors)) && corp
          ? [{ surname: corp, initials: '' }]
          : parseAuthorsList(p.authors);
        if (style === 'apa') {
          if (parsed.length === 1) return `${parsed[0].surname}, ${yr}`;
          if (parsed.length === 2) return `${parsed[0].surname} & ${parsed[1].surname}, ${yr}`;
          return `${parsed[0]?.surname || 'Author'} et al., ${yr}`;
        } else {
          if (parsed.length === 1) return `${parsed[0].surname}, ${yr}`;
          if (parsed.length === 2) return `${parsed[0].surname} and ${parsed[1].surname}, ${yr}`;
          return `${parsed[0]?.surname || 'Author'} et al., ${yr}`;
        }
      });
      return `(${parts.join('; ')})`;
    } else {
      return [...new Set(validIdxs.map(i => i + 1))].join(',');
    }
  }

  function repositionAuthorDateCitations(text) {
    if (!text || typeof text !== 'string') return '';
    // Move bracketed citations from outside closing punctuation to before punctuation with a space:
    // e.g. "trials.[1]" -> "trials [1]." so "(Dinç et al., 2026)" sits with a space before '(' and period after ')'
    let s = text.replace(/([.,;:])\s*\[(\d+(?:,\s*\d+)*)\]/g, ' [$2]$1');
    s = s.replace(/([^\s(\[])\[(\d+(?:,\s*\d+)*)\]/g, '$1 [$2]');
    return s;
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
    const sourceText = citationStyle === 'vancouver'
      ? repositionVancouverCitations(paraText)
      : repositionAuthorDateCitations(paraText);
    const suffixMap = (citationStyle === 'apa' || citationStyle === 'harvard') ? computeAuthorYearSuffixes(papers) : null;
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
          text: formatInTextCitation(zeroBased, 'apa', papers, suffixMap),
          nums: parts,
          cleanNums
        });
      } else if (citationStyle === 'harvard') {
        tokens.push({
          type: 'citation',
          style: 'harvard',
          text: formatInTextCitation(zeroBased, 'harvard', papers, suffixMap),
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

  function matchRelevanceTerm(text, term) {
    if (!text || !term) return false;
    const raw = String(term).toLowerCase().trim();
    if (!raw) return false;
    if (raw.endsWith('*') && raw.length > 2) {
      const prefix = raw.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${prefix}[a-z0-9]*`, 'i').test(text);
    }
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
  }

  function buildConceptClustersForScoring(topic) {
    const queryApi = QueryModArg || (typeof SciDraftQuery !== 'undefined' ? SciDraftQuery : null);
    if (queryApi && typeof queryApi.buildQueryPlan === 'function') {
      const plan = queryApi.buildQueryPlan(topic);
      if (plan && Array.isArray(plan.concepts) && plan.concepts.length > 0) {
        return plan.concepts.map(c => ({
          label: c.label || c.matchedTrigger || '',
          core: (c.matchedTrigger || c.label || '').toLowerCase(),
          variants: Array.from(new Set(
            [c.matchedTrigger || '', ...(c.terms || []), ...(c.mesh || [])]
              .map(v => String(v).toLowerCase().trim())
              .filter(Boolean)
          ))
        }));
      }
    }
    const words = cleanQueryKeywords(topic).toLowerCase().split(/\s+/).filter(w => w.length > 2);
    return words.map(w => ({ label: w, core: w, variants: [w] }));
  }

  function scoreHeuristicRelevance(paper, topic) {
    const clusters = buildConceptClustersForScoring(topic);
    if (!clusters.length) {
      return {
        score: 50,
        titleMatch: 50,
        absMatch: 50,
        meshMatch: 0,
        recency: 50,
        detectedConceptsCount: 0,
        totalConcepts: 0,
        missingConcepts: [],
        explanations: ['General literature match']
      };
    }

    const norm = (s) => String(s || '').toLowerCase().replace(/[^\w\s*-]/g, ' ').replace(/\s+/g, ' ').trim();
    const titleNorm = norm(paper.title);
    const absNorm = norm(paper.abstract);
    const meshNorm = norm([].concat(paper.meshTerms || [], paper.keywords || []).join(' '));

    let titleConceptHits = 0;
    let absConceptHits = 0;
    let meshConceptHits = 0;
    const coveredConcepts = [];
    const missingConcepts = [];

    clusters.forEach((c) => {
      let inTitle = false;
      let inMesh = false;
      let inAbs = false;
      for (const v of c.variants) {
        if (!inTitle && matchRelevanceTerm(titleNorm, v)) inTitle = true;
        if (!inMesh && matchRelevanceTerm(meshNorm, v)) inMesh = true;
        if (!inAbs && matchRelevanceTerm(absNorm, v)) inAbs = true;
      }
      if (inTitle) titleConceptHits++;
      if (inMesh) meshConceptHits++;
      if (inAbs) absConceptHits++;
      if (inTitle || inMesh || inAbs) coveredConcepts.push(c.label);
      else missingConcepts.push(c.label);
    });

    const totalConcepts = clusters.length;
    const titleRatio = titleConceptHits / totalConcepts;
    const meshRatio = meshConceptHits / totalConcepts;
    const absRatio = absConceptHits / totalConcepts;

    const titleMatch = Math.round(titleRatio * 100);
    const meshMatch = Math.round(meshRatio * 100);
    const absMatch = Math.round(absRatio * 100);

    // Recency is a tie-breaker only (max 5 points)
    const currentYear = new Date().getFullYear();
    const age = paper.year ? Math.max(0, currentYear - paper.year) : 6;
    const recencyPts = age <= 2 ? 5 : age <= 5 ? 4 : age <= 10 ? 3 : age <= 15 ? 2 : 1;
    const recencyDisplay = recencyPts * 20;

    let rawScore;
    if (totalConcepts >= 2 && missingConcepts.length > 0) {
      // Missing a required P04 concept -> strictly capped <= 35 (below 50% screening gate)
      rawScore = coveredConcepts.length === 0
        ? Math.min(15, 5 + recencyPts)
        : Math.min(35, Math.round((coveredConcepts.length / totalConcepts) * 26 + titleRatio * 6 + meshRatio * 3 + recencyPts));
    } else {
      // All required concepts hit: Title (32) + MeSH (19) > Abstract (14) + Recency tie-breaker (max 5)
      rawScore = 30 + (titleRatio * 32) + (meshRatio * 19) + (absRatio * 14) + recencyPts;
    }

    const score = Math.min(100, Math.max(5, Math.round(rawScore)));

    // Thresholds strictly aligned with displayed numbers
    const explanations = [];
    if (missingConcepts.length > 0) {
      explanations.push(`⚠️ Missing concept(s): ${missingConcepts.join(', ')}`);
    } else {
      explanations.push(`✔ All ${totalConcepts}/${totalConcepts} topic concepts covered`);
    }
    if (titleMatch >= 75) explanations.push('🎯 High title match');
    else if (titleMatch >= 40) explanations.push('Moderate title match');
    else if (titleMatch > 0) explanations.push('Minimal title match');

    if (meshMatch >= 33) explanations.push('🏷️ MeSH concept match');
    if (absMatch >= 67) explanations.push('🔬 Strong abstract match');
    else if (absMatch > 0) explanations.push('Partial abstract match');
    if (recencyPts >= 4) explanations.push('📅 Recent publication');

    return {
      score,
      titleMatch,
      absMatch,
      meshMatch,
      recency: recencyDisplay,
      recencyPts,
      detectedConceptsCount: coveredConcepts.length,
      totalConcepts,
      missingConcepts,
      explanations: explanations.slice(0, 4)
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

  function isAllowedCrossrefType(itemType, includeProceedings = false) {
    if (!itemType) return true; // Keep minimal fixtures that omit type
    const t = String(itemType).trim().toLowerCase();
    if (t === 'journal-article') return true;
    if (includeProceedings && (t === 'proceedings-article' || t === 'proceedings')) return true;
    return false;
  }

  function extractCrossrefUpdateStatus(item) {
    const notices = [];
    let isRetracted = false;
    let updateStatus = '';

    const updateTo = Array.isArray(item?.['update-to']) ? item['update-to'] : [];
    for (const u of updateTo) {
      if (!u) continue;
      const type = String(u.type || u.label || '').toLowerCase();
      const label = String(u.label || u.type || 'update').trim();
      notices.push({ type: u.type || '', label, doi: u.DOI || '', source: 'update-to' });
      if (/retract|withdraw/i.test(type) || /retract|withdraw/i.test(label)) {
        isRetracted = true;
        updateStatus = 'Retracted';
      } else if (/concern/i.test(type) || /concern/i.test(label)) {
        if (!isRetracted) updateStatus = 'Expression of Concern';
      } else if (/errat|correct|corrigend/i.test(type) || /errat|correct|corrigend/i.test(label)) {
        if (!updateStatus) updateStatus = 'Correction / Erratum';
      } else if (!updateStatus && label) {
        updateStatus = `Updated (${label})`;
      }
    }

    const relation = item?.relation && typeof item.relation === 'object' ? item.relation : null;
    if (relation) {
      for (const [relKey, relList] of Object.entries(relation)) {
        if (!Array.isArray(relList) || relList.length === 0) continue;
        const rk = relKey.toLowerCase();
        if (/retract|withdraw/.test(rk)) {
          isRetracted = true;
          updateStatus = 'Retracted';
          relList.forEach(r => notices.push({ type: relKey, label: relKey, doi: r?.id || '', source: 'relation' }));
        } else if (/concern/.test(rk)) {
          if (!isRetracted) updateStatus = 'Expression of Concern';
          relList.forEach(r => notices.push({ type: relKey, label: relKey, doi: r?.id || '', source: 'relation' }));
        } else if (/errat|correct|corrigend|updated-by|has-update/.test(rk)) {
          if (!updateStatus) updateStatus = rk.includes('update') ? 'Updated' : 'Correction / Erratum';
          relList.forEach(r => notices.push({ type: relKey, label: relKey, doi: r?.id || '', source: 'relation' }));
        }
      }
    }

    return { isRetracted, updateStatus, updateNotices: notices };
  }

  function reconstructOpenAlexAbstract(invertedIndex) {
    if (!invertedIndex || typeof invertedIndex !== 'object') return '';
    const words = [];
    for (const [word, positions] of Object.entries(invertedIndex)) {
      if (Array.isArray(positions)) {
        for (const pos of positions) {
          if (typeof pos === 'number' && pos >= 0) words[pos] = word;
        }
      }
    }
    return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function parseScholarPapers(organicResults) {
    if (!Array.isArray(organicResults)) return [];
    const strip = (s) => decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    return organicResults.map((item, idx) => {
      const title = strip(item?.title || '');
      if (!title) return null;

      const summary = strip(item?.publication_info?.summary || '');
      let authors = '';
      if (Array.isArray(item?.publication_info?.authors) && item.publication_info.authors.length > 0) {
        authors = item.publication_info.authors.map(a => strip(a?.name || '')).filter(Boolean).join(', ');
      }
      const parts = summary ? summary.split(/\s+-\s+/) : [];
      if (!authors && parts[0]) authors = parts[0].trim();
      if (!authors) authors = 'Unknown Authors';

      let year = null;
      const yearMatch = summary.match(/\b(19|20)\d{2}\b/);
      if (yearMatch) year = parseInt(yearMatch[0], 10);
      if (!year) year = new Date().getFullYear();

      let venue = '';
      if (parts.length >= 2) {
        venue = parts[1].replace(/,?\s*\b(19|20)\d{2}\b.*$/, '').replace(/[,\s]+$/, '').trim();
      }

      const link = item?.link ? String(item.link).trim() : '';
      const doiMatch = link.match(/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/i);
      const doi = doiMatch ? normalizeDoi(doiMatch[0]) : '';
      const citedBy = parseInt(item?.inline_links?.cited_by?.total || item?.cited_by?.value || 0, 10) || 0;
      const pdfRes = Array.isArray(item?.resources)
        ? item.resources.find(r => r && r.link && /pdf/i.test(String(r.file_format || r.title || '')))
        : null;

      return {
        id: `scholar_${item?.result_id || idx}`,
        source: 'scholar',
        sources: ['Google Scholar'],
        title,
        authors,
        journal: venue,
        venue,
        year,
        volume: '',
        issue: '',
        pages: '',
        doi,
        pmid: '',
        pmcid: '',
        url: link,
        scholarUrl: link,
        abstract: strip(item?.snippet || ''),
        citedBy,
        isOpenAccess: Boolean(pdfRes),
        openAccessPdfUrl: pdfRes ? String(pdfRes.link).trim() : '',
        pubType: 'Scholar Record'
      };
    }).filter(Boolean);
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
    parsePubMedXml,
    isAllowedCrossrefType,
    extractCrossrefUpdateStatus,
    reconstructOpenAlexAbstract,
    parseScholarPapers,
    deduplicatePapers,
    balanceAndCapRatio,
    getActiveDatabasesLabel,
    formatSourceCountsSummary,
    abbreviatePageRange,
    formatInitialsSpaced,
    isNoAuthorPaper,
    computeAuthorYearSuffixes,
    repositionAuthorDateCitations,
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
