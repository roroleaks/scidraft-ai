# SciDraft v3.0.0

> **Biomedical Evidence Retrieval & Source-Grounded Draft Platform**  
> Query **PubMed** (NCBI E-utilities), **Europe PMC**, **Crossref**, **OpenAlex**, **Semantic Scholar**, and optional **Google Scholar** (SerpAPI) alongside society guidelines, screen records by concept coverage, classify designs using OCEBM 2011 levels, and export **Vancouver (NLM)**, **APA (7th Edition)**, or **Harvard (Cite Them Right)** drafts to **Word (`.docx`)** and **Unicode Vector PDF**.

[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-3.0.0-0f6b6b.svg)](CHANGELOG.md)
[![Frontend Runtime](https://img.shields.io/badge/Frontend-Zero%20Build%20Vanilla%20JS-15803d.svg)](#)

---

## Core Capabilities

- **Multi-Source Parallel Retrieval**: Concurrently queries **PubMed** and **Europe PMC** by default, with optional **Crossref** (`type=journal-article`), **OpenAlex**, **Semantic Scholar** (via `/api/s2`), and **Google Scholar** (via `/api/scholar` when `SERPAPI_KEY` is configured), plus indexed **Guidelines / Consensus** retrieval (`lib/guidelines.js`).
- **Fielded Concept Query Planning (`lib/query.js`)**: Converts research questions into 2–4 boolean concept blocks with domain synonym packs and MeSH descriptors, with user-editable per-source query overrides.
- **Two-Stage Concept Screening & OCEBM 2011 Classification**: Records missing required topic concepts are auto-excluded into a restorable **Excluded by screening** drawer with PRISMA-style counts (`identified -> deduplicated -> screened -> included`). Study designs are classified from PubMed/EPMC publication types, MeSH terms (excluding `"as Topic"`), non-negated titles, and Methods-section abstract cues, mapped to **OCEBM 2011** question-type levels (`Diagnosis`, `Prognosis`, `Therapy`) and a standalone **Guideline / Consensus** tier.
- **Source-Grounded Synthesis & No-Key Outline Mode (`/api/generate`)**:
  - When `LLM_API_KEY` is configured on the server (`LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`), extracts per-study structured evidence JSON and synthesizes a **Commentary**, **Narrative Review**, or **Rapid Review** solely from the extraction table, checking every cited ID and numeric claim.
  - When no `LLM_API_KEY` is configured, SciDraft outputs a source-traced **Evidence Table & Structured Outline Only** and never falls back to invented prose.
- **Draft Quality Checks (6 Failable Checks)**: Evaluates Relevance coverage (`>= 80%`), Evidence mix (`>= 30%` primary studies for clinical-readiness questions + guideline count), Identifier integrity, Bibliographic completeness (`journal`, `volume`, `pages`), Retractions/expressions of concern, and Claim grounding.
- **Citation Formatters & Exports**:
  - **Vancouver (NLM)** with abbreviated page ranges (`731-9`) and title-first formatting for no-author records.
  - **APA 7** (unnumbered, alphabetical, spaced initials, italic journal & volume, `2026a/b` disambiguation).
  - **Harvard (Cite Them Right)** (unnumbered, alphabetical, `pp.` ranges, `2026a/b` disambiguation).
  - **Word (`.docx`) & Unicode PDF**: Both exports share the **Noto Sans** typeface family (`lib/pdf_fonts.js`), strip emojis, wrap all lines within page margins, and include the header note: *"Draft generated with SciDraft. Verify all content before submission."*

---

## How Sources Are Verified

1. **Source-Origin Trust**: Records returned directly by **PubMed** (with `MEDLINE` status noted) or **Europe PMC** (`SRC:MED`) carry trusted primary identifiers without redundant per-record re-queries.
2. **Batched Registry Enrichment**: After deduplication, missing bibliographic fields (`journal`, `volume`, `issue`, `pages`) and `update-to` / `relation` retraction notices are fetched in batched Crossref DOI lookups; missing abstracts are filled via OpenAlex `abstract_inverted_index` and Europe PMC; PMIDs are batch-verified via PubMed EFetch XML.
3. **Grey Literature Handling**: Google Scholar records lacking a resolved PMID or DOI after Crossref/PubMed title matching are labelled **`Unverified – grey literature`** and excluded from drafts by default.
4. **Retraction Screening**: Records flagged as retracted or editorial notices via PubMed `CommentsCorrectionsList` / `PublicationTypeList` or Crossref update relations are excluded prior to synthesis and surfaced in the Draft quality checks panel.

---

## Limitations

- **Title/Abstract & Metadata Scope**: Screening, relevance scoring, and structured extraction operate on titles, abstracts, MeSH headings, and bibliographic metadata rather than full-text PDFs unless full-text links are inspected manually by the user.
- **Heuristic Design Classification**: While PubMed `PublicationTypeList` and MeSH headings take precedence, records lacking structured publication types rely on Methods-section text heuristics and require manual confirmation.
- **LLM Dependency**: Narrative prose generation requires a server-side `LLM_API_KEY`. Without one, SciDraft intentionally limits output to an evidence extraction table and structured outline.
- **Database & Quota Constraints**: Coverage depends on selected databases and API availability; Semantic Scholar, PubMed, and Google Scholar require server environment keys (`S2_API_KEY`, `NCBI_API_KEY`, `SERPAPI_KEY`) for higher quotas or activation.
- **Not Peer-Reviewed**: All outputs — including quality checks, OCEBM levels, and synthesized claims — are decision-support drafts that require independent clinical and academic verification before submission.

---

## Quick Start

### Zero-Build Local Server
```bash
npm start
# Open http://localhost:3000
```
Or open `index.html` directly in a modern browser (server-proxied features such as `/api/pubmed`, `/api/s2`, `/api/scholar`, and `/api/generate` require `node server.js` or Vercel deployment).

### Automated Tests
```bash
npm test
```

---

## Author & License

**Dr. Raouf Roshdy** · Dedicated to **Prof. Dr. Abdel Hamid Attia**  
Licensed under the [MIT License](LICENSE).
