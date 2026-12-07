# Reuse map (T-002)

What in the three source repos can be reused by VCC-FHIR, and how. Written by reading the files, not by running the apps.
Prototype, synthetic data only. All source content is **demo / unreviewed**; none of it is clinically validated.

## Sources read

| Repo | Commit read |
|---|---|
| Case app: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App | `07b64c65fbf597dc3c169c7aac3f61d0ca391e3e` |
| Cohort app: https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App | `7533914d0cb33e2e4125653257c15aa42a1bb148` |
| Marketplace: https://github.com/avi33tbtt/Vibe-Rounds---Marketplace | `1abc93115f622410cd859914cf70f96ad7f09650` |

Note: the Marketplace `fhir/manifest.json` pins older app commits (case `8a47ec1`, cohort `a4c393a`). The apps have moved on since. VCC must trust the **manifest sha256**, not the current app files, for Marketplace content.

Decision key: **COPY** = copy into `vendor/` (T-003) with provenance. **ADAPT** = write new code, borrowing the idea. **REFERENCE** = read only. **SKIP** = not needed.

## 1. Terminology

| File (repo) | Lines | What it does | Decision | Notes |
|---|---|---|---|---|
| `terminology.js` (case) | 336 | Demo dictionaries: 18 conditions (SNOMED), medications (RxNorm), 14 labs (LOINC), procedures, allergens, immunizations; 38 `RELATIONS` (`leads_to`, `treated_by`, `monitored_by`, `interacts_with`, `screened_by`); a small BFS graph (`neighbors`, `path`, `expand`) keyed by dictionary key, not code. Has `--selftest`. | **ADAPT** | File's own header says codes are "representative demo codes", unverified. Use as a **seed list of concept candidates** for the DM2/HTN demo subset (T-020/T-021), then verify each code. Relations are demo and have no evidence: they must enter VCC only as `proposed`, never `reviewed-clinical`. Do not copy the file: it is keyed by dictionary key and mixes data with graph code. The graph helper idea is re-done in T-053 keyed by `system\|code`. |
| `terminology.js` (cohort) | 330 | Same file minus the `ALLERGY_DRUGS` mapping. | **SKIP** | Case version is a superset. |
| `knowledge.js` (cohort) | 1785 | Monolith of four sections: terminology (same as above), `snomedQuery` (SNOMED query builder, API routes), `kgCohort` (cohort knowledge graph, Postgres), `enrichCandidates`, `fhirConnect` (FHIR server connector). Wired to Express and `pg`. | **REFERENCE** | Not importable as a module without the server stack. Borrow ideas only: `fhirConnect` (`guardUrl` URL safety, `signJwt` for backend auth, `normalizeAuth`) for T-080; `snomedQuery` for T-021 hierarchy queries. |
| `lab-ranges.js` (both, identical) | 411 | Reference ranges keyed by (LOINC, unit), sex/age bands, `resolveRange` priority (reviewer, source range, source flag, demo default, none), unit-mismatch guard, `--selftest`. Pure, no DB. | **COPY** | Useful for value comparisons in the Context Resolver (T-060). Its `RANGE_SEED` is flagged unreviewed (CD-8), so VCC must label any use of it "demo default". |

## 2. FHIR import / extraction

| File (repo) | Lines | What it does | Decision | Notes |
|---|---|---|---|---|
| `import-core.js` (case) | 341 | Pure parsing of JSON, NDJSON and Synthea CSV; `parseJsonText` (Bundle, array, single resource), `toEntries`, `summarize`, `readResources`. Browser + Node (UMD style). No FHIR-to-concept mapping. | **COPY** (parse helpers only) | Good fit for T-030 input handling. Concept extraction (Condition.code, Observation.code/value, etc.) is **not** here. |
| `server.js`, `synthetic.js`, `demo-pack.js` | n/a | Contain `resourceType` handling, stored into Postgres tables. **Not opened in detail.** | **REFERENCE** | T-030 writes a new in-memory extractor. If a bundle generator is useful for T-031 fixtures, inspect `synthetic.js` and `demo-pack.js` first (open question Q1). |

## 3. Patient graph and viewer

| File (repo) | Lines | What it does | Decision | Notes |
|---|---|---|---|---|
| `patient-graph.js` (case) | 139 | Builds one patient's graph from the case app's record shape + its `terminology` object. Nodes by kind; edges with `basis` (`record`, `terminology`, `co_timing`); explicitly says co-timing does not show causation. | **ADAPT** | The `basis` idea maps to VCC edge classes. Input shape is the case app's, so not reusable as-is. Keep the "timing is not causation" wording. |
| `patient-graph-view.js` (case) | 298 | Canvas graph viewer: deterministic force layout, drag, pan, zoom, filters per node/edge type, keyboard control, PNG/JSON export. Text-only drawing. Pure helpers testable without DOM. | **COPY** | Base for T-071. Needs a node/edge colour and label map for VCC edge classes and a provenance panel. Remove PNG/JSON export of patient data or keep it clearly labelled. |

## 4. Disease modules and pathways

| File (repo) | Lines | What it does | Decision | Notes |
|---|---|---|---|---|
| `disease-modules/dm2.json`, `htn.json`, `dm2-htn.json` (cohort) | 83 / 73 / 16 | Schema `vibe-rounds-disease-module/1`. Condition codes (SNOMED + ICD10), labs (LOINC + unit), drug classes (RxNorm), control bands, analytics list. `status: demo`. | **REFERENCE** | Same bytes are published in Marketplace `fhir/cohort/modules/`. VCC reads the Marketplace copy (checksum-verified), not the app copy. |
| `disease-module.js` (cohort) | 897 | Profile validation (`validateProfile`), SQL builders. | **SKIP** | Database oriented; VCC does not run analytics. Only the schema is useful. |
| `pathways.js` (cohort) | 585 | Care pathway **mining from patient data** (Postgres): stages, variants, gaps. Not the same thing as the Marketplace pathway definitions. | **SKIP** | Name clash to avoid. Marketplace "pathways" are templates (section 5). |
| `case-catalog.js`, `case-analytics.js` (case) | 2069 / 420 | Catalog of case analytics (SQL-based, ~43 ids found by grep) and the provider/result contracts. | **REFERENCE** | VCC links to analytic **ids**; it does not run them. Useful to know id, title, mode names. |

## 5. Marketplace content (the real input to VCC)

Read from the Marketplace repo (`fhir/`, checksum-verified by `fhir/manifest.json`, 9 files):

| Path | Role | Content |
|---|---|---|
| `fhir/case/pathways/{dm2-comprehensive,dm2-htn-cardiometabolic,htn-comprehensive}.json` | template | `key, title, status, appliesWhen{conditions[],minData[]}, steps[{analytic,params,modes,optional}], layout, narrative` |
| `fhir/case/profiles/{dm2,htn,dm2-htn}.json` | profile | `key, title, template, summary[], charts[], drillCodes` |
| `fhir/cohort/modules/{dm2,htn,dm2-htn}.json` | disease-module | As section 4. |

Other Marketplace files: `index.json` (`format`, `entries`: CCIS artefacts), `catalog.json` (`counts`: 61 entries = 26 CCIS + 35 FHIR; `sections`: CCIS, FHIR).

## 6. Findings that change the plan

1. **Analytics are referenced, not packaged.** The Marketplace FHIR section holds definitions (9 JSON files). Analytics appear as ids inside pathway `steps` and module `analytics` lists; their logic lives in the two apps' code. So VCC links to **analytic ids with a Marketplace package + step as provenance**. The README figures (17 case analytics, 15 cohort analytics) need reconciling with `catalog.json`'s 35 FHIR entries (open question Q2, answered in T-040/T-041).
2. **Concept coverage is mixed.** Pathways say `appliesWhen.conditions` as **free-text terms** ("diabetes", "dm2"), not codes. Only the cohort modules carry codes (SNOMED, ICD10, LOINC, RxNorm). T-041 must map terms to codes through the modules and report gaps; it must not guess.
3. **No terminology package type** in the Marketplace (M-002), so VCC publishes its own Connectome format (`vcc-fhir/connectome/1`).
4. **All demo codes are unverified.** Verify every SNOMED/LOINC code against a licensed source before treating it as correct.
5. ICD10 and RxNorm appear in the source data, but the plan names SNOMED CT and LOINC. VCC will **carry** ICD10/RxNorm codes as concepts (so medication classes and billing codes are not lost) without building terminology services for them in v1 (decision V-007 below).

## 7. Files T-003 will copy into `vendor/`

| Source | Vendor path | sha256 (first 16) |
|---|---|---|
| case `lab-ranges.js` | `vendor/case-app/lab-ranges.js` | `e608edca8a2463ce` |
| case `import-core.js` | `vendor/case-app/import-core.js` | `f57c470f33124ae2` |
| case `patient-graph-view.js` | `vendor/case-app/patient-graph-view.js` | `d3eb0104c3ba1bbd` |

Not copied: terminology, knowledge, disease-module, pathways, patient-graph (reasons above). Each vendored file gets a header comment (source repo, path, commit) and an entry in `vendor/PROVENANCE.json`.

## 8. Open questions (answered by later tasks, not guessed here)

- **Q1** Is there a reusable Bundle generator in `synthetic.js` / `demo-pack.js`? (T-031)
- **Q2** How do "17 case / 15 cohort analytics" relate to the 9 definition files and `catalog.json`'s 35 FHIR entries? (T-040, T-041)
- **Q3** Does `patient-graph-view.js` run unchanged on a VCC graph, or does the node-kind map need extending? (T-071)
