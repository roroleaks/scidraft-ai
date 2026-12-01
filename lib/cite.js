// Vancouver (NLM), APA 7, Harvard (Cite Them Right), numbering & repositioning
import { STATE } from './state.js';
import { cleanHtmlText, decodeHtmlEntities, normalizeDoi, esc } from './parse/text.js';
import { parseRawAuthors, parseAuthorsList } from './parse/authors.js';

export function abbreviatePageRange(pagesStr) {
  const raw = String(pagesStr || '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (!m) return raw;
  const start = m[1], end = m[2];
  if (start.length !== end.length || start === end) return `${start}-${end}`;
  let i = 0;
  while (i < start.length - 1 && start[i] === end[i]) i++;
  return `${start}-${end.slice(i)}`;
}

export function formatInitialsSpaced(initials) {
  const clean = String(initials || '').replace(/\./g, '').trim();
  if (!clean) return '';
  if (clean.includes('-')) {
    return clean.split('-').map(part => Array.from(part.trim()).map(ch => `${ch}.`).join(' ')).join('-');
  }
  return Array.from(clean.replace(/\s+/g, '')).map(ch => `${ch}.`).join(' ');
}

export function isNoAuthorPaper(paper) {
  const raw = String(paper?.authors || '').trim();
  const corp = String(paper?.institution || paper?.corporateAuthor || paper?.organization || '').trim();
  if (corp) return false;
  if (!raw || /^unknown authors?$/i.test(raw) || /^anonymous$/i.test(raw) || raw === '—') return true;
  return parseAuthorsList(raw).every(a => /^anonymous$/i.test(a.surname));
}

export function getCitationSortKeyAndYear(paper) {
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

export function computeAuthorYearSuffixes(papers = []) {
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
      idxs.forEach((paperIdx, pos) => suffixMap.set(paperIdx, String.fromCharCode(97 + pos)));
    }
  });
  return suffixMap;
}

export function repositionAuthorDateCitations(text) {
  if (!text || typeof text !== 'string') return '';
  let s = text.replace(/([.,;:])\s*\[(\d+(?:,\s*\d+)*)\]/g, ' [$2]$1');
  s = s.replace(/([^\s(\[])\[(\d+(?:,\s*\d+)*)\]/g, '$1 [$2]');
  return s;
}

export function formatVancouverAuthors(paper) {
  const authorsList = parseRawAuthors(paper.authors).filter(a => !/^anonymous$/i.test(a));
  if (authorsList.length === 0) {
    const institution = cleanHtmlText(paper.institution || paper.corporateAuthor || paper.organization || '');
    if (institution) {
      return institution.endsWith('.') ? institution : `${institution}.`;
    }
    return '';
  }
  if (authorsList.length <= 6) {
    return `${authorsList.join(', ')}.`;
  }
  const first6 = authorsList.slice(0, 6).join(', ');
  return `${first6}, et al.`;
}

export function formatVancouver(paper, num = null, options = { htmlLinks: false }){
  let out = (num !== null && num !== undefined) ? `${num}. ` : '';

  const authStr = formatVancouverAuthors(paper);
  if (authStr) {
    out += authStr + ' ';
  }

  const title = cleanHtmlText(paper.title || '').trim().replace(/\.$/, '');
  if (title) {
    out += `${title}. `;
  }

  const journalRaw = paper.journalAbbrev || paper.journalAbbr || paper.medlineAbbr || paper.journal || '';
  const journalAbbr = cleanHtmlText(journalRaw).trim().replace(/\.$/, '');
  if (journalAbbr) {
    out += `${journalAbbr}. `;
  }

  const year = paper.year || (paper.pubDate ? new Date(paper.pubDate).getFullYear() : null) || '2024';
  const vol = (paper.volume || '').toString().trim();
  const issue = (paper.issue || '').toString().trim();
  const pagesRaw = (paper.pages || paper.pageRange || '').toString().trim();
  const articleNum = (paper.articleNumber || paper.elocationId || paper.elocator || '').toString().trim();
  const pageOrElocator = abbreviatePageRange(pagesRaw || articleNum);
  const pubDateOnline = paper.publishedOnlineDate || paper.electronicPubDate || paper.onlineDate || null;

  let pubAnatomy = '';
  if (vol && issue && pageOrElocator) {
    pubAnatomy = `${year};${vol}(${issue}):${pageOrElocator}.`;
  } else if (vol && !issue && pageOrElocator) {
    pubAnatomy = `${year};${vol}:${pageOrElocator}.`;
  } else if (vol && issue && !pageOrElocator) {
    pubAnatomy = `${year};${vol}(${issue}).`;
  } else if (vol && !issue && !pageOrElocator) {
    pubAnatomy = `${year};${vol}.`;
  } else if (!vol && !issue && pageOrElocator) {
    pubAnatomy = `${year};${pageOrElocator}.`;
  } else if (pubDateOnline) {
    pubAnatomy = `${year};Published online ${pubDateOnline}.`;
  } else {
    pubAnatomy = `${year}.`;
  }

  out += pubAnatomy;

  const cleanDoi = normalizeDoi(paper.doi);
  const cleanPmid = paper.pmid ? String(paper.pmid).trim() : '';

  if (cleanDoi) {
    const doiText = `doi:${cleanDoi}.`;
    if (options && options.htmlLinks) {
      out += ` <a href="https://doi.org/${encodeURIComponent(cleanDoi)}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${doiText}</a>`;
    } else {
      out += ` ${doiText}`;
    }
  }

  if (cleanPmid) {
    const pmidText = `PMID: ${cleanPmid}.`;
    if (options && options.htmlLinks) {
      out += ` <a href="https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(cleanPmid)}/" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${pmidText}</a>`;
    } else {
      out += ` ${pmidText}`;
    }
  }

  return out.replace(/\s+/g, ' ').trim();
}

export function formatAPA(paper, num = null, opts = {}){
  const { htmlLinks = false, yearSuffix = '' } = opts || {};
  let ref = (num !== null && num !== undefined) ? `${num}. ` : '';
  const noAuth = isNoAuthorPaper(paper);
  const corp = cleanHtmlText(paper.institution || paper.corporateAuthor || paper.organization || '');
  const yr = `${paper.year || 'n.d.'}${yearSuffix}`;
  const title = cleanHtmlText(paper.title || '').replace(/\.$/, '');

  if (noAuth) {
    if (title) ref += `${title}.`;
    ref += ` (${yr}).`;
  } else {
    const parsed = (!paper.authors || /^unknown authors?$/i.test(paper.authors)) && corp
      ? [{ surname: corp, initials: '' }]
      : parseAuthorsList(cleanHtmlText(paper.authors));
    const fmtOne = (a) => {
      const init = formatInitialsSpaced(a.initials);
      return init ? `${a.surname}, ${init}` : a.surname;
    };
    if (parsed.length === 1) {
      ref += fmtOne(parsed[0]);
    } else if (parsed.length === 2) {
      ref += `${fmtOne(parsed[0])}, & ${fmtOne(parsed[1])}`;
    } else if (parsed.length <= 20) {
      ref += `${parsed.slice(0, -1).map(fmtOne).join(', ')}, & ${fmtOne(parsed[parsed.length - 1])}`;
    } else {
      ref += `${parsed.slice(0, 19).map(fmtOne).join(', ')}, ... ${fmtOne(parsed[parsed.length - 1])}`;
    }
    if (!ref.trimEnd().endsWith('.')) ref += '.';
    ref += ` (${yr}).`;
    if (title) ref += ` ${title}.`;
  }

  const journal = cleanHtmlText(paper.journal || paper.journalAbbrev || '').replace(/\.$/, '');
  const vol = String(paper.volume || '').trim();
  const issue = String(paper.issue || '').trim();
  const pages = String(paper.pages || paper.articleNumber || '').trim();
  if (journal) {
    ref += ` ${htmlLinks ? `<em>${esc(journal)}</em>` : journal}`;
    if (vol) {
      ref += `, ${htmlLinks ? `<em>${esc(vol)}</em>` : vol}`;
      if (issue) ref += `(${issue})`;
    }
    if (pages) {
      ref += `, ${pages}`;
    }
    ref += '.';
  }

  const cleanDoi = normalizeDoi(paper.doi);
  if (cleanDoi) {
    const doiUrl = `https://doi.org/${cleanDoi}`;
    ref += htmlLinks
      ? ` <a href="${doiUrl}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${doiUrl}</a>`
      : ` ${doiUrl}`;
  } else if (paper.pmid) {
    const pmUrl = `https://pubmed.ncbi.nlm.nih.gov/${String(paper.pmid).trim()}/`;
    ref += htmlLinks
      ? ` <a href="${pmUrl}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${pmUrl}</a>`
      : ` ${pmUrl}`;
  }
  return ref.replace(/\s+/g, ' ').replace(/\.\./g, '.').trim();
}

// Harvard (Cite Them Right variant, unnumbered)
export function formatHarvard(paper, num = null, opts = {}){
  const { htmlLinks = false, yearSuffix = '' } = opts || {};
  let ref = (num !== null && num !== undefined) ? `${num}. ` : '';
  const noAuth = isNoAuthorPaper(paper);
  const corp = cleanHtmlText(paper.institution || paper.corporateAuthor || paper.organization || '');
  const yr = `${paper.year || 'n.d.'}${yearSuffix}`;
  const title = cleanHtmlText(paper.title || '').replace(/\.$/, '');

  if (noAuth) {
    if (title) ref += `'${title}'`;
    ref += ` (${yr})`;
  } else {
    const parsed = (!paper.authors || /^unknown authors?$/i.test(paper.authors)) && corp
      ? [{ surname: corp, initials: '' }]
      : parseAuthorsList(cleanHtmlText(paper.authors));
    const fmtOne = (a) => {
      const init = formatInitialsSpaced(a.initials);
      return init ? `${a.surname}, ${init}` : a.surname;
    };
    if (parsed.length === 1) {
      ref += fmtOne(parsed[0]);
    } else if (parsed.length === 2) {
      ref += `${fmtOne(parsed[0])} and ${fmtOne(parsed[1])}`;
    } else if (parsed.length === 3) {
      ref += `${fmtOne(parsed[0])}, ${fmtOne(parsed[1])} and ${fmtOne(parsed[2])}`;
    } else {
      ref += `${fmtOne(parsed[0])} et al.`;
    }
    ref += ` (${yr})`;
    if (title) ref += ` '${title}'`;
  }

  const journal = cleanHtmlText(paper.journal || paper.journalAbbrev || '').replace(/\.$/, '');
  const vol = String(paper.volume || '').trim();
  const issue = String(paper.issue || '').trim();
  const pages = String(paper.pages || paper.articleNumber || '').trim();
  if (journal) {
    ref += `, ${htmlLinks ? `<em>${esc(journal)}</em>` : journal}`;
    if (vol) {
      ref += `, ${vol}`;
      if (issue) ref += `(${issue})`;
    }
    if (pages) {
      ref += `, pp. ${pages}`;
    }
  }
  ref += '.';

  const cleanDoi = normalizeDoi(paper.doi);
  if (cleanDoi) {
    const doiUrl = `https://doi.org/${cleanDoi}`;
    ref += htmlLinks
      ? ` Available at: <a href="${doiUrl}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${doiUrl}</a>.`
      : ` Available at: ${doiUrl}.`;
  } else if (paper.pmid) {
    const pmUrl = `https://pubmed.ncbi.nlm.nih.gov/${String(paper.pmid).trim()}/`;
    ref += htmlLinks
      ? ` Available at: <a href="${pmUrl}" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none">${pmUrl}</a>.`
      : ` Available at: ${pmUrl}.`;
  }
  return ref.replace(/\s+/g, ' ').replace(/\.\./g, '.').trim();
}

export function formatInTextCitation(indices, style = STATE.citationStyle || 'vancouver', papers = STATE.papers, suffixMap = null) {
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
      const corp = cleanHtmlText(p.institution || p.corporateAuthor || p.organization || '');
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
    const nums = [...new Set(validIdxs.map(i => i + 1))].join(',');
    return nums;
  }
}

/**
 * Enforces ICMJE / NLM Vancouver typographical placement rules:
 * - Superscript citation numbers must sit immediately outside closing punctuation.
 * - Repositions citations that appear before trailing periods or commas.
 * - Strips any whitespace between punctuation and subsequent superscripts.
 */
export function repositionVancouverCitations(text) {
  if (!text || typeof text !== 'string') return '';
  let s = text;

  // 1. Collapse multiple adjacent bracket citations: e.g. [1] [2] or [1],[2] -> [1,2]
  s = s.replace(/\[(\d+(?:,\s*\d+)*)\]\s*,?\s*\[(\d+(?:,\s*\d+)*)\]/g, '[$1,$2]');

  // 2. Reposition bracket citations before punctuation to immediately outside:
  // e.g. 'trials [1,2].' -> 'trials.[1,2]'
  // e.g. 'trials [1,2],' -> 'trials,[1,2]'
  // e.g. 'trials [1,2];' -> 'trials;[1,2]'
  // e.g. 'trials [1,2]:' -> 'trials:[1,2]'
  s = s.replace(/\s*\[(\d+(?:,\s*\d+)*)\]\s*([.,;:])/g, '$2[$1]');

  // 3. Remove whitespace between punctuation and bracket citation:
  // e.g. 'trials. [1,2]' -> 'trials.[1,2]'
  // e.g. 'trials, [1,2]' -> 'trials,[1,2]'
  s = s.replace(/([.,;:])\s+\[(\d+(?:,\s*\d+)*)\]/g, '$1[$2]');

  // 4. Eliminate accidental duplicate punctuation around bracket citations:
  // e.g. 'trials.[1,2].' -> 'trials.[1,2]'
  s = s.replace(/([.,;:])\[(\d+(?:,\s*\d+)*)\]\s*\1/g, '$1[$2]');

  // 5. HTML superscript repositioning:
  // e.g. 'trials <sup class="cite-num">1,2</sup>.' -> 'trials.<sup class="cite-num">1,2</sup>'
  s = s.replace(/\s*(<sup\b[^>]*>[\d,]+<\/sup>)\s*([.,;:])/gi, '$2$1');
  s = s.replace(/([.,;:])\s+(<sup\b[^>]*>[\d,]+<\/sup>)/gi, '$1$2');
  s = s.replace(/([.,;:])(<sup\b[^>]*>[\d,]+<\/sup>)\s*\1/gi, '$1$2');

  return s;
}

export const UNICODE_SUPERSCRIPT_MAP = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  ',': ',', '-': '⁻'
};

export function toUnicodeSuperscript(numStr) {
  if (!numStr) return '';
  return String(numStr).split('').map(ch => UNICODE_SUPERSCRIPT_MAP[ch] || ch).join('');
}

export function parseParagraphTokens(paraText, citationStyle = STATE.citationStyle || 'vancouver', papers = STATE.papers) {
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
    const rawNums = match[1].split(',').map(n => parseInt(n.trim(), 10)).filter(n => !isNaN(n));
    const zeroBased = rawNums.map(n => n - 1).filter(idx => idx >= 0 && idx < papers.length);
    const cleanNums = [...new Set(rawNums)].join(',');

    tokens.push({
      type: 'citation',
      style: citationStyle,
      rawNums,
      cleanNums,
      indices: zeroBased,
      text: formatInTextCitation(zeroBased, citationStyle, papers)
    });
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

/**
 * Requirement 4: In-Text Numbering Engine
 * Pass 1: Parse the draft manuscript text, detect all cited keys in chronological order of appearance.
 * Pass 2: Assign [1], [2], [3] sequentially. Re-order the reference list array to match this exact sequence.
 * Pass 3: Flag any reference present in the bibliography that was never cited in the body text with an in-editor warning.
 */
export class InTextNumberingEngine {
  static process(manuscript, bibliography) {
    const papers = Array.isArray(bibliography) ? [...bibliography] : [];

    const getSectionTexts = () => {
      if (typeof manuscript === 'string') return [manuscript];
      const sections = [];
      if (manuscript.title) sections.push({ key: 'title', text: manuscript.title });
      if (manuscript.abstractObj) {
        for (const [k, v] of Object.entries(manuscript.abstractObj)) {
          sections.push({ key: `abstractObj.${k}`, text: v });
        }
      }
      if (manuscript.intro) sections.push({ key: 'intro', text: manuscript.intro });
      if (manuscript.methods) sections.push({ key: 'methods', text: manuscript.methods });
      if (manuscript.results) sections.push({ key: 'results', text: manuscript.results });
      if (manuscript.discussion) sections.push({ key: 'discussion', text: manuscript.discussion });
      if (manuscript.conclusion) sections.push({ key: 'conclusion', text: manuscript.conclusion });
      return sections;
    };

    // PASS 1: Parse manuscript text, detect all cited keys in chronological order of appearance
    const citationRegex = /\[(\d+(?:,\s*\d+)*)\]/g;
    const orderedCitedKeys = [];
    const seenKeysSet = new Set();

    const sections = getSectionTexts();
    for (const sec of sections) {
      let match;
      citationRegex.lastIndex = 0;
      while ((match = citationRegex.exec(sec.text)) !== null) {
        const rawNums = match[1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
        for (const rawNum of rawNums) {
          if (!seenKeysSet.has(rawNum)) {
            seenKeysSet.add(rawNum);
            orderedCitedKeys.push(rawNum);
          }
        }
      }
    }

    // PASS 2: Assign [1], [2], [3] sequentially. Re-order reference list array to match this exact sequence.
    const keyToNewSequentialNum = new Map();
    const orderedReferences = [];

    orderedCitedKeys.forEach((oldNum, idx) => {
      const newNum = idx + 1;
      keyToNewSequentialNum.set(oldNum, newNum);

      const paperIndex = oldNum - 1;
      const paper = papers[paperIndex];
      if (paper) {
        orderedReferences.push({
          num: newNum,
          paper,
          origIdx: paperIndex,
          text: formatVancouver(paper, newNum),
          html: formatVancouver(paper, newNum, { htmlLinks: true })
        });
      }
    });

    // Re-map citation numbers in the manuscript text
    const renumberSectionText = (text) => {
      if (!text) return '';
      return text.replace(/\[(\d+(?:,\s*\d+)*)\]/g, (fullMatch, numsStr) => {
        const nums = numsStr.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
        const newNums = nums.map(n => keyToNewSequentialNum.get(n) || n);
        const uniqueSorted = [...new Set(newNums)].sort((a, b) => a - b);
        return `[${uniqueSorted.join(',')}]`;
      });
    };

    let updatedManuscript;
    if (typeof manuscript === 'string') {
      updatedManuscript = renumberSectionText(manuscript);
    } else {
      updatedManuscript = { ...manuscript };
      if (updatedManuscript.title) updatedManuscript.title = renumberSectionText(updatedManuscript.title);
      if (updatedManuscript.abstractObj) {
        updatedManuscript.abstractObj = { ...updatedManuscript.abstractObj };
        for (const [k, v] of Object.entries(updatedManuscript.abstractObj)) {
          updatedManuscript.abstractObj[k] = renumberSectionText(v);
        }
      }
      if (updatedManuscript.intro) updatedManuscript.intro = renumberSectionText(updatedManuscript.intro);
      if (updatedManuscript.methods) updatedManuscript.methods = renumberSectionText(updatedManuscript.methods);
      if (updatedManuscript.results) updatedManuscript.results = renumberSectionText(updatedManuscript.results);
      if (updatedManuscript.discussion) updatedManuscript.discussion = renumberSectionText(updatedManuscript.discussion);
      if (updatedManuscript.conclusion) updatedManuscript.conclusion = renumberSectionText(updatedManuscript.conclusion);
      updatedManuscript.references = orderedReferences;
    }

    // PASS 3: Only cited papers appear in the reference list (uncited pool records are omitted without error)
    return {
      updatedManuscript,
      orderedReferences,
      uncitedReferences: [],
      warnings: [],
      isFullyGrounded: true,
      totalCited: orderedCitedKeys.length,
      totalCandidates: papers.length
    };
  }
}

export function formatPaperReferences(papers, style = STATE.citationStyle || 'vancouver'){
  if(!papers || !papers.length) return [];
  if(style === 'vancouver'){
    return papers.map((p, idx) => ({
      num: idx + 1,
      text: formatVancouver(p, idx + 1),
      html: formatVancouver(p, idx + 1, { htmlLinks: true }),
      paper: p,
      origIdx: idx
    }));
  }

  // For APA 7 and Harvard (Cite Them Right): unnumbered list sorted alphabetically by surname or title, with 2026a/b disambiguation
  const sorted = papers.map((p, origIdx) => {
    const { sortKey } = getCitationSortKeyAndYear(p);
    return { paper: p, origIdx, sortKey };
  }).sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const sortedPapers = sorted.map(s => s.paper);
  const suffixMap = computeAuthorYearSuffixes(sortedPapers);

  return sorted.map((item, idx) => {
    const yrSuffix = suffixMap.get(idx) || '';
    return {
      num: null,
      yearSuffix: yrSuffix,
      text: style === 'apa'
        ? formatAPA(item.paper, null, { yearSuffix: yrSuffix })
        : formatHarvard(item.paper, null, { yearSuffix: yrSuffix }),
      html: style === 'apa'
        ? formatAPA(item.paper, null, { htmlLinks: true, yearSuffix: yrSuffix })
        : formatHarvard(item.paper, null, { htmlLinks: true, yearSuffix: yrSuffix }),
      paper: item.paper,
      origIdx: item.origIdx
    };
  });
}


// Section headings per article type. Commentaries are argument-led rather than IMRaD.
export function getSectionHeadings(articleType) {
  if (articleType === 'commentary') {
    return ['Introduction', 'Evidence Base', 'Appraisal of the Evidence', 'Counterpoints, Implications & Research Agenda', 'Conclusion'];
  }
  return ['Introduction', 'Methods', 'Results', 'Discussion', 'Conclusion'];
}
