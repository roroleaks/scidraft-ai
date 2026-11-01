# SciDraft AI 🔬📄

> **AI-Assisted Literature Review Draft Platform**  
> Transform any biomedical or scientific research topic into a structured, publication-grade academic paper draft with validated **Vancouver (ICMJE)**, **APA (7th Edition)**, or **Harvard** references, CEBM evidence hierarchy classification, heuristic relevance scoring, and dual Microsoft Word (`.docx`) and Vector PDF exports.

[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-scidraftai.vercel.app-brightgreen.svg)](https://scidraftai.vercel.app)
[![Mirror](https://img.shields.io/badge/Mirror-scidraft--ai.vercel.app-teal.svg)](https://scidraft-ai.vercel.app)
[![Europe PMC](https://img.shields.io/badge/API-Europe%20PMC%20REST-0f6b6b.svg)](https://europepmc.org)
[![Semantic Scholar](https://img.shields.io/badge/API-Semantic%20Scholar%20Graph-6d28d9.svg)](https://www.semanticscholar.org)
[![Crossref](https://img.shields.io/badge/API-Crossref%20DOI-92400e.svg)](https://www.crossref.org)
[![OpenAlex](https://img.shields.io/badge/API-OpenAlex%20Graph-3730a3.svg)](https://openalex.org)
[![Citation Style](https://img.shields.io/badge/Citations-Vancouver%20%2F%20APA%20%2F%20Harvard-2e7d32.svg)](https://www.nlm.nih.gov/bsd/uniform_requirements.html)
[![Four Engines](https://img.shields.io/badge/Search-4%20Databases%20Active-0284c7.svg)](#)
[![Frontend Runtime](https://img.shields.io/badge/Frontend-Vanilla%20JS%20%C2%B7%20Zero%20Build%20%2F%20CDN%20Runtime-emerald.svg)](#)

---

## 🌟 Highlights

- **4-Database Multi-Source Harvesting**: Concurrently queries **Europe PMC** (EMBL-EBI), the **Semantic Scholar Academic Graph** (Allen Institute for AI), the **Crossref DOI Registry** (150M+ records), and the **OpenAlex Knowledge Graph** (250M+ works).
- **Consensus Deduplication & Cross-Verification**: Automatically merges cross-database candidate records using normalized DOIs, PMIDs, Semantic Scholar IDs, and unicode title fingerprints, awarding multi-source consensus badges (`🌐 Cross-Verified`).
- **Flexible Evidence Curation**: Interactive **Include / Exclude** toggles and filtering on every harvested paper, backed by a comprehensive **Full Evaluation Modal** inspecting CEBM evidence tiers, clinical findings, and persistent identifiers.
- **Triple Citation Style Switcher**: Seamlessly switch between **Vancouver (ICMJE pure superscript)**, **APA (7th Edition)**, and **Harvard (Author-Year)** in-text citations and bibliographies.
- **Publication-Grade Word (`.docx`) & PDF Exports**: Download publication-grade manuscripts complying with academic styling standards (1-inch 1440 dxa margins, Arial typography, 9500 dxa tables, callout blocks, and running headers/footers with copyright).
- **Rate-Limited Resilient Proxy**: Node.js server with origin-allowlisted, rate-limited `/api/s2` proxy protecting API quotas and enabling offline/local fallback.
- **Mobile-Optimized Interface**: Sticky bottom action bars on Step 1, Step 3, and Step 4, touch-scrolling stepper, and responsive tables.

---

## 📐 Pipeline Workflow

```mermaid
flowchart TD
    A["Step 1: Configuration<br/>• Research Topic<br/>• 4 Databases (Europe PMC, S2, Crossref, OpenAlex)<br/>• S2 API Key Settings<br/>• Year Range & Paper Count"] --> B["Step 2: Concurrent Retrieval & Deduplication<br/>• Parallel 4-Database Concurrent Queries<br/>• Cross-Source Deduplication & Consensus Merging<br/>• Inverted-Index Abstract Reconstruction<br/>• Async Rate-Limited Validation Queue"]
    B --> C["Step 3: Evidence Curation & Diagnostic Analysis<br/>• Unified Container with Source Badges<br/>• Include / Exclude Curation Toggles<br/>• CEBM Evidence Hierarchy (Levels 1 - 5)<br/>• Full Evidence Evaluation Modal<br/>• Citation Style Switcher (Vancouver, APA, Harvard)"]
    C --> D["Step 4: IMRaD Synthesis & Multi-Format Export<br/>• Full IMRaD Manuscript Generation (100% Parity)<br/>• Dynamic Citation Mapping (Superscript / Author-Date)<br/>• Download Microsoft Word (.docx)<br/>• Download Review Draft & References PDFs"]
```

---

## ✨ Features

### 1. 🌐 4-Database Concurrent Search & Consensus Deduplication
- **Multi-Source Architecture**: Dispatches search queries concurrently across Europe PMC, Semantic Scholar, Crossref, and OpenAlex.
- **OpenAlex Inverted Index Reconstruction**: Reconstructs abstracts from OpenAlex token positions (`abstract_inverted_index`) with exact token ordering.
- **Crossref JATS XML Stripping**: Cleans XML formatting tags and parses structured date parts and author surnames.
- **Entity Resolution & Consensus Badges**: Resolves candidate investigations matching across DOIs, PMIDs, or normalized title fingerprints, flagging multi-source consensus records with `🌐 Cross-Verified`.
- **Database Selection Controls**: Select any combination of databases, or activate all 4 simultaneously via **"✨ Select All (4 Databases)"**.

### 2. 🔬 Evidence Curation & CEBM Evidence Hierarchy
- **Individual Inclusion Toggles**: Include or exclude any harvested paper prior to draft synthesis with instant parity enforcement.
- **Curated Filtering Toolbar**: Filter between `All`, `Included`, and `Excluded` papers, or apply bulk actions (`Include All`, `Exclude Low Relevance (<50%)`).
- **CEBM Evidence Hierarchy (Levels 1–5)**:
  - **Level 1**: Systematic Reviews, Meta-Analyses, and Clinical Practice Guidelines.
  - **Level 2**: Randomized Controlled Trials (RCTs).
  - **Level 3**: Prospective & Retrospective Cohort and Case-Control Studies.
  - **Level 4**: Descriptive Case Series, Cross-Sectional Studies, and Reports.
  - **Level 5**: Narrative Reviews, Study Protocols, and Preclinical/Laboratory Studies.
- **Comprehensive Evaluation Modal**: Deep-dive modal inspecting relevance breakdowns (title match, abstract match, recency), extracted clinical findings, DOI/PMID links, and multi-style citation previews.

### 3. 📚 Multi-Style Citation Engine (Vancouver, APA, Harvard)
- **Vancouver (ICMJE / NLM)**: Pure uppercase superscript citation numbers sitting immediately outside closing punctuation with **no brackets** (e.g., `previous trials.¹,²`) and numbered sequential bibliography.
- **APA (7th Edition)**: Parenthetical Author-Date citations (e.g., `(Smith et al., 2023)`) and alphabetical bibliography with 0.5-inch hanging indents.
- **Harvard**: Parenthetical Author-Year citations (e.g., `(Smith et al. 2023)`) with single-quoted titles and publication years following authors.
- **Anchor Synchronization**: In-text citations reliably navigate to the exact matching bibliography entry across all citation styles.

### 4. 📄 Publication-Grade Word (`.docx`) & PDF Exports
- **Microsoft Word (.docx)**:
  - 1-inch (`1440 dxa`) margins on all four sides.
  - Strict `Arial` typography with standardized sizing and line spacing.
  - Full-width Evidence Synthesis Matrix (`Table 1`) with explicit cell widths totaling `9500 dxa`.
  - Structured Abstract enclosed in a shaded callout panel with a 3.5pt teal border (`#0D9488`).
  - Running headers with section titles and running footers with page numbering and `copyrights@Raouf Roshdy2026`.
- **Vector PDF (.pdf)**:
  - Review Draft PDF in standard IMRaD structure with true Unicode superscripts.
  - References Audit PDF featuring cell bounding box calculations, descender safety margins, soft word-breaks for long DOIs, and clickable hyperlink annotations.

### 5. 🛡️ Robust Security & Rate-Limited Proxy
- **Environment-Backed Secrets**: Semantic Scholar API keys are resolved strictly from `process.env.S2_API_KEY` with no secrets committed to source.
- **Origin-Allowlisted Proxy (`/api/s2`)**: Enforces CORS domain allowlist (`scidraftai.vercel.app`, `localhost`, `*.vercel.app`) and in-memory IP token bucket rate limiting (45 req/min/IP) with `Retry-After: 60`.
- **Differentiated Cache-Control**: Serves HTML and SPA routes with `no-cache, must-revalidate` while caching static assets safely.

---

## 🚀 Quick Start

### Option A: Zero Install (Direct in Browser)
1. Clone or download this repository:
   ```bash
   git clone https://github.com/roroleaks/scidraft-ai.git
   cd scidraft-ai
   ```
2. Open `index.html` in Chrome, Edge, Firefox, or Safari.

### Option B: Local Node.js Server
1. Run the local server:
   ```bash
   npm start
   # or: node server.js
   ```
2. Open your browser and navigate to:
   ```
   http://localhost:3000
   ```

### Option C: Run Automated Test Suite
Run the 8-suite automated test battery:
```bash
npm test
```

---

## 🛠️ Technology Stack

- **Frontend Core**: HTML5, Embedded CSS, Vanilla ES6+ JavaScript (`lib/core.js`), Zero build tools, Zero npm runtime bundle.
- **External Client Libraries (via CDN)**:
  - [jsPDF 2.5.1](https://cdnjs.com/libraries/jspdf): Client-side vector PDF document generation.
  - [docx 8.5.0](https://cdn.jsdelivr.net/npm/docx@8.5.0): Academic Microsoft Word (`.docx`) document generation.
- **Backend & Serverless**:
  - Node.js `http` server (`server.js`) with SPA routing, 404 differentiation, and asset caching.
  - Vercel Serverless Function proxy (`api/s2.js`) with origin allowlisting and IP rate limiting.
- **APIs**:
  - [Europe PMC REST Web Service](https://europepmc.org/RestfulWebService) (EMBL-EBI)
  - [Semantic Scholar Academic Graph API](https://www.semanticscholar.org/product/api) (Allen Institute for AI)
  - [Crossref REST API](https://api.crossref.org)
  - [OpenAlex API](https://openalex.org)

---

## 👨‍⚕️ Author & Attribution

**Dr. Raouf Roshdy**  
*Creator & Lead Architect, SciDraft AI*  
Project: **AIMed Biomedical Informatics Initiative**

---

## 📄 License

This project is licensed under the [MIT License](LICENSE) — free for educational, academic, and research use. Always verify AI-synthesized literature reviews clinically and academically.
