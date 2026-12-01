// Author name normalization & parsing
import { cleanHtmlText } from './text.js';

// ═══════════════════════════════════════════════════════════════
// CITATION FORMATTERS & AUTHOR PARSERS (Vancouver / APA / Harvard)
// ═══════════════════════════════════════════════════════════════

export const COMPOUND_SURNAME_PREFIXES = new Set(['van', 'von', 'de', 'der', 'di', 'al-', 'el-', 'da', 'del', 'della', 'du', 'la', 'le', 'ter', 'ten']);

/**
 * Standardize single author name to: "Surname Initials" without internal periods.
 * Supports compound surnames (e.g., "van", "von", "de", "der", "di", "al-", "el-")
 * and hyphenated surnames (e.g., "Gomez-Sanchez E").
 * Examples: "Roshdy R", "Smith JA", "Gomez-Sanchez E", "van Rossum G", "al-Khatib A"
 */
export function normalizeAuthorName(raw) {
  if (!raw) return '';
  let s = cleanHtmlText(String(raw)).trim();
  s = s.replace(/\s+/g, ' ');

  // Institutional / Corporate Author Check (e.g., "Society for Maternal-Fetal Medicine (SMFM)", "World Health Organization")
  const isCorporate = /\b(Society|Organization|Association|Committee|Group|Collaborative|Collaborators|College|Institute|Consortium|Task Force|Working Group|Panel|Agency|Foundation|Federation|Network|Team|Administration|Hospital)\b/i.test(s) || /\([A-Z0-9-]{2,}\)$/.test(s);
  if (isCorporate) {
    return s.replace(/\.$/, '');
  }

  // If already formatted like "Surname Initials" (e.g., "Öz ÖF", "Gomez-Sanchez E", "van Rossum G", "Smith JA")
  const mAlready = s.match(/^((?:(?:[Vv]an|[Vv]on|[Dd]e|[Dd]er|[Dd]i|[Aa]l-|[Ee]l-|[Dd]a|[Dd]el|[Dd]ella|[Dd]u|[Ll]a|[Ll]e|[Tt]er|[Tt]en)\s+)*[\p{L}\-']+(?:-[\p{L}\-']+)?)\s+(\p{Lu}{1,4})\.?$/u);
  if (mAlready) {
    return `${mAlready[1]} ${mAlready[2].replace(/\./g, '')}`;
  }

  // If "Surname, Firstname Middlename" or "Surname, Initials" (e.g., "Gomez-Sanchez, Eduardo")
  if (s.includes(',')) {
    const parts = s.split(',').map(p => p.trim());
    const surname = parts[0];
    const given = parts.slice(1).join(' ').trim();
    if (!given) return surname;
    const initials = given
      .replace(/[^\p{L}\s-]/gu, '')
      .split(/[\s-]+/)
      .filter(Boolean)
      .map(w => w[0].toUpperCase())
      .join('');
    return `${surname} ${initials}`.trim();
  }

  // Whitespace-separated tokens
  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) {
    return tokens[0];
  }

  // Check if last token is already uppercase initials (e.g. "Smith J.A.", "Öz ÖF", "Gomez-Sanchez E")
  const lastClean = tokens[tokens.length - 1].replace(/\./g, '');
  if (/^\p{Lu}{1,4}$/u.test(lastClean)) {
    const surname = tokens.slice(0, -1).join(' ');
    return `${surname} ${lastClean}`;
  }

  // Scan right-to-left for compound surname with prefixes (e.g., "Guido van Rossum", "Maria de la Cruz", "Eduardo Gomez-Sanchez")
  let surnameTokens = [tokens[tokens.length - 1]];
  let idx = tokens.length - 2;
  while (idx >= 0) {
    const lower = tokens[idx].toLowerCase();
    if (COMPOUND_SURNAME_PREFIXES.has(lower) || lower.endsWith('-')) {
      surnameTokens.unshift(tokens[idx]);
      idx--;
    } else {
      break;
    }
  }

  // Remaining tokens are given names
  const givenTokens = tokens.slice(0, idx + 1);
  const surname = surnameTokens.join(' ');

  if (givenTokens.length === 0) {
    return surname;
  }

  const initials = givenTokens
    .map(t => t.replace(/[^\p{L}]/gu, ''))
    .filter(Boolean)
    .map(w => w[0].toUpperCase())
    .join('');

  return `${surname} ${initials}`.trim();
}

/**
 * Parses raw author list input (string or array) into normalized author strings.
 */
export function parseRawAuthors(authorsInput) {
  if (!authorsInput) return [];
  if (Array.isArray(authorsInput)) {
    return authorsInput
      .map(a => typeof a === 'object' && a !== null ? (a.name || a.authorName || `${a.lastName || ''} ${a.firstName || ''}`.trim()) : String(a))
      .map(normalizeAuthorName)
      .filter(Boolean);
  }

  const str = cleanHtmlText(String(authorsInput)).trim();
  if (!str || str === 'Unknown Authors' || str === '—' || str.toLowerCase() === 'anonymous') {
    return [];
  }

  const cleanStr = str.replace(/\band\b/gi, ',').trim();

  // Split by semicolon if present
  if (cleanStr.includes(';')) {
    return cleanStr.split(/\s*;\s*/).map(normalizeAuthorName).filter(Boolean);
  }

  // If comma separated
  const commaTokens = cleanStr.split(/\s*,\s*/).filter(Boolean);
  const allLookAbbr = commaTokens.every(t => /^[\p{L}\-']+(?:\s+[\p{L}\-']+)*\s+\p{Lu}{1,4}\.?$/u.test(t.trim()) || t.split(/\s+/).length <= 2);
  if (allLookAbbr && commaTokens.length > 1) {
    return commaTokens.map(normalizeAuthorName).filter(Boolean);
  }

  // If pairs of Surname, Given Name
  if (commaTokens.length >= 2 && commaTokens.length % 2 === 0) {
    const pairs = [];
    let isPair = true;
    for (let i = 0; i < commaTokens.length; i += 2) {
      if (commaTokens[i].split(/\s+/).length > 2) {
        isPair = false;
        break;
      }
      pairs.push(`${commaTokens[i]}, ${commaTokens[i + 1]}`);
    }
    if (isPair) {
      return pairs.map(normalizeAuthorName).filter(Boolean);
    }
  }

  return commaTokens.map(normalizeAuthorName).filter(Boolean);
}

export function parseAuthorsList(authorsStr) {
  const normAuthors = parseRawAuthors(authorsStr);
  if (!normAuthors.length) {
    return [{ surname: 'Anonymous', initials: '', raw: 'Anonymous' }];
  }
  return normAuthors.map(a => {
    const isCorp = /\b(Society|Organization|Association|Committee|Group|Collaborative|Collaborators|College|Institute|Consortium|Task Force|Working Group|Panel|Agency|Foundation|Federation|Network|Team|Administration|Hospital)\b/i.test(a) || /\([A-Z0-9-]{2,}\)$/.test(a);
    if (isCorp) {
      return { surname: a, initials: '', raw: a };
    }
    const spaceIdx = a.lastIndexOf(' ');
    if (spaceIdx > 0) {
      return {
        surname: a.substring(0, spaceIdx),
        initials: a.substring(spaceIdx + 1),
        raw: a
      };
    }
    return { surname: a, initials: '', raw: a };
  });
}

/**
 * Requirement 1: Author Formatting
 * - 1 to 6 authors: list all authors separated by commas.
 * - > 6 authors: list the first 6 authors, followed by ", et al."
 * - If no author is supplied, use institutional source or default to "Anonymous."
 */
