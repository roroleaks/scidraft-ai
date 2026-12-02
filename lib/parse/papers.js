// Source response parsers, deduplication, balancing & labels
import { STATE } from '../state.js';
import { cleanHtmlText, decodeHtmlEntities, normalizeDoi, canonicalTitleFingerprint, isEditorialNotice } from './text.js';
import { parseAuthorsList } from './authors.js';

export function getActiveDatabasesLabel(sources = STATE.selectedSources, options = {}) {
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

export function formatSourceCountsSummary(sources = STATE.selectedSources, sourceCounts = {}, failedEngines = []) {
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

export function parsePubMedXml(xmlText) {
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
    // Strip ReferenceList so cited references never pollute the article's own PMID/DOI/PMCID
    const cleanArt = artXml.replace(/<ReferenceList\b[\s\S]*?<\/ReferenceList>/gi, '');

    const medlineMatch = cleanArt.match(/<MedlineCitation\b([^>]*)>([\s\S]*?)<\/MedlineCitation>/i);
    const medlineAttrs = medlineMatch ? medlineMatch[1] : '';
    const medlineBody = medlineMatch ? medlineMatch[2] : cleanArt;
    const statusMatch = medlineAttrs.match(/\bStatus="([^"]+)"/i);
    const medlineStatus = statusMatch ? statusMatch[1].trim() : '';
    const isMedline = medlineStatus === 'MEDLINE';

    const pmidMatch = medlineBody.match(/^\s*(?:<[^>]+>)*?<PMID\b[^>]*>(\d+)<\/PMID>/i) || medlineBody.match(/<PMID\b[^>]*>(\d+)<\/PMID>/i);
    const pmid = pmidMatch ? pmidMatch[1].trim() : '';

    const articleBlock = getTag(medlineBody, 'Article') || medlineBody;
    const title = stripTags(getTag(articleBlock, 'ArticleTitle')).replace(/\.$/, '') || 'Untitled';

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

    const pubmedDataBlock = getTag(cleanArt, 'PubmedData') || cleanArt;
    const artIdListBlock = getTag(pubmedDataBlock, 'ArticleIdList');
    const doiMatch = artIdListBlock.match(/<ArticleId\b[^>]*IdType="doi"[^>]*>([\s\S]*?)<\/ArticleId>/i)
      || articleBlock.match(/<ELocationID\b[^>]*EIdType="doi"[^>]*>([\s\S]*?)<\/ELocationID>/i);
    const doi = doiMatch ? normalizeDoi(stripTags(doiMatch[1])) : '';
    const pmcMatch = artIdListBlock.match(/<ArticleId\b[^>]*IdType="pmc"[^>]*>([\s\S]*?)<\/ArticleId>/i);
    const pmcid = pmcMatch ? stripTags(pmcMatch[1]).toUpperCase() : '';

    const ptBlock = getTag(articleBlock, 'PublicationTypeList');
    const pubTypes = [...ptBlock.matchAll(/<PublicationType\b[^>]*>([\s\S]*?)<\/PublicationType>/gi)]
      .map(m => stripTags(m[1]))
      .filter(Boolean);

    const meshBlock = getTag(medlineBody, 'MeshHeadingList');
    const meshTerms = [...meshBlock.matchAll(/<DescriptorName\b[^>]*>([\s\S]*?)<\/DescriptorName>/gi)]
      .map(m => stripTags(m[1]))
      .filter(Boolean);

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
      pubType: pubTypes.join(', '),
      pubTypes,
      meshTerms,
      medlineStatus,
      isMedline,
      retractionNotices,
      erratumNotices,
      isRetracted,
      isOpenAccess: false,
      openAccessPdfUrl: pmcid ? `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcid}&blobtype=pdf` : '',
      hasPDF: Boolean(pmcid),
      citedBy: 0
    };
  });
}

export function parseAuthors(item){
  const rawList = item?.authorList?.author;
  const list = Array.isArray(rawList) ? rawList : (rawList ? [rawList] : []);
  if(list.length > 0){
    const formatted = list.map(a => {
      if(!a) return '';
      if(a.collectiveName) return String(a.collectiveName).trim();
      const last = (a.lastName || '').trim();
      const init = (a.initials || '').replace(/\./g, '').trim();
      if(last && init) return `${last} ${init}`;
      if(last && a.firstName){
        const derived = String(a.firstName).trim().split(/[\s-]+/).filter(Boolean).map(w => w[0].toUpperCase()).join('');
        return derived ? `${last} ${derived}` : last;
      }
      if(last) return last;
      return (a.fullName || '').trim();
    }).filter(Boolean);
    if(formatted.length > 0) return formatted.join(', ');
  }
  if(item?.authorString) return item.authorString.replace(/\.?\s*Electronic address:\s*\S+@\S+/gi, '').replace(/[\s,;]+$/, '').trim();
  return 'Unknown Authors';
}

export function parsePapers(results){
  return (results || []).map(item => {
    const jInfo = item.journalInfo || {};
    const jMeta = jInfo.journal || {};
    const fullJournal = cleanHtmlText(jMeta.title || item.journalTitle || item.journal?.title || '');
    const abbrevJournal = cleanHtmlText(
      jMeta.isoabbreviation || jMeta.medlineAbbreviation || item.journalAbbrev || item.journalAbbr || fullJournal || ''
    );
    const volume = String(jInfo.volume ?? item.journalVolume ?? item.volume ?? '').trim();
    const issue = String(jInfo.issue ?? item.issue ?? '').trim();
    const pages = String(item.pageInfo ?? item.pages ?? '').trim();
    const year = parseInt(item.pubYear || jInfo.yearOfPublication || (item.firstPublicationDate || '2000').substring(0, 4), 10) || 2000;

    const rawPubTypes = item.pubTypeList?.pubType ?? item.pubType;
    const pubTypes = Array.isArray(rawPubTypes)
      ? rawPubTypes.map(t => cleanHtmlText(String(t))).filter(Boolean)
      : (rawPubTypes ? [cleanHtmlText(String(rawPubTypes))].filter(Boolean) : []);

    return {
      title:         cleanHtmlText(item.title).replace(/\.$/,'') || 'Untitled',
      authors:       cleanHtmlText(parseAuthors(item)),
      year,
      abstract:      cleanHtmlText(item.abstractText||item.abstract||''),
      journal:       fullJournal,
      journalAbbrev: abbrevJournal,
      journalAbbr:   abbrevJournal,
      volume,
      issue,
      pages,
      doi:           (item.doi||'').trim(),
      pmid:          (item.pmid||'').trim(),
      pmcid:         (item.pmcid||'').trim(),
      isOpenAccess:  item.isOpenAccess === 'Y',
      hasPDF:        item.hasPDF === 'Y',
      pubTypes,
      pubType:       pubTypes.join(', '),
      citedBy:       item.citedByCount||0,
      meshTerms:     Array.isArray(item.meshHeadingList?.meshHeading)
                       ? item.meshHeadingList.meshHeading.map(m=>typeof m==='string'?m:(m.descriptorName||m.meshHeading||'')).filter(Boolean)
                       : (item.meshHeadingList?.meshHeading?.descriptorName ? [item.meshHeadingList.meshHeading.descriptorName] : []),
      keywords:      Array.isArray(item.keywordList?.keyword)
                       ? item.keywordList.keyword.filter(Boolean)
                       : (item.keywordList?.keyword ? [item.keywordList.keyword] : []),
      source:        'epmc',
      sources:       ['Europe PMC']
    };
  }).filter(p => !isEditorialNotice(p));
}

export function parseS2Papers(data){
  return (data || []).map(item => {
    const ext = item.externalIds || {};
    const authors = Array.isArray(item.authors) && item.authors.length
      ? item.authors.map(a => a.name).filter(Boolean).join(', ')
      : 'Unknown Authors';
    const journal = (item.venue || item.publicationVenue?.name || item.journal?.name || '').trim();
    const volume = (item.journal?.volume || '').trim();
    const pages = (item.journal?.pages || '').trim();
    const doi = (ext.DOI || '').trim();
    const pmid = (ext.PubMed || '').trim();
    const pmcid = (ext.PubMedCentral || '').trim();
    const isOA = Boolean(item.openAccessPdf?.url);
    const hasPDF = Boolean(item.openAccessPdf?.url);
    const pubType = Array.isArray(item.publicationTypes) ? item.publicationTypes.join(', ') : (item.publicationTypes || '');
    const keywords = Array.isArray(item.fieldsOfStudy) ? item.fieldsOfStudy.filter(Boolean) : [];

    return {
      title:        cleanHtmlText(item.title).replace(/\.$/, '') || 'Untitled',
      authors:      cleanHtmlText(authors),
      year:         parseInt(item.year) || 2020,
      abstract:     cleanHtmlText(item.abstract || ''),
      journal:      cleanHtmlText(journal),
      volume,
      issue:        '',
      pages,
      doi,
      pmid,
      pmcid,
      isOpenAccess: isOA,
      hasPDF,
      pubType,
      citedBy:      item.citationCount || 0,
      meshTerms:    [],
      keywords,
      source:       's2',
      sources:      ['Semantic Scholar'],
      s2PaperId:    item.paperId || '',
      s2Url:        item.paperId ? `https://www.semanticscholar.org/paper/${item.paperId}` : '',
      openAccessPdfUrl: item.openAccessPdf?.url || ''
    };
  }).filter(p => !isEditorialNotice(p));
}

export function isAllowedCrossrefType(itemType, includeProceedings = false) {
  if (!itemType) return true;
  const t = String(itemType).trim().toLowerCase();
  if (t === 'journal-article') return true;
  if (includeProceedings && (t === 'proceedings-article' || t === 'proceedings')) return true;
  return false;
}

export function extractCrossrefUpdateStatus(item) {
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

export function reconstructOpenAlexAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const words = [];
  for (const [w, positions] of Object.entries(invertedIndex)) {
    if (Array.isArray(positions)) {
      for (const pos of positions) {
        if (typeof pos === 'number' && pos >= 0) words[pos] = w;
      }
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

export function parseCrossrefPapers(items, opts = {}) {
  if (!Array.isArray(items)) return [];
  const includeProceedings = Boolean(opts.includeProceedings);
  return items.map((item, idx) => {
    if (!item || !isAllowedCrossrefType(item.type, includeProceedings)) return null;
    const title = Array.isArray(item.title) ? item.title[0] : (item.title || '');
    if (!title) return null;

    let authors = '';
    if (Array.isArray(item.author) && item.author.length > 0) {
      authors = item.author.map(a => {
        if (a.name) return a.name;
        const family = a.family || '';
        const given = a.given || '';
        return family ? (given ? `${family} ${given}` : family) : (given || 'Author');
      }).join(', ');
    } else {
      authors = 'Unknown Authors';
    }

    let year = null;
    const dp = item['published-print']?.['date-parts'] || item['published-online']?.['date-parts'] || item.created?.['date-parts'];
    if (dp && dp[0] && dp[0][0]) year = parseInt(dp[0][0], 10);
    if (!year) year = new Date().getFullYear();

    const journal = Array.isArray(item['container-title']) ? item['container-title'][0] : (item['container-title'] || '');
    const journalShort = Array.isArray(item['short-container-title']) ? item['short-container-title'][0] : (item['short-container-title'] || '');
    const volume = item.volume ? String(item.volume).trim() : '';
    const issue = item.issue ? String(item.issue).trim() : '';
    const pages = item.page ? String(item.page).trim() : '';
    const rawDoi = item.DOI ? String(item.DOI).trim() : '';
    const cleanDoi = normalizeDoi(rawDoi);
    const url = item.URL || (cleanDoi ? `https://doi.org/${cleanDoi}` : '');
    const abstract = cleanHtmlText(item.abstract || '');
    const updateInfo = extractCrossrefUpdateStatus(item);

    return {
      id: `crossref_${cleanDoi || idx}`,
      source: 'crossref',
      sources: ['Crossref'],
      title: cleanHtmlText(title),
      authors: cleanHtmlText(authors),
      journal: cleanHtmlText(journal),
      journalAbbrev: cleanHtmlText(journalShort || journal),
      journalAbbr: cleanHtmlText(journalShort || journal),
      year,
      volume,
      issue,
      pages,
      doi: cleanDoi,
      pmid: '',
      pmcid: '',
      url,
      abstract,
      citedBy: item['is-referenced-by-count'] || 0,
      isOpenAccess: false,
      isRetracted: updateInfo.isRetracted,
      updateStatus: updateInfo.updateStatus,
      updateNotices: updateInfo.updateNotices,
      _crUpdateChecked: true,
      pubType: item.type ? (item.type.charAt(0).toUpperCase() + item.type.slice(1).replace(/-/g, ' ')) : 'Journal Article'
    };
  }).filter(Boolean);
}

export function parseOpenAlexPapers(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item, idx) => {
    const title = item.title || item.display_name || '';
    if (!title) return null;

    let authors = '';
    if (Array.isArray(item.authorships) && item.authorships.length > 0) {
      authors = item.authorships.map(a => a.author?.display_name || '').filter(Boolean).join(', ');
    }
    if (!authors) authors = 'Unknown Authors';

    const year = item.publication_year || (item.publication_date ? new Date(item.publication_date).getFullYear() : new Date().getFullYear());
    const journal = item.primary_location?.source?.display_name || item.host_venue?.name || '';

    const bib = item.biblio || {};
    const volume = bib.volume ? String(bib.volume) : '';
    const issue = bib.issue ? String(bib.issue) : '';
    const pages = (bib.first_page && bib.last_page) ? `${bib.first_page}-${bib.last_page}` : (bib.first_page ? String(bib.first_page) : '');

    let rawDoi = item.doi ? item.doi.replace(/^https?:\/\/doi\.org\//i, '') : '';
    const cleanDoi = normalizeDoi(rawDoi);
    const pmid = item.ids?.pmid ? item.ids.pmid.replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '').replace(/\//g, '') : '';
    const isOpenAccess = Boolean(item.open_access?.is_oa);
    const openAccessPdfUrl = item.open_access?.oa_url || '';
    const abstract = reconstructOpenAlexAbstract(item.abstract_inverted_index);

    return {
      id: `openalex_${item.id || idx}`,
      source: 'openalex',
      sources: ['OpenAlex'],
      title: cleanHtmlText(title),
      authors: cleanHtmlText(authors),
      journal: cleanHtmlText(journal),
      year,
      volume,
      issue,
      pages,
      doi: cleanDoi,
      pmid,
      pmcid: '',
      url: item.doi || (item.id ? `https://openalex.org/${item.id.split('/').pop()}` : ''),
      abstract: cleanHtmlText(abstract),
      citedBy: item.cited_by_count || 0,
      isOpenAccess,
      openAccessPdfUrl,
      isRetracted: Boolean(item.is_retracted),
      pubTypes: item.type ? [item.type] : ['Journal Article'],
      pubType: item.type ? (item.type.charAt(0).toUpperCase() + item.type.slice(1)) : 'Journal Article'
    };
  }).filter(Boolean);
}

export function parseScholarPapers(organicResults) {
  if (!Array.isArray(organicResults)) return [];
  return organicResults.map((item, idx) => {
    const title = cleanHtmlText(item?.title || '');
    if (!title) return null;

    const summary = cleanHtmlText(item?.publication_info?.summary || '');
    let authors = '';
    if (Array.isArray(item?.publication_info?.authors) && item.publication_info.authors.length > 0) {
      authors = item.publication_info.authors.map(a => cleanHtmlText(a?.name || '')).filter(Boolean).join(', ');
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
      abstract: cleanHtmlText(item?.snippet || ''),
      citedBy,
      isOpenAccess: Boolean(pdfRes),
      openAccessPdfUrl: pdfRes ? String(pdfRes.link).trim() : '',
      pubType: 'Scholar Record'
    };
  }).filter(Boolean);
}

export function deduplicatePapers(rawPapers){
  const seen = new Map();
  let dupCount = 0;
  let mergedCount = 0;
  const retractedRecords = [];
  const srcNameMap = {
    pubmed: 'PubMed',
    epmc: 'Europe PMC',
    s2: 'Semantic Scholar',
    crossref: 'Crossref',
    openalex: 'OpenAlex',
    scholar: 'Google Scholar'
  };

  for(const p of rawPapers){
    if(p?.isRetracted || isEditorialNotice(p)) {
      retractedRecords.push(p);
      continue;
    }
    const keys = [];

    // 1. PMID Normalization (primary key per P05)
    const normPmid = (p.pmid && String(p.pmid).trim()) ? String(p.pmid).trim() : '';
    if(normPmid){
      keys.push('pmid:' + normPmid);
      p.pmid = normPmid;
    }

    // 2. Canonical DOI Normalization
    const normDoi = normalizeDoi(p.doi);
    if(normDoi){
      keys.push('doi:' + normDoi);
      p.doi = normDoi;
    }

    // 3. Canonical Title Fingerprinting
    const fpTitle = canonicalTitleFingerprint(p.title);
    if(fpTitle.length > 10){
      keys.push('title:' + fpTitle);
    }

    // 4. S2 Paper ID Key
    const s2Id = (p.s2PaperId && String(p.s2PaperId).trim()) ? String(p.s2PaperId).trim() : '';
    if(s2Id){
      keys.push('s2:' + s2Id);
    }

    let existing = null;
    for(const k of keys){
      if(seen.has(k)){
        existing = seen.get(k);
        break;
      }
    }

    const incomingSources = (Array.isArray(p.sources) && p.sources.length ? p.sources : [p.source || 'epmc'])
      .map(s => srcNameMap[s] || s)
      .filter(s => s && s !== 'both' && s !== 'multi');

    if(existing){
      dupCount++;
      const existingSources = (Array.isArray(existing.sources) && existing.sources.length ? existing.sources : [existing.source || 'epmc'])
        .map(s => srcNameMap[s] || s)
        .filter(s => s && s !== 'both' && s !== 'multi');
      const mergedSources = [...new Set([...existingSources, ...incomingSources])];
      existing.sources = mergedSources;
      if(mergedSources.length > 1 || existing.source !== p.source){
        existing.source = 'both';
        existing.badge = 'cross-verified';
        mergedCount++;
      }

      // Preserve the longest abstract available and structured sections
      const existingAbs = existing.abstract || '';
      const incomingAbs = p.abstract || '';
      if(incomingAbs.length > existingAbs.length){
        existing.abstract = incomingAbs;
      }
      if((!existing.structuredSections || !existing.structuredSections.length) && Array.isArray(p.structuredSections) && p.structuredSections.length){
        existing.structuredSections = p.structuredSections;
      }

      // Retain PMID, DOI, PMCID, and MEDLINE indexing status
      if(!existing.doi && normDoi) existing.doi = normDoi;
      if(!existing.pmid && normPmid) existing.pmid = normPmid;
      if(!existing.pmcid && p.pmcid) existing.pmcid = String(p.pmcid).trim();
      if(!existing.s2PaperId && p.s2PaperId) existing.s2PaperId = p.s2PaperId;
      if(!existing.s2Url && p.s2Url) existing.s2Url = p.s2Url;
      if(p.isMedline) existing.isMedline = true;
      if(p.medlineStatus === 'MEDLINE' || !existing.medlineStatus) {
        if (p.medlineStatus) existing.medlineStatus = p.medlineStatus;
      }
      if(p.isGuideline) existing.isGuideline = true;
      if(p.priorityDesign) existing.priorityDesign = true;
      if(!existing.guidelineCurrency && p.guidelineCurrency) existing.guidelineCurrency = p.guidelineCurrency;
      if(p.isRetracted) existing.isRetracted = true;
      if(!existing.updateStatus && p.updateStatus) existing.updateStatus = p.updateStatus;
      if(Array.isArray(p.updateNotices) && p.updateNotices.length){
        existing.updateNotices = [...(existing.updateNotices || []), ...p.updateNotices];
      }
      if(p._crUpdateChecked) existing._crUpdateChecked = true;

      const pmcId = existing.pmcid || p.pmcid;
      const pmcPdfUrl = pmcId ? `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${pmcId}&blobtype=pdf` : (existing.source === 'epmc' && existing.openAccessPdfUrl ? existing.openAccessPdfUrl : (p.source === 'epmc' && p.openAccessPdfUrl ? p.openAccessPdfUrl : ''));
      const s2PdfUrl = (p.source === 's2' && p.openAccessPdfUrl) ? p.openAccessPdfUrl : (existing.source === 's2' && existing.openAccessPdfUrl ? existing.openAccessPdfUrl : (existing.openAccessPdfUrl || p.openAccessPdfUrl || ''));

      existing.openAccessPdfUrl = pmcPdfUrl || s2PdfUrl || '';
      existing.isOpenAccess = Boolean(existing.isOpenAccess || p.isOpenAccess || (existing.source === 's2' && existing.openAccessPdfUrl));
      existing.hasPDF = Boolean(existing.hasPDF || p.hasPDF || Boolean(existing.openAccessPdfUrl));

      existing.citedBy = Math.max(existing.citedBy || 0, p.citedBy || 0);
      if((!existing.journal || existing.journal.length < 3) && p.journal) existing.journal = p.journal;
      if(!existing.journalAbbrev && p.journalAbbrev) {
        existing.journalAbbrev = p.journalAbbrev;
        existing.journalAbbr = p.journalAbbrev;
      }
      if(!existing.volume && p.volume) existing.volume = p.volume;
      if(!existing.issue && p.issue) existing.issue = p.issue;
      if(!existing.pages && p.pages) existing.pages = p.pages;
      if((!existing.authors || existing.authors === 'Unknown Authors') && p.authors && p.authors !== 'Unknown Authors') existing.authors = p.authors;
      if((!existing.pubTypes || !existing.pubTypes.length) && Array.isArray(p.pubTypes) && p.pubTypes.length){
        existing.pubTypes = [...p.pubTypes];
        existing.pubType = p.pubType || p.pubTypes.join(', ');
      }

      if(Array.isArray(p.meshTerms) && p.meshTerms.length){
        existing.meshTerms = [...new Set([...(existing.meshTerms || []), ...p.meshTerms])];
      }
      if(Array.isArray(p.keywords) && p.keywords.length){
        existing.keywords = [...new Set([...(existing.keywords || []), ...p.keywords])];
      }

      keys.forEach(k => seen.set(k, existing));
      if(existing.doi) seen.set('doi:' + normalizeDoi(existing.doi), existing);
      if(existing.pmid) seen.set('pmid:' + String(existing.pmid).trim(), existing);
      const exFp = canonicalTitleFingerprint(existing.title);
      if(exFp.length > 10) seen.set('title:' + exFp, existing);
    } else {
      p.doi = normDoi;
      p.pmid = normPmid;
      p.sources = incomingSources.length ? incomingSources : [srcNameMap[p.source] || 'Europe PMC'];
      keys.forEach(k => seen.set(k, p));
    }
  }

  const unique = [...new Set(seen.values())];
  return { unique, dupCount, mergedCount, retractedCount: retractedRecords.length, retractedRecords };
}

// ═══════════════════════════════════════════════════════════════
// FLEXIBLE RATIO ORCHESTRATION & DYNAMIC DEFICIT BALANCING
// ═══════════════════════════════════════════════════════════════
export function balanceAndCapRatio(uniquePapers, targetCount, selectedSources = STATE.selectedSources){
  const activeSources = (Array.isArray(selectedSources) && selectedSources.length > 0)
    ? selectedSources
    : (selectedSources === 'epmc' ? ['epmc'] : selectedSources === 's2' ? ['s2'] : selectedSources === 'pubmed' ? ['pubmed'] : ['pubmed', 'epmc']);

  if(uniquePapers.length <= targetCount){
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

  // Pool order: decisive designs (RCT / SR-MA / external validation) -> cross-engine matches ->
  // guidelines (capped, they are screened later) -> round-robin single-source records.
  const priorityPool = [];
  const guidelinePool = [];
  const multiPool = [];
  const singlePools = { pubmed: [], epmc: [], s2: [], crossref: [], openalex: [], scholar: [] };

  for(const p of uniquePapers){
    if(p.priorityDesign){
      priorityPool.push(p);
    } else if(p.isGuideline){
      guidelinePool.push(p);
    } else if((p.sources && p.sources.length > 1) || p.source === 'both' || p.source === 'multi'){
      multiPool.push(p);
    } else {
      const s = p.source || 'pubmed';
      if(singlePools[s]) singlePools[s].push(p);
      else multiPool.push(p);
    }
  }

  // Sort pools by citation count and publication year for highest evidentiary quality
  const ranker = (a, b) => (b.citedBy || 0) - (a.citedBy || 0) || (b.year || 0) - (a.year || 0);
  multiPool.sort(ranker);
  Object.values(singlePools).forEach(pool => pool.sort(ranker));

  const selected = [];
  // 1. Decisive study designs, capped at a third of the target so primary studies still fill the pool
  selected.push(...priorityPool.slice(0, Math.max(3, Math.ceil(targetCount / 3))));
  // 2. Cross-engine / multi-source consensus papers
  selected.push(...multiPool.slice(0, Math.max(0, targetCount - selected.length)));
  // 3. Guidelines, capped so off-topic guidance cannot crowd out studies before screening
  selected.push(...guidelinePool.slice(0, Math.max(0, Math.min(5, targetCount - selected.length))));

  let remaining = targetCount - selected.length;
  let deficitTransferred = 0;

  // 2. Round-robin balance among active single pools
  if(remaining > 0){
    const activeSingles = activeSources.filter(s => singlePools[s]);
    let added = true;
    while(selected.length < targetCount && added){
      added = false;
      for(const s of activeSingles){
        if(selected.length < targetCount && singlePools[s].length > 0){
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


