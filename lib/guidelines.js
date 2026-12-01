(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    let defaultData = null;
    try {
      defaultData = require('./guideline_bodies.json');
    } catch (_) {}
    module.exports = factory(defaultData);
  } else {
    root.SciDraftGuidelines = factory(null);
  }
}(typeof self !== 'undefined' ? self : this, function (loadedJsonData) {
  'use strict';

  // Fallback embedded registry so file:// direct opening without a server works cleanly
  const FALLBACK_REGISTRY = {
    version: '1.0.0',
    specialties: [
      {
        id: 'reproductive_medicine',
        label: 'Reproductive Medicine & Fertility',
        packIds: ['reproductive_medicine', 'pregnancy_obstetrics'],
        keywords: [
          'ivf', 'icsi', 'assisted reproduction', 'assisted reproductive technology',
          'in vitro fertilization', 'in vitro fertilisation', 'infertility', 'subfertility',
          'embryo', 'blastocyst', 'oocyte', 'ovarian stimulation', 'live birth',
          'clinical pregnancy', 'reproductive'
        ],
        bodies: [
          { id: 'eshre', name: 'ESHRE', fullName: 'European Society of Human Reproduction and Embryology', url: 'https://www.eshre.eu/Guidelines-and-Legal', searchUrlTemplate: 'https://www.eshre.eu/Search?q={query}' },
          { id: 'asrm', name: 'ASRM', fullName: 'American Society for Reproductive Medicine', url: 'https://www.asrm.org/practice-guidance/practice-committee-documents/', searchUrlTemplate: 'https://www.asrm.org/search/?q={query}' },
          { id: 'acog', name: 'ACOG', fullName: 'American College of Obstetricians and Gynecologists', url: 'https://www.acog.org/clinical/clinical-guidance', searchUrlTemplate: 'https://www.acog.org/search#q={query}' },
          { id: 'rcog', name: 'RCOG', fullName: 'Royal College of Obstetricians and Gynaecologists', url: 'https://www.rcog.org.uk/guidance/', searchUrlTemplate: 'https://www.rcog.org.uk/search/?q={query}' },
          { id: 'figo', name: 'FIGO', fullName: 'International Federation of Gynecology and Obstetrics', url: 'https://www.figo.org/resources', searchUrlTemplate: 'https://www.figo.org/search?keys={query}' },
          { id: 'nice', name: 'NICE (CG156 / NG)', fullName: 'National Institute for Health and Care Excellence — Fertility Guidelines', url: 'https://www.nice.org.uk/guidance/cg156', searchUrlTemplate: 'https://www.nice.org.uk/search?q={query}' },
          { id: 'hfea', name: 'HFEA', fullName: 'Human Fertilisation and Embryology Authority', url: 'https://www.hfea.gov.uk/about-us/our-campaign-work-and-guidance/', searchUrlTemplate: 'https://www.hfea.gov.uk/search/?q={query}' },
          { id: 'who_infertility', name: 'WHO (Infertility Guideline)', fullName: 'World Health Organization — Infertility Guidelines', url: 'https://www.who.int/health-topics/infertility', searchUrlTemplate: 'https://www.who.int/home/search-results?query={query}' },
          { id: 'isar', name: 'ISAR', fullName: 'Indian Society for Assisted Reproduction', url: 'https://www.isarindia.net/', searchUrlTemplate: 'https://www.isarindia.net/?s={query}' },
          { id: 'mefs', name: 'Middle East Fertility Society (MEFS)', fullName: 'Middle East Fertility Society', url: 'https://mefs.org/', searchUrlTemplate: 'https://mefs.org/?s={query}' }
        ]
      },
      {
        id: 'ai_reporting',
        label: 'AI & Prediction-Model Reporting Standards',
        packIds: ['ai_ml', 'prediction'],
        keywords: [
          'artificial intelligence', 'machine learning', 'deep learning', 'neural network',
          'prediction model', 'predictive model', 'clinical decision support',
          'llm', 'large language model', 'algorithm', 'radiomics'
        ],
        bodies: [
          { id: 'tripod_ai', name: 'TRIPOD+AI', fullName: 'Transparent Reporting of a multivariable prediction model for Individual Prognosis Or Diagnosis + AI', url: 'https://www.tripod-statement.org/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=%22TRIPOD%2BAI%22+OR+TRIPOD+{query}' },
          { id: 'probast_ai', name: 'PROBAST(+AI)', fullName: 'Prediction model Risk Of Bias ASsessment Tool', url: 'https://www.probast.org/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=PROBAST+{query}' },
          { id: 'consort_ai', name: 'CONSORT-AI', fullName: 'Consolidated Standards of Reporting Trials – Artificial Intelligence', url: 'https://www.equator-network.org/reporting-guidelines/consort-ai/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=%22CONSORT-AI%22+{query}' },
          { id: 'spirit_ai', name: 'SPIRIT-AI', fullName: 'Standard Protocol Items: Recommendations for Interventional Trials – AI', url: 'https://www.equator-network.org/reporting-guidelines/spirit-ai/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=%22SPIRIT-AI%22+{query}' },
          { id: 'decide_ai', name: 'DECIDE-AI', fullName: 'Developmental and Exploratory Clinical Investigations of DEcision support systems driven by AI', url: 'https://www.equator-network.org/reporting-guidelines/decide-ai/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=%22DECIDE-AI%22+{query}' },
          { id: 'stard_ai', name: 'STARD-AI', fullName: 'Standards for Reporting of Diagnostic Accuracy Studies – AI', url: 'https://www.equator-network.org/reporting-guidelines/stard-ai/', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=%22STARD-AI%22+{query}' },
          { id: 'claim', name: 'CLAIM', fullName: 'Checklist for Artificial Intelligence in Medical Imaging', url: 'https://pubs.rsna.org/page/ai/claim', searchUrlTemplate: 'https://pubmed.ncbi.nlm.nih.gov/?term=CLAIM+checklist+{query}' },
          { id: 'who_ai_ethics', name: 'WHO Guidance on AI Ethics & Governance in Health', fullName: 'World Health Organization Ethics and Governance of Artificial Intelligence for Health', url: 'https://www.who.int/publications/i/item/9789240029200', searchUrlTemplate: 'https://www.who.int/home/search-results?query=artificial+intelligence+{query}' }
        ]
      },
      {
        id: 'general',
        label: 'General Research & Reporting Standards',
        alwaysInclude: true,
        packIds: [],
        keywords: [],
        bodies: [
          { id: 'icmje', name: 'ICMJE Recommendations', fullName: 'International Committee of Medical Journal Editors', url: 'https://www.icmje.org/recommendations/', searchUrlTemplate: 'https://www.icmje.org/?s={query}' },
          { id: 'equator', name: 'EQUATOR Network', fullName: 'Enhancing the QUAlity and Transparency Of health Research', url: 'https://www.equator-network.org/', searchUrlTemplate: 'https://www.equator-network.org/?s={query}' }
        ]
      }
    ]
  };

  let registryData = (loadedJsonData && Array.isArray(loadedJsonData.specialties))
    ? loadedJsonData
    : FALLBACK_REGISTRY;

  function setRegistryData(data) {
    if (data && Array.isArray(data.specialties)) {
      registryData = data;
    }
  }

  function getRegistryData() {
    return registryData;
  }

  function detectSpecialties(queryPlan, topic = '') {
    const concepts = Array.isArray(queryPlan?.concepts) ? queryPlan.concepts : [];
    const packIds = new Set(concepts.map(c => c.id).filter(Boolean));
    const haystack = [
      topic,
      queryPlan?.rawTopic || '',
      ...concepts.map(c => `${c.label || ''} ${c.matchedTrigger || ''} ${(c.terms || []).join(' ')} ${(c.mesh || []).join(' ')}`)
    ].join(' ').toLowerCase();

    const matched = [];
    for (const spec of (registryData.specialties || [])) {
      if (spec.alwaysInclude) {
        matched.push(spec);
        continue;
      }
      const packHit = (spec.packIds || []).some(pid => packIds.has(pid));
      const kwHit = (spec.keywords || []).some(kw => {
        const escaped = String(kw).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack);
      });
      if (packHit || kwHit) matched.push(spec);
    }
    return matched;
  }

  function getMatchingGuidelineBodies(queryPlan, topic = '') {
    const matchedSpecs = detectSpecialties(queryPlan, topic);
    const searchQuery = (topic || queryPlan?.rawTopic || '').trim();
    const encodedQ = encodeURIComponent(searchQuery);

    return matchedSpecs.map(spec => ({
      id: spec.id,
      label: spec.label,
      bodies: (spec.bodies || []).map(b => ({
        ...b,
        specialty: spec.id,
        specialtyLabel: spec.label,
        searchUrl: b.searchUrlTemplate ? b.searchUrlTemplate.replace('{query}', encodedQ) : b.url
      }))
    }));
  }

  function buildPubMedGuidelineQuery(corePlanQuery) {
    const q = String(corePlanQuery || '').trim();
    const ptFilter = '(guideline[pt] OR practice guideline[pt] OR consensus development conference[pt] OR "position statement"[ti] OR "good practice recommendations"[ti] OR ("ESHRE"[tiab] AND ("good practice"[tiab] OR "add-ons"[tiab] OR guideline[tiab])) OR ("HFEA"[tiab] AND ("add-ons"[tiab] OR "traffic light"[tiab] OR rating*[tiab])))';
    return q ? `(${q}) AND ${ptFilter}` : ptFilter;
  }

  function buildEpmcGuidelineQuery(corePlanQuery) {
    const q = String(corePlanQuery || '').trim();
    const ptFilter = '(PUB_TYPE:"guideline" OR PUB_TYPE:"practice guideline" OR TITLE:"good practice recommendations" OR (TITLE_ABS:ESHRE AND (TITLE_ABS:"add-ons" OR TITLE_ABS:"good practice")) OR (TITLE_ABS:HFEA AND TITLE_ABS:"add-ons"))';
    return q ? `(${q}) AND ${ptFilter}` : ptFilter;
  }

  function checkGuidelineCurrency(paper, currentYear = new Date().getFullYear()) {
    if (!paper) {
      return { isCurrent: false, isOutdated: false, isSuperseded: false, status: 'Unknown currency', ageYears: null };
    }
    const year = parseInt(paper.year, 10);
    const ageYears = Number.isFinite(year) ? (currentYear - year) : null;
    const isOutdated = ageYears !== null && ageYears > 5;

    const text = `${paper.title || ''} ${paper.abstract || ''} ${paper.updateStatus || ''}`;
    const hasSupersededText = /\b(superseded|replaced by|no longer current|archived guideline|obsolete|updated guideline available|withdrawn guideline)\b/i.test(text);
    const hasUpdateNotice = Array.isArray(paper.updateNotices) && paper.updateNotices.some(n =>
      /new_version|supersed|retract|withdraw|updated-by/i.test(String(n?.type || '') + ' ' + String(n?.label || ''))
    );
    const hasErratumOrSupersede = /supersed|retract|updated/i.test(String(paper.updateStatus || ''));
    const isSuperseded = Boolean(paper.isSuperseded || hasSupersededText || hasUpdateNotice || hasErratumOrSupersede);

    if (isSuperseded) {
      return { isCurrent: false, isOutdated, isSuperseded: true, status: 'Superseded', ageYears };
    }
    if (isOutdated) {
      return { isCurrent: false, isOutdated: true, isSuperseded: false, status: `Outdated (>5 years · ${year})`, ageYears };
    }
    return { isCurrent: true, isOutdated: false, isSuperseded: false, status: year ? `Current (${year})` : 'Current', ageYears };
  }

  return {
    FALLBACK_REGISTRY,
    setRegistryData,
    getRegistryData,
    detectSpecialties,
    getMatchingGuidelineBodies,
    buildPubMedGuidelineQuery,
    buildEpmcGuidelineQuery,
    checkGuidelineCurrency
  };
}));
