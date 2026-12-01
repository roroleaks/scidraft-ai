# Changelog

All notable changes in **SciDraft v3.0.0** (branch `audit-fixes`), organized by audit task prompt.

## [3.0.0] - 2026-12-01

### P01 — Multi-Source Pipeline & Attribution
- Switched `runPipeline()` from reading only the first checked radio/checkbox (`epmc`) to `STATE.selectedSources` across all selected databases.
- Removed stale `STATE.searchSource` branching; Methods, banners, and PDFs reflect only databases that actually returned records.

### P02 — Europe PMC Parsing & Non-ASCII Authors
- Updated `parsePapers()` to read `journalInfo.journal`, `volume`, `issue`, `pageInfo`, and `pubTypeList.pubType`.
- Fixed non-ASCII author name parsing (e.g. `Dinç C`, `Öz ÖF`) and synced `lib/core.js` and `index.html`.

### P03 — Timeouts, Parallel Search & Batched Validation
- Added `fetchWithTimeout()` (`AbortSignal.any` + `AbortSignal.timeout`) across all search and metadata requests.
- Executed source searches concurrently with progressive Step 3 source status chips and batched identifier-based validation.

### P04 — Fielded Concept Query Plan
- Added `lib/query.js` and `lib/synonym-packs.json` to convert topics into 2–4 boolean concept blocks with domain synonyms and MeSH terms, plus editable Step 1 advanced queries.

### P05 — PubMed (NCBI E-utilities) & MEDLINE
- Added `api/pubmed.js` proxy with exact-hostname allowlist, parameter whitelist, and 3/10 rps token bucket.
- Added client `fetchPubMed()` + `parsePubMedXml()` with `MEDLINE` status, structured abstracts, MeSH headings, and `CommentsCorrectionsList` retraction detection.

### P06 — Crossref, OpenAlex & Metadata Enrichment
- Enabled Crossref (`type=journal-article` + proceedings opt-in) and OpenAlex parallel search, `/api/config` (`api/config.js`) for env-backed polite-pool contact email, and batched post-dedupe enrichment.

### P07 — Google Scholar via SerpAPI
- Added `api/scholar.js` (single `num=20` call/run, 24h cache, disabled `"Not configured"` UI when `SERPAPI_KEY` is unset), Crossref/PubMed title-to-ID resolution, `"Unverified – grey literature"` default exclusion, and direct P04 Google Scholar search link.

### P08 — Professional Guidelines & Reporting Standards
- Added `lib/guideline_bodies.json`, `lib/guidelines.js`, indexed guideline retrieval (`fetchGuidelines()`), standalone `Guideline / Consensus` evidence tier (`level: null`), currency checks (`>5 yrs` / `Superseded`), Step 3 `"Guidelines to check"` panel, and `Current recommendations:` synthesis paragraph.

### P09 — Concept-Gated Relevance, Screening Drawer & OCEBM 2011
- Gated `scoreHeuristicRelevance()` on P04 concept coverage, capped recency tie-breaker at 5 points, and fixed badge thresholds (`High title match` at `>= 75%`).
- Added two-stage screening with `"Excluded by screening (n)"` drawer + `Restore` controls and PRISMA-style flow counts.
- Updated `classifyStudyDesign()` (PubMed `PublicationTypeList` + MeSH + non-negated title + Methods-only abstract cues) and `getCEBMTier()` to OCEBM 2011 question-type levels.

### P10 — Draft Quality Checks
- Removed `"Publication-Ready"`, `"Certified"`, and `"Publication-grade"` wording from UI, exports, and README.
- Replaced `PaperReviewEngine.audit()` with 6 independently failable checks (Relevance, Evidence mix, Identifier integrity, Bibliographic completeness, Retractions/concerns, Claim grounding).

### P11 — Server-Side Grounded Extraction & Synthesis
- Added provider-agnostic `api/generate.js` (`LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`), per-paper structured extraction, sentence-level citation + numeric claim verification (`verifySynthesisGrounding`), Commentary/Narrative/Rapid article types, MeSH keywords, exact year/OA computations, and Evidence Table + Outline-only fallback when no LLM key is configured.

### P12 — Citation Formatters & Cited-Only References
- Updated `formatVancouver` (`731-9` abbreviated page ranges, title-first for no-author records), `formatAPA` (APA 7 unnumbered, spaced initials, italic journal/volume, `2026a/b`), `formatHarvard` (Cite Them Right unnumbered, `2026a/b`), and removed forced 100% uncited-reference parity.

### P13 — Unicode PDF Typography & Bounds
- Bundled `NotoSans` Regular/Bold TTFs (`assets/fonts/`, `lib/pdf_fonts.js`) for jsPDF, aligned Word `.docx` to `Noto Sans`, stripped emojis from exports, added `"Draft generated with SciDraft. Verify all content before submission."`, and verified all PDF text stays within page margins.

### P14 — Design Tokens, Mobile UX & Accessibility
- Added CSS tokens (type scale, spacing, radii, colors, `--font-ui` + `--font-serif`), compact mobile header, single-CTA + `"More"` sticky bar, scrollable segmented tabs, `72ch` / `17px` serif preview with `<a>` citation links, `:focus-visible`, `aria-live`, labeled inputs, modal `Escape` + `Tab` focus trap, and Step 2 stage timings.

### P15 — Honest Documentation, Explainer & 3.0.0 Release
- Aligned `README.md`, `<title>`, and header claims with implemented behavior, added **How sources are verified** and **Limitations** sections, added Step 1 first-run explainer, bumped version to `3.0.0`, and added `CHANGELOG.md`.
