// Text sanitization, Lucene escaping, DOI & Unicode fingerprinting
export const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
export const lc = s => s ? s[0].toLowerCase() + s.slice(1) : '';

export function cleanHtmlText(str){
  if(!str) return '';
  let s = String(str);
  // Strip XML/HTML tags (e.g. <h4>, </h4>, <p>, <b>, <i>, <title>)
  s = s.replace(/<\/?[a-z0-9]+(?:\s+[^>]*)?>/gi, ' ');
  // Strip escaped tags
  s = s.replace(/&lt;\/?[a-z0-9]+(?:\s+[^&]*)?&gt;/gi, ' ');
  // Decode common HTML entities
  s = s.replace(/&amp;/gi, '&')
       .replace(/&quot;/gi, '"')
       .replace(/&#39;/gi, "'")
       .replace(/&apos;/gi, "'")
       .replace(/&lt;/gi, '<')
       .replace(/&gt;/gi, '>')
       .replace(/&nbsp;/gi, ' ')
       .replace(/&#\d+;/g, ' ');
  // Strip leading structured abstract headers that PubMed/journals embed
  s = s.replace(/\b(BACKGROUND|OBJECTIVES?|AIMS?|METHODS?|DESIGN|SETTING|PARTICIPANTS|INTERVENTIONS?|MAIN OUTCOME MEASURES?|RESULTS?|CONCLUSIONS?|SIGNIFICANCE):\s*/gi, '');
  // Normalize whitespace
  return s.replace(/\s+/g, ' ').trim();
}

export function isEditorialNotice(paper){
  if(!paper) return false;
  const t = cleanHtmlText(paper.title || '').toLowerCase();
  const pt = Array.isArray(paper.pubTypes) && paper.pubTypes.length
    ? paper.pubTypes.join(' ').toLowerCase()
    : (paper.pubType || '').toLowerCase();
  const noticePatterns = [
    /^expression of concern\b/i,
    /^retraction\b/i,
    /^retraction (notice|note)\b/i,
    /^notice of retraction\b/i,
    /^author correction\b/i,
    /^publisher correction\b/i,
    /^corrigendum\b/i,
    /^erratum\b/i,
    /^withdrawn\b/i,
    /\bexpression of concern\b/i,
    /\bretraction (notice|note)\b/i,
    /\bcorrigendum to\b/i,
    /\berratum to\b/i,
    /\bcorrection to:\b/i
  ];
  for(const pat of noticePatterns){
    if(pat.test(t)) return true;
  }
  if(pt.includes('retraction') || pt.includes('retracted') || pt.includes('expression of concern') || pt.includes('erratum')){
    return true;
  }
  return false;
}

export function findSentence(text, kws){
  const clean = cleanHtmlText(text);
  if(!clean) return '';
  const ss = clean.match(/[^.!?]{20,}[.!?]/g) || [];
  for(const kw of kws){
    const f = ss.find(s => s.toLowerCase().includes(kw.toLowerCase()));
    if(f && f.trim().length > 35) return cleanHtmlText(f.trim());
  }
  return cleanHtmlText(ss[0]?.trim() || '');
}

export function cleanQueryKeywords(topic){
  if(!topic) return '';
  if (typeof SciDraftQuery !== 'undefined' && SciDraftQuery && typeof SciDraftQuery.stripScaffolding === 'function') {
    const stripped = SciDraftQuery.stripScaffolding(topic);
    const stopSet = new Set((SciDraftQuery.getSynonymPackData()?.stopWords || []).map(w => w.toLowerCase()));
    const words = stripped.split(/\s+/).filter(w => w.length > 1 && !stopSet.has(w.toLowerCase()));
    if (words.length > 0) return words.join(' ');
  }
  return topic
    .replace(/\b(are\s+current|is\s+current|ready\s+for|ready\s+to|the\s+role\s+of|role\s+of|the\s+impact\s+of|impact\s+of|effect\s+of|effects\s+of|efficacy\s+of|comparison\s+of|compared\s+with|versus|vs\.?|in\s+the|current|ready|models?|outcomes?|in|of|and|for|with|a|an|the)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeLuceneQuery(term) {
  if (!term || typeof term !== 'string') return '';
  let s = term.replace(/[\x00-\x1f\x7f]/g, ' ');
  s = s.replace(/\\/g, '\\\\');
  s = s.replace(/([+\-!(){}\[\]^"~*?:/]|&&|\|\|)/g, '\\$1');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Sanitizes inner title string specifically for Lucene TITLE:"..." queries:
 * - Sanitizes inner double quotes and colons
 * - Limits fallback title queries to 60 characters, trimmed cleanly at word boundaries
 */
export function sanitizeTitleForLucene(title, maxLen = 60) {
  if (!title || typeof title !== 'string') return '';
  let s = decodeHtmlEntities(title).replace(/<\/?[^>]+(>|$)/g, ' ');
  s = s.replace(/["\\]/g, ' ').replace(/:/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  if (s.length > maxLen) {
    let truncated = s.substring(0, maxLen);
    const lastSpace = truncated.lastIndexOf(' ');
    if (lastSpace > 20) {
      truncated = truncated.substring(0, lastSpace);
    }
    s = truncated.trim();
  }
  return s;
}

// ═══════════════════════════════════════════════════════════════
// CANONICAL DOI NORMALIZATION, TITLE FINGERPRINTING & DEDUPLICATION
// ═══════════════════════════════════════════════════════════════

export const GREEK_LETTER_MAP = {
  'α': 'alpha', 'Α': 'alpha',
  'β': 'beta', 'Β': 'beta',
  'γ': 'gamma', 'Γ': 'gamma',
  'δ': 'delta', 'Δ': 'delta',
  'ε': 'epsilon', 'Ε': 'epsilon',
  'ζ': 'zeta', 'Ζ': 'zeta',
  'η': 'eta', 'Η': 'eta',
  'θ': 'theta', 'Θ': 'theta',
  'ι': 'iota', 'Ι': 'iota',
  'κ': 'kappa', 'Κ': 'kappa',
  'λ': 'lambda', 'Λ': 'lambda',
  'μ': 'mu', 'Μ': 'mu',
  'ν': 'nu', 'Ν': 'nu',
  'ξ': 'xi', 'Ξ': 'xi',
  'ο': 'omicron', 'Ο': 'omicron',
  'π': 'pi', 'Π': 'pi',
  'ρ': 'rho', 'Ρ': 'rho',
  'σ': 'sigma', 'ς': 'sigma', 'Σ': 'sigma',
  'τ': 'tau', 'Τ': 'tau',
  'υ': 'upsilon', 'Υ': 'upsilon',
  'φ': 'phi', 'ϕ': 'phi', 'Φ': 'phi',
  'χ': 'chi', 'Χ': 'chi',
  'ψ': 'psi', 'Ψ': 'psi',
  'ω': 'omega', 'Ω': 'omega'
};

export function normalizeDoi(doi){
  if(!doi || typeof doi !== 'string') return '';
  let d = doi.trim().toLowerCase();
  // Strip leading prefixes: "https://doi.org/", "http://dx.doi.org/", "http://doi.org/", "https://dx.doi.org/", "doi:"
  d = d.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  d = d.replace(/^doi:?\s*\/?/i, '');
  return d.trim();
}

// T-10: Decodes HTML entities cleanly without mutating literal '&'
export function decodeHtmlEntities(str){
  if(!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

// T-10: Dedicated normalizer for fingerprint deduplication where '&' equals 'and'
export function fingerprintNormalize(str){
  if(!str) return '';
  return decodeHtmlEntities(str)
    .replace(/\s*&\s*|\s+and\s+/gi, ' and ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalTitleFingerprint(title){
  if(!title || typeof title !== 'string') return '';
  // 1. Decode HTML entities and normalize ampersands for deduplication
  let s = fingerprintNormalize(title);

  // 2. Strip XML/HTML tags (both raw and decoded)
  s = s.replace(/<\/?[a-z0-9]+(?:\s+[^>]*)?>/gi, ' ');

  // 3. Unicode Normalization: NFKD decomposition
  s = s.normalize('NFKD');

  // 4. Strip zero-width characters (\u200B-\u200D, \uFEFF)
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');

  // 5. Replace non-breaking spaces (\u00A0, \u202F, \u2007, etc.) with standard space
  s = s.replace(/[\u00A0\u202F\u2007\u2009\u200A]/g, ' ');

  // 6. Convert typographic quotes to standard ASCII equivalents
  s = s.replace(/[\u2018\u2019\u201A\u201B\u2032\u0060\u00B4]/g, "'");
  s = s.replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"');

  // 7. Convert typographic dashes and hyphens to standard ASCII space
  s = s.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, ' ');

  // 8. Named Greek entity aliases
  s = s.replace(/&(alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|micro|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega);/gi, (_, g) => {
    return g.toLowerCase() === 'micro' ? 'mu' : g.toLowerCase();
  });

  // 9. Replace Greek letters with English names
  for(const [char, name] of Object.entries(GREEK_LETTER_MAP)){
    if(s.includes(char)){
      s = s.split(char).join(name);
    }
  }

  // 10. Remove all non-alphanumeric characters except spaces, collapse multiple spaces to one, and lowercase
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
