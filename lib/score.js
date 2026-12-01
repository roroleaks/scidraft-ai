// Concept-gated relevance scoring & OCEBM 2011 study-design classification
import { cleanHtmlText, decodeHtmlEntities } from './parse/text.js';

export function stripNegatedDesignPhrases(str){
  return String(str || '').replace(
    /\b(?:not|no|never|neither|without)\s+(?:a|an|being|the)?\s*(?:systematic review|meta-analysis|meta-analytic|metaanalysis|randomized controlled trial|randomised controlled trial|randomized trial|\brct\b)\b/gi,
    ' '
  );
}

export function extractAbstractMethodsText(paper){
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
  const sentences = rawAbs.split(/(?<=[.!?])\s+/);
  const filtered = sentences.filter(s =>
    !/\b(previous(?:ly)?\s+(?:studies|trials|rcts|meta-analyses|reviews)|prior\s+(?:studies|trials|rcts|meta-analyses)|background|has\s+been\s+studied|literature\s+(?:has|have)\s+shown)\b/i.test(s)
  );
  return stripNegatedDesignPhrases((filtered.length ? filtered.join(' ') : rawAbs).toLowerCase());
}

export function classifyStudyDesign(paper){
  const res = _classifyStudyDesignBase(paper);
  const cebm = getCEBMTier(res.name);
  res.level = cebm.level;
  res.questionType = cebm.questionType;
  res.cebm = cebm;
  return res;
}

export function _classifyStudyDesignBase(paper){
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

  // 1. Protocol & Guidelines (strictly require PubType or explicit study/trial protocol phrase)
  if(/\b(study protocol|trial protocol)\b/.test(cleanTitle) || pubTypeStr.includes('protocol')){
    return { name:'Protocol', class:'design-protocol', icon:'📜' };
  }
  if (paper.isGuideline || isGuidelinePt || (isGuidelineTitle && !/\b(systematic review|meta-analysis)\b/.test(cleanTitle))) {
    return { name:'Guideline / Consensus', class:'design-guideline', icon:'🏛️' };
  }

  // 2. PubMed PublicationTypeList / Europe PMC pubTypeList FIRST
  if (pubTypesArr.some(pt => /\breview\b/.test(pt)) && !/\b(systematic review|meta-analysis)\b/.test(pubTypeStr)) {
    // Reviews stay reviews unless explicitly positively identified as Systematic Review / Meta-Analysis
    if (/\bsystematic review\b/.test(cleanTitle) && /\bmeta-analysis\b/.test(cleanTitle)) {
      return { name:'Systematic Review and Meta-Analysis', class:'design-meta', icon:'📊' };
    }
    if (/\bumbrella review\b/.test(cleanTitle)) return { name:'Umbrella Review', class:'design-meta', icon:'☂️' };
    if (/\bscoping review\b/.test(cleanTitle)) return { name:'Scoping Review', class:'design-review', icon:'🔭' };
    if (/\brapid review\b/.test(cleanTitle)) return { name:'Rapid Review', class:'design-review', icon:'⚡' };
    if (/\bsystematic review\b/.test(cleanTitle)) return { name:'Systematic Review', class:'design-meta', icon:'📚' };
    if (/\bmeta-analysis\b/.test(cleanTitle)) return { name:'Meta-Analysis', class:'design-meta', icon:'📈' };
    return { name:'Narrative Review', class:'design-review', icon:'📖' };
  }
  if (pubTypeStr.includes('systematic review') && pubTypeStr.includes('meta-analysis')) {
    return { name:'Systematic Review and Meta-Analysis', class:'design-meta', icon:'📊' };
  }
  if (pubTypeStr.includes('meta-analysis')) return { name:'Meta-Analysis', class:'design-meta', icon:'📈' };
  if (pubTypeStr.includes('systematic review')) return { name:'Systematic Review', class:'design-meta', icon:'📚' };
  if (pubTypeStr.includes('randomized controlled trial') || pubTypeStr.includes('controlled clinical trial')) {
    return { name:'Randomized Controlled Trial', class:'design-rct', icon:'🧪' };
  }
  if (/\bcase reports?\b/.test(pubTypeStr)) {
    return { name:'Case Report', class:'design-case', icon:'📝' };
  }

  // 3. Title cues (non-negated)
  if(/\bumbrella review\b/.test(cleanTitle)) return { name:'Umbrella Review', class:'design-meta', icon:'☂️' };
  if(/\bscoping review\b/.test(cleanTitle)) return { name:'Scoping Review', class:'design-review', icon:'🔭' };
  if(/\brapid review\b/.test(cleanTitle)) return { name:'Rapid Review', class:'design-review', icon:'⚡' };
  if(/\bsystematic review\b/.test(cleanTitle) && /\bmeta-analysis\b/.test(cleanTitle)) {
    return { name:'Systematic Review and Meta-Analysis', class:'design-meta', icon:'📊' };
  }
  if(/\bmeta-analysis\b/.test(cleanTitle)) return { name:'Meta-Analysis', class:'design-meta', icon:'📈' };
  if(/\bsystematic review\b/.test(cleanTitle)) return { name:'Systematic Review', class:'design-meta', icon:'📚' };
  if(/\b(narrative review|literature review|critical review|state-of-the-art review|\breview\b)\b/.test(cleanTitle)) {
    return { name:'Narrative Review', class:'design-review', icon:'📖' };
  }
  if(/\b(randomized controlled trial|randomised controlled trial|randomized clinical trial|randomised clinical trial)\b/.test(cleanTitle)) {
    return { name:'Randomized Controlled Trial', class:'design-rct', icon:'🧪' };
  }

  // 4. MeSH terms (excluding "as Topic")
  if(/\bretrospective studies\b/.test(nonTopicMesh)) return { name:'Retrospective Cohort Study', class:'design-cohort', icon:'👥' };
  if(/\bprospective studies\b/.test(nonTopicMesh)) {
    return /\b(predict|prediction|predictive|prognostic|model)\b/.test(`${cleanTitle} ${methodsText}`)
      ? { name:'Prediction Model Study', class:'design-diag', icon:'🔮' }
      : { name:'Prospective Cohort Study', class:'design-cohort', icon:'👥' };
  }
  if(/\bcohort studies\b/.test(nonTopicMesh)) return { name:'Cohort Study', class:'design-cohort', icon:'👥' };
  if(/\bcase-control studies\b/.test(nonTopicMesh)) return { name:'Case-Control Study', class:'design-casecontrol', icon:'⚖️' };
  if(/\bcross-sectional studies\b/.test(nonTopicMesh)) {
    return /\b(diagnostic accuracy|roc curve|sensitivity and specificity|auc)\b/.test(`${cleanTitle} ${methodsText}`)
      ? { name:'Diagnostic Accuracy Study', class:'design-diag', icon:'🎯' }
      : { name:'Cross-Sectional Study', class:'design-cross', icon:'📐' };
  }
  if(/\bcase reports?\b/.test(nonTopicMesh)) return { name:'Case Report', class:'design-case', icon:'📝' };

  // 5. Title + Methods-section cues ONLY (never Background text; exclude "in vitro fertilization")
  const tmText = `${cleanTitle} ${methodsText}`;
  if(/\b(diagnostic accuracy|diagnostic test|roc curve|sensitivity and specificity|area under the curve)\b/.test(tmText)){
    return { name:'Diagnostic Accuracy Study', class:'design-diag', icon:'🎯' };
  }
  if(/\b(prediction model|predictive model|predicting .* outcomes?|risk prediction|nomogram|prognostic study|validation study)\b/.test(tmText)){
    return /\bretrospective\b/.test(tmText)
      ? { name:'Retrospective Cohort Study', class:'design-cohort', icon:'👥' }
      : { name:'Prediction Model Study', class:'design-diag', icon:'🔮' };
  }
  if(/\b(randomized controlled trial|randomised controlled trial|randomly assigned|double-blind|placebo-controlled)\b/.test(methodsText)){
    return { name:'Randomized Controlled Trial', class:'design-rct', icon:'🧪' };
  }
  if(/\bretrospective\b/.test(tmText)) return { name:'Retrospective Cohort Study', class:'design-cohort', icon:'👥' };
  if(/\b(prospective cohort|prospective study|inception cohort)\b/.test(tmText)) return { name:'Prospective Cohort Study', class:'design-cohort', icon:'👥' };
  if(/\b(cohort study|cohort|longitudinal|follow-up study)\b/.test(tmText)) return { name:'Cohort Study', class:'design-cohort', icon:'👥' };
  if(/\b(case-control|case control)\b/.test(tmText)) return { name:'Case-Control Study', class:'design-casecontrol', icon:'⚖️' };
  if(/\b(cross-sectional|cross sectional)\b/.test(tmText)) return { name:'Cross-Sectional Study', class:'design-cross', icon:'📐' };
  if(/\bcase series\b/.test(tmText)) return { name:'Case Series', class:'design-case', icon:'📁' };
  if(/\bcase report\b/.test(tmText)) return { name:'Case Report', class:'design-case', icon:'📝' };
  if(/\b(in vitro(?!\s+fertili[sz]ation|\s+maturation)|cell culture|cell line|ex vivo)\b/.test(tmText)){
    return { name:'In Vitro Study', class:'design-exp', icon:'🧫' };
  }
  if(/\b(animal model|murine|mouse model|rat model|xenograft)\b/.test(tmText)){
    return { name:'Animal Study', class:'design-exp', icon:'🐁' };
  }
  if(pubTypeStr.includes('clinical trial')) return { name:'Clinical Trial', class:'design-rct', icon:'🩺' };

  return { name:'Observational Study', class:'design-obs', icon:'📑' };
}

export const STOP_WORDS = new Set([
  'a','about','above','able','after','again','against','all','also','am','an','and','any','are','aren','arent',
  'as','at','be','because','been','before','being','below','between','both','but','by','can','capable','could',
  'current','currently','did','do','does','doing','down','during','each','few','for','from','further','had','has','have',
  'having','he','her','here','hers','him','his','how','i','if','in','into','is','isn','isnt','it',
  'its','itself','latest','me','model','models','modern','more','most','my','myself','new','no','nor','not',
  'novel','of','off','on','once','only','or','other','ought','our','ours','out','outcome','outcomes','over',
  'own','present','presently','ready','recent','result','results','same','she','should','so','some','such','suitable',
  'system','systems','than','that','the','their','theirs','them','themselves','then','there','these','they','this',
  'those','through','to','too','tool','tools','under','until','up','very','was','wasn','wasnt','we','were','weren',
  'what','when','where','which','while','who','whom','why','will','with','won','wont','would','you','your',
  'study','studies','investigation','approach','approaches','role','roles','effect','effects','based','using',
  'toward','towards','among','between','article','paper','analysis','analyses','impact','efficacy'
]);

export const BIOMEDICAL_SYNONYMS = {
  'cancer': ['carcinoma', 'neoplasm', 'neoplasms', 'neoplastic', 'tumor', 'tumors', 'tumour', 'tumours', 'malignancy', 'malignancies', 'malignant', 'oncology', 'oncological'],
  'tumor': ['tumour', 'neoplasm', 'carcinoma', 'cancer', 'malignancy', 'oncology'],
  'tumour': ['tumor', 'neoplasm', 'carcinoma', 'cancer', 'malignancy', 'oncology'],
  'neoplasm': ['cancer', 'carcinoma', 'tumor', 'malignancy', 'oncology'],
  'crispr': ['cas9', 'cas12', 'crispr-cas', 'gene editing', 'genome editing', 'base editing', 'prime editing'],
  'editing': ['gene editing', 'genome editing', 'modification', 'targeted editing', 'cas9'],
  'gene editing': ['crispr', 'genome editing', 'cas9', 'genetic modification', 'base editing'],
  'mrna': ['messenger rna', 'ribonucleic acid', 'lipid nanoparticle', 'lnp', 'mrna vaccine', 'mrna-based'],
  'vaccine': ['vaccination', 'immunization', 'immunogenicity', 'booster', 'neutralizing antibodies', 'prophylactic'],
  'vaccines': ['vaccine', 'vaccination', 'immunization', 'immunogenicity', 'booster'],
  'immunogenicity': ['immune response', 'antibody response', 't-cell response', 'seroconversion', 'immunogenic', 'humoral response'],
  'alzheimer': ['ad', 'amyloid', 'amyloid-beta', 'abeta', 'tau', 'neurodegeneration', 'neurodegenerative', 'dementia', 'presenilin'],
  'alzheimers': ['alzheimer', 'ad', 'amyloid', 'tau', 'dementia', 'neurodegeneration'],
  'tau': ['tau protein', 'microtubule-associated', 'p-tau', 'hyperphosphorylated', 'neurofibrillary'],
  'dementia': ['alzheimer', 'cognitive impairment', 'cognitive decline', 'neurodegeneration'],
  'antibiotic': ['antimicrobial', 'antibacterial', 'bactericidal', 'resistance', 'antibiotics'],
  'resistance': ['resistant', 'multidrug-resistant', 'mdr', 'eskape', 'superbug', 'susceptibility', 'antimicrobial resistance', 'amr'],
  'eskape': ['multidrug resistant', 'enterococcus', 'staphylococcus', 'klebsiella', 'acinetobacter', 'pseudomonas', 'enterobacter'],
  'pathogen': ['pathogens', 'pathogenic', 'pathogenicity', 'microorganism', 'bacterial strain', 'infectious agent'],
  'pathogens': ['pathogen', 'pathogenic', 'pathogenicity', 'microorganisms', 'bacteria'],
  'diabetes': ['diabetic', 'glycemic', 'glycaemic', 'hyperglycemia', 'insulin', 't2d', 't1d', 'hba1c', 'pancreatic beta'],
  'hypertension': ['high blood pressure', 'antihypertensive', 'systolic', 'diastolic', 'arterial pressure'],
  'cardiovascular': ['cardiac', 'heart disease', 'heart failure', 'myocardial', 'atherosclerosis', 'coronary', 'cardio'],
  'microbiome': ['microbiota', 'gut flora', 'intestinal flora', 'dysbiosis', 'bacterial flora', 'gut-brain'],
  'microbiota': ['microbiome', 'gut flora', 'intestinal bacteria', 'dysbiosis'],
  'gut': ['intestinal', 'gastrointestinal', 'gut-brain', 'colon', 'bowel', 'enteric'],
  'depression': ['depressive', 'mdd', 'major depressive disorder', 'antidepressant', 'mood disorder'],
  'mental': ['psychological', 'psychiatric', 'neuropsychiatric', 'cognitive', 'mental health'],
  'immunotherapy': ['immune checkpoint', 'checkpoint inhibitor', 'pd-1', 'pd-l1', 'car-t', 'chimeric antigen receptor', 't-cell therapy'],
  'pediatric': ['paediatric', 'children', 'childhood', 'pediatrics', 'infant', 'neonatal', 'adolescent'],
  'pregnancy': ['gestation', 'gestational', 'prenatal', 'antenatal', 'maternal', 'maternity', 'obstetric', 'perinatal'],
  'stroke': ['cerebrovascular', 'ischemic stroke', 'ischemia', 'cerebral infarction', 'thrombolysis'],
  'obesity': ['adiposity', 'overweight', 'body mass index', 'bmi', 'bariatric', 'leptin'],
  'covid': ['sars-cov-2', 'coronavirus', 'covid-19', 'post-covid', 'long covid'],
  'influenza': ['flu', 'avian flu', 'h1n1', 'hemagglutinin', 'neuraminidase'],
  'kidney': ['renal', 'nephrology', 'chronic kidney disease', 'ckd', 'glomerular', 'dialysis'],
  'liver': ['hepatic', 'hepatitis', 'cirrhosis', 'hepatocellular', 'steatosis', 'nafld', 'nash'],
  'ai': ['artificial intelligence', 'machine learning', 'deep learning', 'neural network', 'computational model'],
  'deep learning': ['machine learning', 'neural network', 'artificial intelligence', 'convolutional', 'transformer model'],
  'drug discovery': ['virtual screening', 'molecular docking', 'lead compound', 'pharmacophore', 'drug design', 'small molecule', 'target identification'],
  'molecular': ['macromolecular', 'biochemical', 'structural biology', 'binding affinity', 'ligand'],
  'neurodegeneration': ['neurodegenerative', 'neuronal death', 'synaptic loss', 'alzheimer', 'parkinson', 'motor neuron'],
  'parkinson': ['pd', 'alpha-synuclein', 'dopaminergic', 'substantia nigra', 'lewy body'],
  'inflammation': ['inflammatory', 'proinflammatory', 'cytokine', 'interleukin', 'tnf', 'nf-kb', 'chemokine']
};

export function normalizeText(str){
  return (str||'').toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTopicConcepts(topic){
  if (typeof SciDraftQuery !== 'undefined' && SciDraftQuery && typeof SciDraftQuery.buildQueryPlan === 'function') {
    const plan = SciDraftQuery.buildQueryPlan(topic);
    if (plan && Array.isArray(plan.concepts) && plan.concepts.length > 0) {
      const contentWords = plan.concepts.map(c => c.matchedTrigger || c.label.toLowerCase());
      const phrases = [];
      plan.concepts.forEach(c => (c.terms || []).forEach(t => { if (/\s/.test(t)) phrases.push(t.toLowerCase()); }));
      const conceptClusters = plan.concepts.map(c => {
        const extra = c.id === 'prediction_modeling' ? ['model', 'models', 'selection'] : [];
        return {
          label: c.label || c.matchedTrigger || '',
          required: !c.optional && !c.screenOptional,
          core: (c.matchedTrigger || c.label || '').toLowerCase(),
          variants: Array.from(new Set(
            [c.matchedTrigger || '', ...(c.terms || []), ...(c.mesh || []), ...extra]
              .map(v => String(v).toLowerCase().trim())
              .filter(Boolean)
          ))
        };
      });
      return { rawTopic: topic, contentWords, phrases: Array.from(new Set(phrases)), conceptClusters };
    }
  }
  const clean = normalizeText(topic);
  const words = clean.split(/\s+/).filter(w => w.length > 1);
  const contentWords = words.filter(w => !STOP_WORDS.has(w) && w.length > 2);
  const effectiveWords = contentWords.length > 0 ? contentWords : words;

  const phrases = [];
  for(let i = 0; i < words.length - 1; i++){
    const bigram = `${words[i]} ${words[i+1]}`;
    if(!STOP_WORDS.has(words[i]) || !STOP_WORDS.has(words[i+1])){
      phrases.push(bigram);
    }
    if(i < words.length - 2){
      const trigram = `${words[i]} ${words[i+1]} ${words[i+2]}`;
      phrases.push(trigram);
    }
  }

  const conceptClusters = effectiveWords.map(word => {
    const synonyms = new Set([word]);
    if(BIOMEDICAL_SYNONYMS[word]){
      BIOMEDICAL_SYNONYMS[word].forEach(s => synonyms.add(s.toLowerCase()));
    }
    return { label: word, core: word, required: true, variants: Array.from(synonyms) };
  });

  return {
    rawTopic: topic,
    contentWords: effectiveWords,
    phrases,
    conceptClusters
  };
}

export function matchTerm(text, term){
  if(!text || !term) return false;
  const raw = String(term).toLowerCase().trim();
  if(!raw) return false;
  if(raw.endsWith('*') && raw.length > 2){
    const prefix = raw.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${prefix}[a-z0-9]*`, 'i').test(text);
  }
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
}

export function scoreHeuristicRelevance(paper, topic){
  const { contentWords, conceptClusters } = extractTopicConcepts(topic);
  if(!conceptClusters.length && !contentWords.length) {
    return {
      score: 50,
      explanations: ['General literature match'],
      titleMatch: 50,
      absMatch: 50,
      recency: 50,
      meshMatch: 0,
      detectedConceptsCount: 0,
      totalConcepts: 0,
      missingConcepts: []
    };
  }

  const titleNorm = normalizeText(decodeHtmlEntities(paper.title));
  const absNorm   = normalizeText(decodeHtmlEntities(paper.abstract));
  const meshNorm  = normalizeText((paper.meshTerms||[]).concat(paper.keywords||[]).join(' '));

  let titleConceptHits = 0;
  let absConceptHits = 0;
  let meshConceptHits = 0;
  const coveredConcepts = [];
  const missingConcepts = [];
  const missingRequired = [];

  conceptClusters.forEach(({ label, core, variants, required }) => {
    let inTitle = false;
    let inAbs = false;
    let inMesh = false;

    for(const syn of variants){
      if(!inTitle && matchTerm(titleNorm, syn)) inTitle = true;
      if(!inMesh && matchTerm(meshNorm, syn)) inMesh = true;
      if(!inAbs && matchTerm(absNorm, syn)) inAbs = true;
    }

    if(inTitle) titleConceptHits++;
    if(inMesh) meshConceptHits++;
    if(inAbs) absConceptHits++;

    if(inTitle || inMesh || inAbs) {
      coveredConcepts.push(label || core);
    } else {
      missingConcepts.push(label || core);
      if (required !== false) missingRequired.push(label || core);
    }
  });

  const totalConcepts = Math.max(1, conceptClusters.length);
  const titleRatio = titleConceptHits / totalConcepts;
  const meshRatio = meshConceptHits / totalConcepts;
  const absRatio = absConceptHits / totalConcepts;

  const titleScore = Math.round(titleRatio * 100);
  const meshScore = Math.round(meshRatio * 100);
  const absScore = Math.round(absRatio * 100);

  // Recency is a tie-breaker only (max 5 points)
  const age = paper.year ? Math.max(0, new Date().getFullYear() - paper.year) : 6;
  const recencyPts = age <= 2 ? 5 : age <= 5 ? 4 : age <= 10 ? 3 : age <= 15 ? 2 : 1;
  const recencyScore = recencyPts * 20;

  // Evidence-type boost for clinical-readiness / prediction questions
  const designObj = classifyStudyDesign(paper);
  const fullTextNorm = `${titleNorm} ${absNorm}`;
  const isClinicalReadyQ = /\b(ready|clinical|decision|predict|outcome)\b/i.test(topic || '');
  let evidenceBoost = 0;
  if (isClinicalReadyQ && missingRequired.length === 0 && titleConceptHits >= 2) {
    if (designObj.name === 'Randomized Controlled Trial') evidenceBoost += 8;
    else if (/systematic review|meta-analysis/i.test(designObj.name)) evidenceBoost += 5;
    else if (designObj.name === 'Prospective Cohort Study' || /\bprospective\b/i.test(fullTextNorm)) evidenceBoost += 4;
    if (/\bexternal(?:ly)?\s+validat|\bmulti[- ]?cent(?:er|re)\s+validat/i.test(fullTextNorm)) evidenceBoost += 6;
  }

  const isAnimalOnly = /\b(mice|murine|mouse|rats?|xenograft|bovine|cattle|cows?|porcine|pigs?|ovine|sheep|equine|mares?|canine|caprine|goats?)\b/i.test(`${titleNorm} ${absNorm} ${meshNorm}`) && !/\b(patients?|clinical trial|randomized|ivf|icsi)\b/i.test(titleNorm);

  let rawScore;
  const optionalMissing = missingConcepts.length - missingRequired.length;
  if(totalConcepts >= 2 && missingRequired.length > 0){
    // Missing any required P04 concept -> strictly <= 35 (below 50% threshold)
    rawScore = coveredConcepts.length === 0
      ? Math.min(15, 5 + recencyPts)
      : Math.min(35, Math.round((coveredConcepts.length / totalConcepts) * 26 + titleRatio * 6 + meshRatio * 3 + recencyPts));
  } else if (totalConcepts >= 3 && titleConceptHits < 2 && (designObj.name === 'Narrative Review' || isAnimalOnly)) {
    // Narrative reviews or animal/basic studies with <2 concepts in title -> strictly < 50
    rawScore = Math.min(46, Math.round(24 + titleRatio * 18 + meshRatio * 10 + absRatio * 8 + recencyPts));
  } else {
    // All required concepts hit with >= 2 in title: Title (32) + MeSH (19) > Abstract (14) + Recency tie-breaker (max 5) + Evidence boost
    rawScore = 30 + (titleRatio * 32) + (meshRatio * 19) + (absRatio * 14) + recencyPts + evidenceBoost - optionalMissing * 6;
  }

  const finalScore = Math.min(100, Math.max(5, Math.round(rawScore)));

  // Aligned badge thresholds matching numeric percentages
  const explanations = [];
  if(missingRequired.length > 0){
    explanations.push(`Missing concept(s): ${missingRequired.join(', ')}`);
  } else if(missingConcepts.length > 0){
    explanations.push(`All required concepts covered (optional missing: ${missingConcepts.join(', ')})`);
  } else {
    explanations.push(`All ${totalConcepts}/${totalConcepts} topic concepts covered`);
  }
  if(titleScore >= 75){
    explanations.push('High title match');
  } else if(titleScore >= 40){
    explanations.push('Moderate title match');
  } else if(titleScore > 0){
    explanations.push('Minimal title match');
  }

  if(meshScore >= 33){
    explanations.push('MeSH concept match');
  }
  if(absScore >= 67){
    explanations.push('Strong abstract match');
  } else if(absScore > 0){
    explanations.push('Partial abstract match');
  }
  if(recencyPts >= 4){
    explanations.push('Recent publication');
  }

  return {
    score: finalScore,
    explanations: explanations.slice(0, 4),
    titleMatch: titleScore,
    absMatch: absScore,
    recency: recencyScore,
    recencyPts,
    meshMatch: meshScore,
    detectedConceptsCount: coveredConcepts.length,
    totalConcepts,
    missingConcepts,
    missingRequired,
    requiredConcepts: conceptClusters.filter(c => c.required !== false).length,
    evidenceBoost
  };
}

export function scoreRelevance(paper, topic){
  return scoreHeuristicRelevance(paper, topic).score;
}

export function getCEBMTier(designName){
  const d = (designName || '').toLowerCase();
  if(/\b(guideline|consensus|position statement|good practice|cpg)\b/.test(d)){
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
  if(/\b(systematic review|meta-analysis|meta-analytic|umbrella review)\b/.test(d)){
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
  if(/\b(diagnostic accuracy|diagnostic test)\b/.test(d)){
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
  if(/\b(prediction model|prognostic study|validation study|prospective cohort)\b/.test(d)){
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
  if(/\b(randomized controlled trial|randomized clinical trial|randomised controlled trial|randomised clinical trial|\brct\b)\b/.test(d)){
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
  if(/\b(retrospective cohort|cohort|retrospective|prospective|non-randomized|quasi-experimental|clinical trial|controlled trial|before-and-after|comparative)\b/.test(d)){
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
  if(/\b(case-control|cross-sectional|case series|case report|registry-based|population-based|observational|survey)\b/.test(d)){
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
