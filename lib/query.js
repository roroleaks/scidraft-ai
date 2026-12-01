/**
 * SciDraft AI — Structured QueryPlan & Multi-Database Query Renderer (lib/query.js)
 *
 * Zero-build UMD module: works via require('./lib/query.js') in Node.js
 * and <script src="lib/query.js"></script> in the browser (including file://).
 */

(function (root, factory) {
  let defaultData = null;
  if (typeof module === 'object' && module.exports) {
    defaultData = require('./synonym-packs.json');
    module.exports = factory(defaultData);
  } else {
    root.SciDraftQuery = factory(root.SCIDRAFT_SYNONYM_PACKS || null);
  }
}(typeof self !== 'undefined' ? self : this, function (injectedData) {
  'use strict';

  // Fallback embedded copy of lib/synonym-packs.json for zero-build file:// browser execution
  const DEFAULT_PACK_DATA = injectedData || {
    "version": "1.0.0",
    "scaffoldingPhrases": [
      "are current", "is current", "ready for", "ready to", "prepared for", "suitable for", "capable of",
      "the role of", "role of", "roles of", "the impact of", "impact of", "effect of", "effects of",
      "efficacy of", "effectiveness of", "utility of", "value of", "application of", "applications of",
      "clinical use of", "use of", "comparison of", "compared with", "compared to",
      "what is", "how do", "how does", "can current"
    ],
    "stopWords": [
      "a", "about", "above", "able", "after", "again", "against", "all", "also", "am", "an", "and", "any", "are", "aren", "arent",
      "as", "at", "be", "because", "been", "before", "being", "below", "between", "both", "but", "by", "can", "capable", "could",
      "current", "currently", "did", "do", "does", "doing", "down", "during", "each", "few", "for", "from", "further", "had", "has",
      "have", "having", "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into", "is", "isn", "isnt", "it",
      "its", "itself", "latest", "me", "model", "models", "modern", "more", "most", "my", "myself", "new", "no", "nor", "not",
      "novel", "of", "off", "on", "once", "only", "or", "other", "ought", "our", "ours", "out", "outcome", "outcomes", "over",
      "own", "present", "presently", "ready", "recent", "result", "results", "role", "roles", "same", "she", "should", "so",
      "some", "such", "suitable", "system", "systems", "than", "that", "the", "their", "theirs", "them", "themselves", "then",
      "there", "these", "they", "this", "those", "through", "to", "too", "tool", "tools", "under", "until", "up", "using", "very",
      "was", "wasn", "wasnt", "we", "were", "weren", "what", "when", "where", "which", "while", "who", "whom", "why", "will",
      "with", "won", "wont", "would", "you", "your", "study", "studies", "investigation", "approach", "approaches", "effect",
      "effects", "based", "toward", "towards", "among", "article", "paper", "analysis", "analyses", "impact", "efficacy",
      "method", "methods", "technique", "techniques", "strategy", "strategies", "review", "evidence", "data", "clinical"
    ],
    "packs": [
      {
        "id": "ai_ml",
        "label": "Artificial Intelligence & Machine Learning",
        "triggers": [
          "ai", "artificial intelligence", "machine learning", "ml", "deep learning", "dl",
          "neural network", "neural networks", "convolutional neural network", "transformer",
          "large language model", "llm", "random forest", "support vector machine"
        ],
        "terms": [
          "artificial intelligence", "machine learning", "deep learning", "neural network",
          "large language model", "large language models", "llm", "llms", "chatgpt", "gpt-4",
          "generative ai", "convolutional neural network", "random forest", "support vector machine",
          "artificial neural network", "artificial neural networks", "artificial networks", "neural networks", "deep neural network", "convolutional neural networks", "explainable artificial intelligence", "xai", "gradient boosting", "xgboost", "lightgbm", "computer vision", "federated learning", "supervised learning"
        ],
        "mesh": ["Artificial Intelligence", "Machine Learning", "Deep Learning"]
      },
      {
        "id": "reproductive_medicine",
        "label": "Reproductive Medicine & Assisted Reproduction",
        "triggers": [
          "ivf", "icsi", "art", "assisted reproduction", "assisted reproductive technology",
          "in vitro fertilization", "in vitro fertilisation", "embryo selection", "blastocyst",
          "time-lapse", "ovarian stimulation", "live birth", "clinical pregnancy", "infertility",
          "subfertility", "embryo", "oocyte", "implantation"
        ],
        "terms": [
          "IVF", "ICSI", "assisted reproductive technology", "assisted reproduction",
          "in vitro fertilization", "in vitro fertilisation", "ART", "embryo selection", "blastocyst",
          "time-lapse", "ovarian stimulation", "live birth", "clinical pregnancy", "infertility",
          "embryo", "embryos", "embryology", "oocyte", "oocytes", "subfertility", "implantation"
        ],
        "mesh": ["Reproductive Techniques, Assisted", "Fertilization in Vitro"]
      },
      {
        "id": "prediction",
        "label": "Prediction & Prognostic Modeling",
        "triggers": [
          "predict", "predicts", "predicted", "predicting", "prediction", "predictions",
          "predictive", "prognosis", "prognostic", "forecast", "forecasting",
          "risk prediction", "outcome prediction"
        ],
        "terms": ["predict*", "prediction", "predictions", "predictive", "prognosis", "prognostic", "forecast*"],
        "mesh": ["Prognosis"]
      },
      {
        "id": "oncology",
        "label": "Oncology & Cancer",
        "triggers": ["cancer", "carcinoma", "neoplasm", "neoplasms", "neoplastic", "tumor", "tumors", "tumour", "tumours", "malignancy", "malignancies", "malignant", "oncology", "oncological"],
        "terms": ["cancer", "carcinoma", "neoplasm", "tumor", "oncology"],
        "mesh": ["Neoplasms"]
      },
      {
        "id": "crispr",
        "label": "CRISPR & Gene Editing",
        "triggers": ["crispr", "cas9", "cas12", "crispr-cas", "gene editing", "genome editing", "base editing", "prime editing"],
        "terms": ["CRISPR", "Cas9", "gene editing", "genome editing"],
        "mesh": ["CRISPR-Cas Systems", "Gene Editing"]
      },
      {
        "id": "mrna_vaccine",
        "label": "mRNA & Vaccines",
        "triggers": ["mrna", "messenger rna", "vaccine", "vaccines", "vaccination", "immunization", "immunogenicity", "lipid nanoparticle", "lnp", "booster"],
        "terms": ["mRNA", "vaccine", "vaccination", "immunogenicity", "immunization"],
        "mesh": ["mRNA Vaccines", "Vaccines"]
      },
      {
        "id": "neurodegeneration",
        "label": "Neurodegeneration & Alzheimer's",
        "triggers": ["alzheimer", "alzheimers", "tau", "amyloid", "dementia", "neurodegeneration", "neurodegenerative", "parkinson", "alpha-synuclein"],
        "terms": ["Alzheimer", "amyloid", "tau", "dementia", "neurodegeneration", "Parkinson"],
        "mesh": ["Alzheimer Disease", "Neurodegenerative Diseases"]
      },
      {
        "id": "amr",
        "label": "Antimicrobial Resistance & Pathogens",
        "triggers": ["antibiotic", "antimicrobial", "resistance", "resistant", "multidrug-resistant", "mdr", "eskape", "amr", "pathogen", "pathogens"],
        "terms": ["antibiotic resistance", "antimicrobial resistance", "multidrug-resistant", "ESKAPE", "pathogen"],
        "mesh": ["Drug Resistance, Microbial"]
      },
      {
        "id": "diabetes",
        "label": "Diabetes & Glycemic Control",
        "triggers": ["diabetes", "diabetic", "glycemic", "glycaemic", "hyperglycemia", "insulin", "t2d", "t1d", "hba1c", "gestational diabetes"],
        "terms": ["diabetes", "glycemic", "insulin", "hyperglycemia"],
        "mesh": ["Diabetes Mellitus"]
      },
      {
        "id": "cardiovascular",
        "label": "Cardiovascular & Stroke",
        "triggers": ["cardiovascular", "cardiac", "heart disease", "heart failure", "myocardial", "myocarditis", "atherosclerosis", "coronary", "hypertension", "stroke", "cerebrovascular"],
        "terms": ["cardiovascular", "cardiac", "myocardial", "hypertension", "stroke"],
        "mesh": ["Cardiovascular Diseases"]
      },
      {
        "id": "microbiome",
        "label": "Microbiome & Gut",
        "triggers": ["microbiome", "microbiota", "gut flora", "intestinal flora", "dysbiosis", "gut-brain"],
        "terms": ["microbiome", "microbiota", "gut microbiota", "dysbiosis"],
        "mesh": ["Microbiota", "Gastrointestinal Microbiome"]
      },
      {
        "id": "mental_health",
        "label": "Psychiatry & Depression",
        "triggers": ["depression", "depressive", "mdd", "major depressive disorder", "antidepressant", "psychiatric", "neuropsychiatric"],
        "terms": ["depression", "major depressive disorder", "depressive", "antidepressant"],
        "mesh": ["Depressive Disorder, Major"]
      },
      {
        "id": "immunotherapy",
        "label": "Immunotherapy & Checkpoint Inhibitors",
        "triggers": ["immunotherapy", "immune checkpoint", "checkpoint inhibitor", "pd-1", "pd-l1", "car-t", "chimeric antigen receptor"],
        "terms": ["immunotherapy", "immune checkpoint", "PD-1", "PD-L1", "CAR-T"],
        "mesh": ["Immunotherapy"]
      },
      {
        "id": "pregnancy_obstetrics",
        "label": "Pregnancy & Obstetrics",
        "triggers": ["pregnancy", "gestation", "gestational", "prenatal", "antenatal", "maternal", "obstetric", "perinatal", "preeclampsia", "preterm birth"],
        "terms": ["pregnancy", "gestational", "prenatal", "maternal", "obstetric"],
        "mesh": ["Pregnancy"]
      },
      {
        "id": "covid",
        "label": "COVID-19 & SARS-CoV-2",
        "triggers": ["covid", "covid-19", "sars-cov-2", "coronavirus", "long covid"],
        "terms": ["COVID-19", "SARS-CoV-2", "coronavirus"],
        "mesh": ["COVID-19", "SARS-CoV-2"]
      },
      {
        "id": "renal_hepatic",
        "label": "Renal & Hepatic Disease",
        "triggers": ["kidney", "renal", "nephrology", "chronic kidney disease", "ckd", "dialysis", "liver", "hepatic", "hepatitis", "cirrhosis", "nafld", "mash"],
        "terms": ["kidney", "renal", "chronic kidney disease", "hepatic", "liver"],
        "mesh": ["Kidney Diseases", "Liver Diseases"]
      },
      {
        "id": "genomics",
        "label": "Genomics & Sequencing",
        "triggers": ["genomics", "genetic", "genomic", "genome", "variant", "mutation", "transcriptomics", "sequencing"],
        "terms": ["genomics", "genomic", "genome", "sequencing", "transcriptomics"],
        "mesh": ["Genomics"]
      },
      {
        "id": "drug_discovery",
        "label": "Drug Discovery & Molecular Targets",
        "triggers": ["drug discovery", "virtual screening", "molecular docking", "lead compound", "pharmacophore", "drug design"],
        "terms": ["drug discovery", "virtual screening", "molecular docking", "drug design"],
        "mesh": ["Drug Discovery"]
      },
      {
        "id": "inflammation",
        "label": "Inflammation & Cytokines",
        "triggers": ["inflammation", "inflammatory", "proinflammatory", "cytokine", "interleukin", "nf-kb"],
        "terms": ["inflammation", "inflammatory", "cytokine", "interleukin"],
        "mesh": ["Inflammation"]
      }
    ]
  };

  let activePackData = DEFAULT_PACK_DATA;

  function setSynonymPackData(data) {
    if (data && Array.isArray(data.packs)) {
      activePackData = data;
    }
  }

  function getSynonymPackData() {
    return activePackData;
  }

  function normalizeForMatch(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/[^a-z0-9\s\-/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripScaffolding(topic) {
    let s = normalizeForMatch(topic);
    const phrases = (activePackData.scaffoldingPhrases || []).slice().sort((a, b) => b.length - a.length);
    for (const p of phrases) {
      const escP = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`\\b${escP}\\b`, 'gi'), ' ');
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  function isStudyTypeConcept(c) {
    return Boolean(c && /prediction|prognos|outcome/i.test(String(c.id || '')));
  }

  // Concepts that are ANDed into boolean database queries (optional ones are excluded).
  function booleanConcepts(plan) {
    const all = (plan && Array.isArray(plan.concepts)) ? plan.concepts : [];
    const required = all.filter(c => !c.optional);
    return required.length ? required : all;
  }

  // Concepts a record must match to pass screening.
  function screeningConcepts(plan) {
    return booleanConcepts(plan).filter(c => !c.screenOptional);
  }

  /**
   * Turns a natural-language research topic into 1–4 structured concept blocks
   * (targeting 2–4 blocks for multi-concept queries).
   */
  function buildQueryPlan(topic, options = {}) {
    const rawTopic = String(topic || '').trim();
    const stopSet = new Set((activePackData.stopWords || []).map(w => w.toLowerCase()));
    const packs = activePackData.packs || [];
    const maxConcepts = options.maxConcepts || 4;

    const cleanFull = normalizeForMatch(rawTopic);
    const matchedBlocks = [];
    const consumedRanges = [];

    // 1. Match multi-word & single-word triggers against synonym packs (longest trigger first)
    const triggerIndex = [];
    packs.forEach(pack => {
      (pack.triggers || []).forEach(trig => {
        triggerIndex.push({ pack, trig: normalizeForMatch(trig) });
      });
    });
    triggerIndex.sort((a, b) => b.trig.length - a.trig.length);

    let working = ` ${cleanFull} `;
    const matchedPackIds = new Set();

    for (const { pack, trig } of triggerIndex) {
      if (!trig) continue;
      const escTrig = trig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[\\s/])${escTrig}(?=$|[\\s/])`, 'i');
      if (re.test(working)) {
        const hasTrigCovered = (termsList, tr) => {
          const tl = String(tr || '').toLowerCase();
          return termsList.some(existing => {
            const el = String(existing || '').toLowerCase();
            return el === tl || (el.endsWith('*') && tl.startsWith(el.slice(0, -1)));
          });
        };
        if (!matchedPackIds.has(pack.id)) {
          matchedPackIds.add(pack.id);
          const baseTerms = Array.from(new Set(pack.terms || [trig]));
          if (!hasTrigCovered(baseTerms, trig)) {
            baseTerms.unshift(trig);
          }
          matchedBlocks.push({
            id: pack.id,
            label: pack.label,
            matchedTrigger: trig,
            terms: baseTerms,
            mesh: Array.from(new Set(pack.mesh || [])),
            fromPack: true
          });
        } else {
          const existingBlock = matchedBlocks.find(b => b.id === pack.id);
          if (existingBlock && !hasTrigCovered(existingBlock.terms, trig)) {
            existingBlock.terms.unshift(trig);
          }
        }
        // Remove matched trigger tokens so they don't spawn duplicate fallback blocks
        working = working.replace(new RegExp(`(?:^|[\\s/])${escTrig}(?=$|[\\s/])`, 'gi'), ' ');
      }
    }

    // 2. Strip question scaffolding & stop words from remaining unconsumed tokens
    let remaining = stripScaffolding(working);
    const leftoverTokens = remaining
      .split(/[\s/]+/)
      .map(t => t.replace(/^[-']+|[-']+$/g, '').trim())
      .filter(t => t.length >= 2 && !stopSet.has(t));

    // Group remaining tokens into additional concept blocks up to maxConcepts (4)
    const seenTokens = new Set();
    for (const tok of leftoverTokens) {
      if (matchedBlocks.length >= maxConcepts) break;
      if (seenTokens.has(tok)) continue;
      seenTokens.add(tok);
      matchedBlocks.push({
        id: `term_${tok}`,
        label: tok,
        matchedTrigger: tok,
        terms: [tok],
        mesh: [],
        fromPack: false
      });
    }

    const concepts = matchedBlocks.slice(0, maxConcepts);

    // Concept roles. With at least two domain (synonym-pack) concepts:
    //  - free-text leftovers (e.g. "decision-making") are optional: used for ranking only,
    //    never ANDed into database queries or required by screening;
    //  - study-type qualifiers (prediction / prognosis / outcome) stay in the query for
    //    precision but are not mandatory when screening individual records.
    const domainConcepts = concepts.filter(c => c.fromPack && !isStudyTypeConcept(c));
    if (domainConcepts.length >= 2) {
      concepts.forEach(c => {
        if (!c.fromPack) c.optional = true;
        else if (isStudyTypeConcept(c)) c.screenOptional = true;
      });
    }

    return {
      rawTopic,
      concepts,
      filters: normalizeFilters(options.filters)
    };
  }

  function normalizeFilters(filters = {}) {
    const f = filters || {};
    const validPubTypes = new Set(['rct', 'sr_ma', 'guideline', 'cohort', 'diag_prog']);
    const pubTypes = Array.isArray(f.pubTypes)
      ? Array.from(new Set(f.pubTypes.filter(x => validPubTypes.has(x))))
      : [];
    return {
      pubTypes,
      humanOnly: Boolean(f.humanOnly),
      medlineOnly: Boolean(f.medlineOnly),
      includeProceedings: Boolean(f.includeProceedings),
      yearRange: f.yearRange || 99
    };
  }

  // Filter out overly broad 3-letter ambiguous acronyms like bare "ART" unless it was the user's literal trigger
  function selectSafeBooleanTerms(concept, maxTerms = 7) {
    const rawTerms = Array.isArray(concept.terms) ? concept.terms : [];
    const safe = rawTerms.filter(t => {
      if (t === 'ART' && concept.matchedTrigger !== 'art') return false;
      return true;
    });
    const list = safe.length > 0 ? safe : rawTerms;
    return list.slice(0, maxTerms);
  }

  function formatLuceneTerm(field, term) {
    const t = String(term || '').trim();
    if (!t) return '';
    if (t.endsWith('*') && !/\s/.test(t)) {
      return `${field}:${t}`;
    }
    if (/[\s-]/.test(t)) {
      return `${field}:"${t.replace(/"/g, '')}"`;
    }
    return `${field}:${t}`;
  }

  function formatPlainTerm(term, stripWildcard = false) {
    let t = String(term || '').trim();
    if (!t) return '';
    if (stripWildcard) t = t.replace(/\*+$/g, '');
    if (/[\s-]/.test(t)) return `"${t.replace(/"/g, '')}"`;
    return t;
  }

  function renderPubMedQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const blocks = booleanConcepts(plan).map(c => {
      const terms = selectSafeBooleanTerms(c, 8).map(t => {
        const clean = t.trim();
        if (clean.endsWith('*') && !/\s/.test(clean)) return `${clean}[tiab]`;
        return /[\s-]/.test(clean) ? `"${clean.replace(/"/g, '')}"[tiab]` : `${clean}[tiab]`;
      });
      const mesh = (c.mesh || []).slice(0, 3).map(m => `"${m.replace(/"/g, '')}"[MeSH]`);
      const combined = [...terms, ...mesh].filter(Boolean);
      return combined.length > 1 ? `(${combined.join(' OR ')})` : combined[0];
    }).filter(Boolean);

    if (!blocks.length) return plan.rawTopic || '';
    const clauses = [...blocks];

    if (filters.humanOnly) {
      clauses.push('"humans"[MeSH Terms]');
    }
    if (filters.medlineOnly) {
      clauses.push('medline[sb]');
    }
    if (filters.pubTypes.length > 0) {
      const map = {
        rct: '"Randomized Controlled Trial"[pt]',
        sr_ma: '("Systematic Review"[pt] OR "Meta-Analysis"[pt])',
        guideline: '"Practice Guideline"[pt]',
        cohort: '"Cohort Studies"[MeSH Terms]',
        diag_prog: '("diagnosis"[sh] OR "prognosis"[MeSH Terms])'
      };
      const ptClauses = filters.pubTypes.map(pt => map[pt]).filter(Boolean);
      if (ptClauses.length) {
        clauses.push(ptClauses.length > 1 ? `(${ptClauses.join(' OR ')})` : ptClauses[0]);
      }
    }

    return clauses.join(' AND ');
  }

  function renderEuropePMCQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const blocks = booleanConcepts(plan).map(c => {
      const terms = selectSafeBooleanTerms(c, 8).map(t => formatLuceneTerm('TITLE_ABS', t));
      const mesh = (c.mesh || []).slice(0, 3).map(m => `MESH:"${m.replace(/"/g, '')}"`);
      const combined = [...terms, ...mesh].filter(Boolean);
      return combined.length > 1 ? `(${combined.join(' OR ')})` : combined[0];
    }).filter(Boolean);

    if (!blocks.length) return plan.rawTopic || '';
    const clauses = [...blocks];

    if (filters.humanOnly) {
      clauses.push('(MESH:"Humans" OR TITLE_ABS:human OR TITLE_ABS:patients)');
    }
    if (filters.pubTypes.length > 0) {
      const map = {
        rct: '(PUB_TYPE:"Randomized Controlled Trial" OR TITLE_ABS:"randomized controlled")',
        sr_ma: '(PUB_TYPE:"Systematic Review" OR PUB_TYPE:"Meta-Analysis" OR TITLE_ABS:"systematic review" OR TITLE_ABS:"meta-analysis")',
        guideline: '(PUB_TYPE:"Practice Guideline" OR PUB_TYPE:"Guideline" OR TITLE_ABS:guideline)',
        cohort: '(TITLE_ABS:"cohort study" OR TITLE_ABS:"prospective cohort" OR TITLE_ABS:"retrospective cohort")',
        diag_prog: '(TITLE_ABS:"diagnostic" OR TITLE_ABS:"prognostic" OR TITLE_ABS:"ROC curve" OR TITLE_ABS:"AUC")'
      };
      const ptClauses = filters.pubTypes.map(pt => map[pt]).filter(Boolean);
      if (ptClauses.length) {
        clauses.push(ptClauses.length > 1 ? `(${ptClauses.join(' OR ')})` : ptClauses[0]);
      }
    }
    if (filters.yearRange && filters.yearRange < 99) {
      const currentYear = new Date().getFullYear();
      const fromYear = currentYear - filters.yearRange;
      clauses.push(`(FIRST_PDATE:[${fromYear}-01-01 TO ${currentYear}-12-31])`);
    }

    return clauses.join(' AND ');
  }

  function renderOpenAlexQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const blocks = booleanConcepts(plan).map(c => {
      const terms = selectSafeBooleanTerms(c, 5)
        .map(t => formatPlainTerm(t, true))
        .filter(Boolean);
      const unique = Array.from(new Set(terms));
      return unique.length > 1 ? `(${unique.join(' OR ')})` : unique[0];
    }).filter(Boolean);

    if (!blocks.length) {
      return { search: plan.rawTopic || '', filter: 'title_and_abstract.search:' + (plan.rawTopic || '') };
    }

    const clauses = [...blocks];
    if (filters.humanOnly) {
      clauses.push('(human OR patients)');
    }
    if (filters.pubTypes.length > 0) {
      const map = {
        rct: '("randomized controlled trial" OR RCT)',
        sr_ma: '("systematic review" OR "meta-analysis")',
        guideline: 'guideline',
        cohort: 'cohort',
        diag_prog: '(diagnostic OR prognostic)'
      };
      const ptClauses = filters.pubTypes.map(pt => map[pt]).filter(Boolean);
      if (ptClauses.length) {
        clauses.push(ptClauses.length > 1 ? `(${ptClauses.join(' OR ')})` : ptClauses[0]);
      }
    }

    const booleanSearch = clauses.join(' AND ');
    const filterParts = [`title_and_abstract.search:${booleanSearch}`];
    if (filters.yearRange && filters.yearRange < 99) {
      const fromYear = new Date().getFullYear() - filters.yearRange;
      filterParts.push(`from_publication_date:${fromYear}-01-01`);
    }

    return {
      search: booleanSearch,
      filter: filterParts.join(',')
    };
  }

  function renderCrossrefQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const coreTerms = [];
    booleanConcepts(plan).forEach(c => {
      const picked = selectSafeBooleanTerms(c, 3).map(t => t.replace(/\*+$/g, '').trim()).filter(Boolean);
      coreTerms.push(...picked);
    });
    if (filters.humanOnly) coreTerms.push('human');
    if (filters.pubTypes.length > 0) {
      const map = {
        rct: 'randomized controlled trial',
        sr_ma: 'systematic review meta-analysis',
        guideline: 'clinical guideline',
        cohort: 'cohort study',
        diag_prog: 'diagnostic prognostic'
      };
      filters.pubTypes.forEach(pt => { if (map[pt]) coreTerms.push(map[pt]); });
    }
    const unique = Array.from(new Set(coreTerms));
    const crFilterParts = ['type:journal-article'];
    if (filters.includeProceedings) crFilterParts.push('type:proceedings-article');
    if (filters.yearRange && filters.yearRange < 99) {
      const fromYear = new Date().getFullYear() - filters.yearRange;
      crFilterParts.push(`from-pub-date:${fromYear}-01-01`);
    }
    return {
      bibliographic: unique.length ? unique.join(' ') : (plan.rawTopic || ''),
      filter: crFilterParts.join(',')
    };
  }

  function renderScholarQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const blocks = booleanConcepts(plan).map(c => {
      const terms = selectSafeBooleanTerms(c, 6).map(t => formatPlainTerm(t, true)).filter(Boolean);
      const unique = Array.from(new Set(terms));
      return unique.length > 1 ? `(${unique.join(' OR ')})` : unique[0];
    }).filter(Boolean);

    if (!blocks.length) return plan.rawTopic || '';
    const clauses = [...blocks];
    if (filters.humanOnly) {
      clauses.push('(human OR patients)');
    }
    if (filters.pubTypes.length > 0) {
      const map = {
        rct: '("randomized controlled trial" OR RCT)',
        sr_ma: '("systematic review" OR "meta-analysis")',
        guideline: 'guideline',
        cohort: '"cohort study"',
        diag_prog: '(diagnostic OR prognostic)'
      };
      const ptClauses = filters.pubTypes.map(pt => map[pt]).filter(Boolean);
      if (ptClauses.length) {
        clauses.push(ptClauses.length > 1 ? `(${ptClauses.join(' OR ')})` : ptClauses[0]);
      }
    }
    return clauses.join(' AND ');
  }

  function renderSemanticScholarQuery(plan, overrideFilters) {
    const filters = overrideFilters ? normalizeFilters(overrideFilters) : (plan.filters || normalizeFilters());
    const core = booleanConcepts(plan).map(c => {
      const safe = selectSafeBooleanTerms(c, 2).map(t => t.replace(/\*+$/g, ''));
      return safe[0] || c.matchedTrigger || '';
    }).filter(Boolean);
    if (filters.humanOnly) core.push('human');
    return core.length ? core.join(' ') : (plan.rawTopic || '');
  }

  function renderQueryForDatabase(plan, db, overrideFilters) {
    switch (String(db || '').toLowerCase()) {
      case 'pubmed':
        return renderPubMedQuery(plan, overrideFilters);
      case 'epmc':
      case 'europepmc':
        return renderEuropePMCQuery(plan, overrideFilters);
      case 'openalex':
        return renderOpenAlexQuery(plan, overrideFilters);
      case 'crossref':
        return renderCrossrefQuery(plan, overrideFilters);
      case 'scholar':
      case 'google_scholar':
        return renderScholarQuery(plan, overrideFilters);
      case 's2':
      case 'semanticscholar':
        return renderSemanticScholarQuery(plan, overrideFilters);
      default:
        return renderScholarQuery(plan, overrideFilters);
    }
  }

  function renderAllQueries(plan, overrideFilters) {
    return {
      epmc: renderEuropePMCQuery(plan, overrideFilters),
      pubmed: renderPubMedQuery(plan, overrideFilters),
      openalex: renderOpenAlexQuery(plan, overrideFilters),
      crossref: renderCrossrefQuery(plan, overrideFilters),
      scholar: renderScholarQuery(plan, overrideFilters),
      s2: renderSemanticScholarQuery(plan, overrideFilters)
    };
  }

  /**
   * Formats a copyable "Search Strategy" narrative block for Methods sections.
   */
  function formatSearchStrategyText(plan, overrideFilters) {
    if (!plan || !plan.concepts || !plan.concepts.length) return '';
    const queries = renderAllQueries(plan, overrideFilters);
    const conceptSummary = plan.concepts
      .map((c, idx) => `Concept ${idx + 1} (${c.label})${c.optional ? ' [optional – ranking only]' : (c.screenOptional ? ' [query only – not required in screening]' : '')}: ${c.terms.join(', ')}${c.mesh.length ? ` [MeSH: ${c.mesh.join('; ')}]` : ''}`)
      .join('\n');
    return [
      `Topic: ${plan.rawTopic}`,
      `Concept Blocks (${plan.concepts.length}):`,
      conceptSummary,
      '',
      `PubMed Query:\n${queries.pubmed}`,
      '',
      `Europe PMC Query:\n${queries.epmc}`,
      '',
      `OpenAlex Filter:\n${queries.openalex.filter}`,
      '',
      `Crossref Bibliographic Query:\n${queries.crossref.bibliographic}`,
      '',
      `Google Scholar Boolean:\n${queries.scholar}`
    ].join('\n');
  }

  return {
    DEFAULT_PACK_DATA,
    setSynonymPackData,
    getSynonymPackData,
    normalizeForMatch,
    stripScaffolding,
    buildQueryPlan,
    booleanConcepts,
    screeningConcepts,
    isStudyTypeConcept,
    normalizeFilters,
    renderPubMedQuery,
    renderEuropePMCQuery,
    renderOpenAlexQuery,
    renderCrossrefQuery,
    renderScholarQuery,
    renderSemanticScholarQuery,
    renderQueryForDatabase,
    renderAllQueries,
    formatSearchStrategyText
  };
}));
