# VCC-FHIR: VibeRounds Clinical Connectome (FHIR edition) — PLAN & TRACKER

> **This file is the tracker.** Claude reads it, does the next task, ticks it, and hands back a zip.
> Prototype. Synthetic data only. Not for clinical use. No patient data, ever.

---

## 0. HOW TO USE THIS FILE (instructions for Claude, and for you)

**You (Avi) say:** `do next`  (or `run tests`, or `do task T-012`)

**Claude must, every session, in this order:**
1. **Clone first.** Clone this repo and every repo in §2 marked "needed now" (shallow: `git clone --depth 1 <url>`). If a clone fails, say so and stop; do not guess file contents.
2. **Read this file**, then `DECISIONS.md` and `CHANGES.md` in the repo (if present).
3. **Pick the next task:** the first unticked task in the **Fast-track order (§7A)**, or if §7A is finished or empty, the first unticked task in §7 (or the one you named). Do only that task.
4. **Size check.** Each task is tagged `S` (small) or `M` (medium). Never do anything bigger than `M` in one session. If the task turns out bigger, split it: replace it in §7 with sub-tasks (`T-012a`, `T-012b`), tick nothing, deliver only what is finished, and tell you.
5. **Do the work** under the rules in §4.
6. **Run the task's own check** (the "Done when" line). Report pass/fail honestly. Do not tick a task whose check failed.
7. **Update this file:** tick `[x]`, add date and one line under §8 Log, add any new decision to §6.
8. **Deliver a zip of only the changed/new files** (keeping their paths relative to repo root, including this PLAN.md), then **ask: "Run tests, or do next?"**
9. Stop. Do not start the next task unasked.

**You then:** unzip over the repo root, commit, push, and reply `do next` or `run tests`.

**If limits are tight:** reply `do next small` and Claude picks the next `S` task.

---

## 1. GOAL

Turn FHIR clinical data from any FHIR-enabled EMR into **contextual clinical intelligence** through a reusable, governed **Connectome**:

> EMR supplies patient context. The Connectome supplies the knowledge to interpret it.

```
FHIR EMR  →  Context Resolver  →  VCC Connectome  →  Signal Engine  →  read-only signals back to EMR
(Patient, Condition,             (concepts, typed     (deterministic,
 Observation, Medication…)        relationships,       reviewed rules only)
                                  Marketplace links)
```

**Not goals:** a new analytics engine; writing diagnoses/orders/medications to the EMR; AI-inferred clinical recommendations; replacing native CCIS.

### Two tracks (kept separate)
| Track | Purpose |
|---|---|
| Native CCIS | Governed internal format; native identifiers stay canonical internally. |
| **VCC-FHIR (this repo)** | Standards-oriented knowledge layer: FHIR + SNOMED CT + LOINC. Links to CCIS by explicit, versioned mappings only. |

---

## 2. REPOSITORIES

| Repo | Role | Needed |
|---|---|---|
| https://github.com/avi33tbtt/VibeRounds-Clinical-Connectome-VCC-FHIR | **This repo** (output goes here) | always |
| https://github.com/avi33tbtt/Vibe-Rounds---Marketplace | Source of published pathways/analytics; `fhir/` (case pathways, case profiles, cohort modules), `index.json`, `catalog.json`, `fhir/manifest.json` (sha256 per file), `refresh.json` (reviewed in-place refresh list for drafts). Live address: `https://avi33tbtt.github.io/Vibe-Rounds---Marketplace/` (once Pages is live), fallback `https://raw.githubusercontent.com/avi33tbtt/Vibe-Rounds---Marketplace/main/`; both configurable | now |
| https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App | Reuse: `terminology.js`, `patient-graph.js`, `patient-graph-view.js`, FHIR import, case analytics | now |
| https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App | Reuse: `terminology.js`, `knowledge.js`, `pathways.js`, `disease-modules/*.json` (dm2, htn, dm2-htn), `lab-ranges.js` | now |
| https://github.com/avi33tbtt/Vibe-Rounds---CCIS | Native CCIS format; only for mapping/projection later | later (Phase 8) |
| https://github.com/avi33tbtt/Vibe-Rounds---Clinical-Intelligence-Studio | Authoring/publishing conventions, validator ideas (`ccis-validator-graph.js`), `DECISIONS.md` | read-only reference |

**Claude: copy ideas and small modules; never edit other repos. If a reused file is needed, copy it into `vendor/` with a header comment giving source repo, path and commit.**

---

## 3. ARCHITECTURE (decided)

- **Stack:** Node ≥ 18, plain JavaScript (CommonJS), no framework, no database in v1. Same style as the sibling apps: each module has `--selftest`; `npm test` runs them all. Static HTML UI served by a tiny Node server.
- **Storage v1:** versioned JSON files in the repo (`connectome/`, `terminology/`, `signals/`). A released file never changes; change = new version (same rule as Marketplace).
- **Layers (folders):**
  - `src/terminology/`  SNOMED CT + LOINC loader and lookup (subset only)
  - `src/fhir/`         FHIR parsing, resource → concept extraction, FHIR version handling
  - `src/connectome/`   schema, builder, validator, graph store, publisher
  - `src/marketplace/`  reader for Marketplace `index.json` / `fhir/` packages (read-only)
  - `src/context/`      Context Resolver (patient bundle → resolved patient state)
  - `src/signals/`      deterministic Signal Engine (reviewed rules only)
  - `src/server/`       read-only HTTP API (+ later CDS Hooks)
  - `ui/`               explorer / builder / signal viewer
  - `fixtures/`         synthetic FHIR bundles only
  - `docs/`             contract specs

### Relationship classes (never mixed)
| Class | Source | Can trigger a signal? |
|---|---|---|
| `terminology` | SNOMED/LOINC hierarchy | No (context only) |
| `structural` | derived from Marketplace package metadata (e.g. analytics *requires* LOINC 4548-4) | No |
| `reviewed-clinical` | human-authored, with evidence, reviewer, version | **Yes, only if status = reviewed** |
| `proposed` | draft / machine-suggested | Never |

Every edge carries: `id, type, class, from, to, context, evidence[], provenance, status, version, createdBy, reviewedBy?`.
**Rule: co-occurrence of two concepts never creates a clinical relationship.**

### Signal safety (non-negotiable)
Signals are **read-only, explainable, deterministic**. Each signal states: rule id + version, inputs matched, inputs missing, evidence, review status. Output wording is "consider / information available", never an order. Nothing is written to the EMR.

### Connectome explorer & update (decided, see V-014 to V-017)
Visual browsing is a **core deliverable**, not a cosmetic extra (T-075 to T-079b).
- **The graph is a window into the Connectome, not the Connectome.** The versioned, validated JSON stays authoritative.
- **Never render everything at once.** Start from search or a grouped overview, expand neighbours step by step, hard cap on drawn nodes (default 150, with a visible "N more hidden, refine filters" notice). Graph/list toggle always available.
- **Four browsing modes:** Global overview, Concept explorer, Pathway explorer, Analytics explorer. Plus shortest path between two concepts and subgraph export.
- **Filters:** node type, relationship class (terminology / structural / reviewed-clinical / proposed), relationship type, and the **review filter: `Reviewed only` / `Show all`**.
- **Review filter is a view filter only.** It never changes what the Signal Engine may fire (V-004/V-013 still decide that).
- **Update from Marketplace:** an explicit *Update* action fetches the latest Marketplace content, verifies every checksum, shows what changed (added / changed / removed since last update), and rebuilds a **working connectome** in a gitignored `cache/`. It never overwrites `connectome/released/` (released files are immutable).
- **Marketplace value view:** every Marketplace package (CCIS pathways, elements, analytics; FHIR case pathways, case analytics, cohort modules, cohort analytics) listed with status, linked concepts, and gaps (packages with no concept links), so the whole Marketplace can be browsed in one place.

### Licensing
- LOINC: free licence; keep the required notice in `NOTICE.md`.
- SNOMED CT: licence-restricted. **Do not commit the SNOMED release.** Commit only a tiny synthetic/demo subset clearly marked, plus a loader that reads the user's own licensed RF2 files from a local path (Nepal is a SNOMED affiliate-eligible region, check your own licence before bundling anything).

---

## 4. RULES FOR EVERY TASK

1. Synthetic data only. No real patient data.
2. Every new module gets a `--selftest` and is added to `npm test`.
3. Every JSON contract has a version field (`"format": "vcc-fhir/<thing>/1"`) and a validator.
4. Hand-offs state exactly which files changed. Zip contains only those.
5. No silent scope growth. New ideas go to §9 Backlog, not into the current task.
6. Do not claim clinical validity. Demo content is labelled "draft / synthetic".
7. Prefer reuse (copy into `vendor/` with provenance) over rewriting.
8. Record non-obvious choices in `DECISIONS.md` (ID `V-001`, `V-002`…).

---

## 5. CONTRACTS TO DEFINE (in Phase 1)

- `vcc-fhir/concept/1`: `{system, code, display, version, status}`; id = `system|code`.
- `vcc-fhir/edge/1`: see §3.
- `vcc-fhir/connectome/1`: `{id, version, nodes[], edges[], sources[], checksum, status}`.
- `vcc-fhir/signal-rule/1`: `{format, id, version, status, title, appliesTo, when, output, evidence, provenance, createdBy, reviewedBy?}`; `when` is a small declarative JSON condition, **no code execution** (see docs/CONTRACTS.md §5; no missingWhen, V-012).
- `vcc-fhir/signal/1`: result object returned to the EMR.

---

## 6. DECISIONS LOG
(Claude appends here and in `DECISIONS.md`)

- V-001: Node/CommonJS, JSON-file storage, no DB in v1.
- V-002: First milestone limited to **Diabetes (DM2) + Hypertension (HTN)**, matching existing Marketplace FHIR content.
- V-003: VCC consumes Marketplace; it does not execute analytics. It links to them.
- V-004: Signals are read-only; only `reviewed` rules may fire.
- V-005: Other repos are never edited; reused code is copied to `vendor/` with provenance.
- V-006: SNOMED release is never committed; demo subset + user-supplied RF2 loader.
- V-007: ICD10 and RxNorm codes are carried as concepts (from Marketplace modules) but no terminology services are built for them in v1.
- V-009: Vendored files = provenance header + untouched source bytes; verify.js checks both the vendored sha256 and the source sha256 after the header. Refresh by re-running scripts/vendor-copy.js, never by hand.
- V-010: Node ids are `<system>|<code>` for concepts and `package|<type>|<key>` for packages. Edge class and status are paired (terminology/structural=derived; reviewed-clinical=reviewed|retired; proposed=proposed). Released connectomes may not contain proposed edges.
- V-012: No separate missingWhen field. A rule that reads concepts is reported with matched[] and missing[] by the engine; "not found" rules use an absent condition.
- V-013: The engine fires reviewed rules only. Draft rules fire only in an explicit demo mode and every signal carries ruleStatus. Retired rules never fire.
- V-018: The reader verifies both `fhir/manifest.json` files and every `index.json` artefact, fails closed (throws; non-strict mode hands out no content), refuses unsafe paths, and only serves bytes it has already verified. Same code reads a local clone or an HTTP base URL (raw GitHub works; Pages host is configurable).
- V-019: Analytic package keys are namespaced by family (`case-<id>`, `cohort-<id>`, underscores → hyphens) because case `dm2-complications` and cohort `dm2_complications` would collide (5 real collisions). Cohort analytics are linked to concepts at module level only; case analytics only where a profile's drillCodes name them. Monitoring `kind` lab/procedure is read as LOINC/SNOMED CT (assumption, flagged in the coverage doc).
- V-020: Package node types extended with `ccis-pathway`, `ccis-element`, `ccis-element-group`, `ccis-analytics-package`; package keys (only) may contain dots (`RE.packageKey`); one node per artefact id at its latest version (older versions listed); CCIS local/demo field codes create no concept nodes and are reported as gaps; signal rules still reference FHIR package types only. The 24 CCIS field codes marked "mapped" are local/demo, so they are treated as unmapped until T-084.
- V-014: Review state is derived per node/edge: `reviewed` (edge status reviewed, or package whose Marketplace status maps to reviewed in `mappings/review-state-map.json`), `proposed`, else `draft`. Unmapped Marketplace status = draft (fail-safe). `Reviewed only` keeps reviewed items plus derived edges whose package endpoints are all reviewed; pure terminology edges between concepts are kept and labelled. Today all Marketplace content is draft, so the view will show 0 reviewed packages and says so.
- V-015: Update-from-Marketplace is the only mutating action. It runs only with `--allow-refresh`, on localhost, and writes only under gitignored `cache/`. It never touches `connectome/released/` or any EMR. Fails closed on any checksum mismatch.
- V-016: The review toggle is a view filter only; it never changes which rules may fire. Default is `Show all` (draft items clearly labelled) and the choice is remembered.
- V-017: §7A fast-track order lets visual browsing come before terminology, FHIR extraction and signal work; those are deferred, not cancelled.
- V-022: Read-only deploy stub (`npm start`, /health + ui/) added ahead of T-070 for a Render check; T-070 stays open.
- V-021: Package-node `source` is the package's own file and checksum; a FHIR analytic (no file of its own) uses `fhir/manifest.json` and the manifest's sha256; the Marketplace commit is a required caller input.
- V-023: Structural edges are `uses` (module roles and package links, kind in `context.note`) except case-analytic drill codes, which are `reports-on`; one edge per source file; no cohort-analytic or CCIS concept edges.
- V-024: For new content the stack coding rule replaces V-007: SNOMED CT, LOINC for labs and vital signs, RxNorm for drugs. ICD-10 is only a read-side crosswalk from Marketplace modules; existing ICD10 nodes are kept, not deleted.
- V-025 (S6.06a): The builder returns a `draft` connectome (schema rule: checksum null) and the checksum separately, `checksumOf` in `src/connectome/builder.js`: sha256 of the canonical JSON (sorted keys, no whitespace) with `checksum` set to null. The publisher (T-054) writes that value into a released connectome and checks it with the same function. Concepts the Marketplace names but no demo index has are kept as nodes with version `unversioned` and status `unverified`.
- V-008: VCC links to analytic **ids** (with package+step provenance); it does not package or run analytics (finding from T-002).

---

## 7. TASK LIST

Legend: `S` small, `M` medium. `[ ]` open, `[x]` done, `[~]` superseded (do not run). "Done when" is the acceptance check.

### Phase 0: Scaffold
- [x] **T-001 (S)** Repo scaffold: `package.json` (name `vcc-fhir`, node>=18, `npm test`), folders from §3, `README.md` (prototype banner, what/why), `NOTICE.md` (LOINC notice, SNOMED statement), `DECISIONS.md`, `CHANGES.md`, `.gitattributes` (`* -text`), `.gitignore`. *Done when:* `npm test` runs and passes (empty suite).
- [x] **T-002 (S)** Read the 3 "needed now" repos and write `docs/REUSE-MAP.md`: for each reusable file, what it does, its inputs/outputs, what to copy, what to skip. *Done when:* every file listed has path + commit + decision (copy/skip/reference).
- [x] **T-003 (S)** Copy the 3 modules chosen in REUSE-MAP §7 (lab-ranges.js, import-core.js, patient-graph-view.js) into `vendor/` with provenance headers + `vendor/PROVENANCE.json` (repo, path, commit, sha256). *Done when:* selftest verifies every vendored file against its sha256.
- [x] **T-004 (S)** Plan revision (2026-12-07): add visual Connectome browsing, Update-from-Marketplace, and Reviewed-only / Show-all filter (new §3a, tasks T-044, T-045, T-055, T-056, T-075 to T-079b, §7A fast-track order, decisions V-014 to V-017). *Done when:* PLAN.md, DECISIONS.md, CHANGES.md updated and `npm test` still passes.

### Phase 1: Contracts
- [x] **T-010 (M)** Write `docs/CONTRACTS.md` and JSON Schemas for concept, edge, connectome (§5), plus `src/connectome/schema.js` validator. *Done when:* selftest accepts good fixtures and rejects ≥10 named bad cases (missing provenance, unknown class, `proposed` edge marked reviewed, etc.).
- [x] **T-011 (S)** Edge-class rules (class/status pairing already done in T-010): edge `type` allowed per class; `terminology`/`structural`/`proposed` edges cannot carry `reviewedBy`; `reviewed-clinical` requires evidence, reviewer and non-empty context. *Done when:* selftest covers each rule.
- [x] **T-012 (S)** Signal-rule + signal contracts and validator (`signal-rule/1`, `signal/1`); `when` grammar limited to: code present, code absent, value comparison, age range, recency window. *Done when:* selftest rejects any rule with free-form code/expressions.

### Phase 2: Terminology
- [x] **T-020 (M)** `src/terminology/loinc.js`: load a LOINC subset CSV/JSON, lookup by code, search by text. Ship a small **demo subset** (HbA1c 4548-4, glucose, creatinine, eGFR, BP panels 85354-9 / 8480-6 / 8462-4, lipids). *Done when:* selftest lookups + search pass.
- [x] **T-021 (M)** *(split 2026-12-10: a = index, demo subset, is-a queries; b = RF2 snapshot loader, tested on made-up RF2 files only)* `src/terminology/snomed.js`: loader for a user-supplied RF2 snapshot path (concepts, descriptions, IS-A relationships) → in-memory index; plus a tiny hand-made **demo subset** (DM2, HTN, CKD, related findings) clearly marked demo. Ancestor/descendant queries. *Done when:* selftest passes on demo subset; loader errors clearly if RF2 path missing.
- [x] **T-022 (S)** Terminology versioning: every concept lookup returns `{system, version}`; connectome nodes pin versions. *Done when:* selftest shows a version change is detected.
- [x] **T-023 (S)** Terminology → `terminology`-class edges generator (IS-A etc.) for chosen concept set. *Done when:* edges validate under T-010/T-011.

### Phase 3: FHIR layer
- [x] **T-030 (M)** `src/fhir/extract.js`: from a FHIR Bundle extract concepts (Condition.code, Observation.code + value, MedicationRequest, Procedure, Encounter dates) normalised to `system|code` with dates and values. Handle R4 first; record R4B/R5 differences in `docs/FHIR-VERSIONS.md`. *Done when:* selftest on synthetic DM2 + HTN bundles.
- [x] **T-031 (S)** `fixtures/`: 6 synthetic bundles (DM2 complete, DM2 missing HbA1c, DM2+HTN, HTN only, DM2 stale HbA1c, empty). Reuse generators from the two analytics apps where possible. *Done when:* all validate as FHIR Bundles (basic structural check).
- [x] **T-032 (S)** Concept-to-FHIR mapper data: for each demo concept, which FHIR resource/element/valueset carries it (`mappings/fhir-concept-map.json`). *Done when:* validator + selftest.

### Phase 4: Marketplace connector
- [x] **T-040 (M)** `src/marketplace/reader.js`: read Marketplace `index.json`, `catalog.json`, `fhir/manifest.json` from a local clone **or** the Pages URL; verify sha256 against manifest. *Done when:* selftest reads the real cloned Marketplace and verifies all FHIR files.
- [x] **T-041 (M)** `src/marketplace/concepts.js`: scan the 3 case pathways, 17 case analytics, 3 cohort modules, 15 cohort analytics and extract the clinical concepts/data elements each uses (LOINC/SNOMED where present; report where only local codes exist). *Done when:* `docs/MARKETPLACE-CONCEPT-COVERAGE.md` generated, listing coverage and gaps.
- [x] **T-041b (M)** Added 2026-12-07 (found in T-041: the 28 CCIS entries use local codes only and the package contract has no CCIS types). Scan the CCIS artefacts (pathways, elements, element groups, analytics packages): list each entry's local data-element codes and its references (pathway → elements → analytics), add them to the coverage doc as "local code only" gaps, and extend the package node contract with CCIS package types (e.g. `ccis-pathway`, `ccis-element`, `ccis-element-group`, `ccis-analytics-package`; regenerate schemas). Needed so T-076b can list all 28 CCIS and all FHIR packages in one Marketplace view. *Done when:* the coverage doc lists every CCIS entry; schema selftest accepts CCIS package nodes and rejects unknown types.
- [x] **T-042 (S)** Package nodes: create `package` nodes (pathway / analytic / module) with Marketplace id, version, checksum. *Note from T-040: the 17 case analytics and 15 cohort analytics are catalogue entries in `fhir/manifest.json`, not files, so they have no sha256 of their own; use the owning package's checksum plus the source commit, and say so in the node. Keys follow V-019 (`case-<id>` / `cohort-<id>`), see `extractConcepts().packages`. Note from T-041b: CCIS nodes come from `extractCcis().packages` (types `ccis-*`, V-020); the Marketplace repo commit that `source.commit` needs is not in `index.json`, so take it as an explicit `marketplaceCommit` input (from `git rev-parse` in a clone, or from the sync state in T-044).* *Done when:* nodes validate and checksums match the manifest.
- [x] **T-043 (M)** `structural` edge generator: package → concept (`uses`, `reports-on`). *Note from T-041b: package-to-package links (`extractCcis().links`: element, analytic, group, member, input, includes-pathway; `extractConcepts().links`: step, template, includes, module) also need edges; use `uses` with the link kind in `context.note` unless a new structural type is decided here (record it as a V-number). CCIS local codes create no concept edges (V-020).* Note from T-041: build edges from `extractConcepts().uses` (each record has `role`, `via`, optional `detail`); cohort analytics are linked at module level only, so keep `via: module:<key>` in the edge provenance and do not claim finer detail.* Deterministic and re-runnable. *Done when:* same input → byte-identical output (selftest).
- [x] **T-044 (M)** `src/marketplace/sync.js` (the **Update** engine): fetch the latest Marketplace `index.json`, `catalog.json`, `refresh.json`, `fhir/manifest.json` and every listed file from the Pages URL, the raw-GitHub fallback, or a local clone (`git pull`); write to `cache/marketplace/<timestamp>/` (add `cache/` to `.gitignore`); verify every sha256 against the index/manifest (a file listed in `refresh.json` is accepted only at its reviewed `to` checksum); write `cache/sync-state.json` (source, commit/etag if known, fetchedAt, counts). Fails closed: any mismatch → nothing is promoted, previous snapshot stays current. Reuses T-040 reader. *Done when:* selftest against a local fixture server/clone proves: first sync works; second sync with no change reports "up to date"; a changed file is picked up; a tampered file is rejected and the old snapshot is kept.
- [x] **T-045 (S)** `src/marketplace/diff.js`: compare two snapshots → per package `added | removed | changed (version, checksum, status)`; summary counts; stable JSON output. *Done when:* selftest covers add, remove, version bump, status change, no change.

### Phase 5: Connectome builder & store
- [x] **T-050 (M)** `src/connectome/builder.js`: assemble nodes + edges from T-023/T-042/T-043 into a `connectome/1` object; stable ordering; checksum. *Done when:* selftest builds DM2+HTN connectome twice with identical checksum.
- [x] **T-051 (S)** Identity resolution: same concept via different codes/versions, `system|code` normalisation, unresolved-concept report. *Done when:* selftest covers duplicate + unresolved cases.
- [ ] **T-052 (M)** `reviewed-clinical` authoring: add/edit `proposed` edges in a draft file; promote to `reviewed` only with evidence + reviewer id; every change appends to an audit log. *Done when:* selftest proves a proposed edge cannot reach published output.
- [x] **T-053 (S)** Graph queries: neighbours, path between concepts, "what packages relate to concept X", "what concepts does package Y use". *Done when:* selftests.
- [x] **T-054 (M)** Publisher: write `connectome/released/<id>/<version>.json` (immutable), index file, checksum; refuse overwrite. *Done when:* second publish of the same version fails; new version succeeds.
- [x] **T-055 (S)** Review-state model and filter in the graph query layer: every node and edge gets a derived `reviewState` (`reviewed | draft | proposed`), per V-014 and `mappings/review-state-map.json` (Marketplace status → review state; **unmapped status = draft**, fail-safe). Query functions take `reviewState: "reviewed" | "all"` and return `{items, hiddenCount}`. *Done when:* selftest on a fixture with a reviewed edge, a derived edge between draft packages, a proposed edge and an unknown Marketplace status: `reviewed` hides the right items and reports the hidden counts; `all` shows everything; unknown status is treated as draft.
- [x] **T-056 (S)** `scripts/update-connectome.js` (`npm run update`): sync (T-044) → diff (T-045) → rebuild the **working connectome** (T-050) into `cache/working/`; print the change summary. Never touches `connectome/released/`. *Done when:* selftest: no upstream change → identical checksum and "nothing new"; an upstream change → new working checksum plus a diff; released folder byte-identical before and after.

### Phase 6: Context Resolver + Signal Engine
- [x] **T-060 (M)** `src/context/resolver.js`: Bundle → resolved patient state: active conditions (mapped to connectome nodes), latest value + date per observation, med classes, encounter recency, **missing expected data** (from connectome `structural` edges). *Done when:* selftest on all 6 fixtures. Done (S6.09a, S6.09b): `missingExpected` lists lab and threshold concepts of the disease modules that name an active condition and have no observation.
- [x] **T-061 (M)** `src/signals/engine.js`: deterministic evaluation of `reviewed` rules only; returns `signal/1` with matched inputs, missing inputs, evidence, rule version. *Done when:* selftest: reviewed rule fires, proposed rule never fires, missing-data signal fires on "DM2 missing HbA1c".
- [x] **T-062 (S)** Seed demo rules (status `draft`, fired only in engine demo mode per V-013): HbA1c overdue (recency window), HbA1c missing, DM2+HTN → show cardiometabolic pathway link, cohort analytics available. *Done when:* each fixture produces the expected signal set (golden files).
- [x] **T-063 (S)** Signal explanation text generator (plain language, no imperatives; "consider/available"). *Done when:* golden-file test, plus a check that no output contains order-like verbs.
- [x] **T-064 (S)** Safety tests: engine never mutates input; unknown concepts produce "insufficient context", not a guess; draft rules are labelled in output. *Done when:* tests pass.

### Phase 7: API + UI
- [x] **T-070 (M)** `src/server/` read-only HTTP API: `POST /context` (bundle → state), `POST /signals` (bundle → signals), `GET /connectome`, `GET /concept/:system/:code`, `GET /health`. No write routes (the single opt-in exception is the refresh action in T-075, V-015). *Done when:* smoke test with all fixtures.
- [~] **T-071 (M)** *Superseded by T-075 to T-079b (visual browsing, split into smaller tasks, 2026-12-07).* Original: Graph explorer with search, neighbours coloured by edge class, click edge → provenance panel. Kept for history; do not run.
- [ ] **T-072 (M)** UI 2: **Signal viewer**: upload/paste a Bundle, see resolved state and signals with explanations and "why / what's missing". *Done when:* checklist passes with all fixtures.
- [ ] **T-073 (M)** UI 3: **Builder/review** screen for proposed → reviewed edges. *Done when:* checklist passes.
- [~] **T-074 (S)** Accessibility + clear banners ("prototype, synthetic, not for clinical use"). *Done when:* `docs/A11Y-CHECKLIST.md` passes.

#### Phase 7b: Connectome explorer (visual browsing, update, review filter)
Needs the working connectome from Phase 5 (see §7A for the shortest route). All checks go in `docs/UI-CHECK.md` (create it in T-076, add a section per task).
- [ ] **T-075 (M)** Explorer API (read-only, extends T-070): `GET /connectome/status` (source, last updated, counts by node type and review state, e.g. "0 of 28 packages reviewed"), `GET /graph/search?q=`, `GET /graph/neighbours?id=`, `GET /graph/path?from=&to=`, `GET /graph/packages`, `GET /graph/changes` (diff from last update). Every graph route accepts `reviewState=reviewed|all`, `nodeType=`, `edgeClass=`, `edgeType=`, `limit=`. **One opt-in write:** `POST /connectome/refresh` runs T-056; enabled only with `--allow-refresh`, bound to localhost, writes only under `cache/` (V-015). *Done when:* smoke test hits every route; refresh is 404/disabled without the flag; refresh with the flag changes only `cache/`.
- [ ] **T-076 (M)** UI list browser (first, no graph yet): tabs Concepts / Packages / Relationships as searchable tables; filters for node type, edge class, edge type; **review toggle `Reviewed only | Show all`** (default Show all, choice remembered, hidden-count shown); **Update button** with last-updated time, progress, and a result banner ("3 new, 1 changed, 0 removed" or "already up to date"); clear "draft / synthetic" labels. *Done when:* UI-CHECK section passes: toggle changes counts correctly; Update on a changed fixture upstream shows the change banner; tampered upstream shows an error and keeps the old data.
- [ ] **T-076b (S)** **Marketplace value view**: one page listing every Marketplace package (28 CCIS index entries = 26 artefact ids; FHIR 3 case pathways, 17 case analytics, 3 cohort modules, 15 cohort analytics) with type, version, status, review state, linked-concept count, and a "no concept links" gap flag; group by type; link to the package's node in the explorer; "changed since last update" badge. *Done when:* package count on screen equals the synced Marketplace counts; gap flags match `docs/MARKETPLACE-CONCEPT-COVERAGE.md`.
- [ ] **T-077 (M)** Graph canvas: Cytoscape.js (MIT) copied into `vendor/` from the npm tarball with version + sha256 in `vendor/PROVENANCE.json` (V-009 style, no CDN at runtime); search → show node → **expand neighbours on click**; colour by node type, line style by edge class, **draft/proposed items dashed or faded**; drawn-node cap with "N more hidden" notice; graph/list toggle; zoom, pan, fit; respects the review toggle and all filters from T-076. *Done when:* UI-CHECK section passes: HbA1c-style search (e.g. LOINC 4548-4) → expand → filters and review toggle change the picture; cap notice appears on a large expansion.
- [ ] **T-078 (S)** Detail panel + version history: click a node or edge → type, ids, system/code/display, relationship type, source → destination, class, **review status**, evidence, provenance, context conditions, version; for packages also Marketplace id, version, checksum and status; version history from stored snapshots (what changed between updates). *Done when:* UI-CHECK section passes for a concept, a package, a structural edge and a reviewed-clinical edge.
- [ ] **T-079 (M)** Four browsing modes on top of T-053 queries: **Global** (grouped overview: concepts / pathways / case analytics / cohort analytics), **Concept explorer** (search, expand), **Pathway explorer** (pathway → concepts → monitoring → analytics), **Analytics explorer** (which concepts and pathways an analytic uses). *Done when:* UI-CHECK section passes for all four modes on the DM2 + HTN connectome.
- [ ] **T-079b (S)** Shortest-path between two concepts (uses `/graph/path`, shows edge classes along the path) and **export** of the current subgraph (JSON in `vcc-fhir/connectome/1` shape marked `draft`, plus CSV edge list). *Done when:* path test on known fixture pairs; exported JSON validates under `schema.js`.

### Phase 8: EMR integration & proof
- [ ] **T-080 (M)** FHIR client (read-only): fetch a patient's data from a FHIR base URL (SMART-style token placeholder, no secrets in repo); test against a public HAPI test server **or** a local fixture server. *Done when:* end-to-end: server → resolver → signals.
- [ ] **T-081 (M)** CDS Hooks service wrapper (`/cds-services`, `patient-view` hook returning cards from signals; read-only). *Done when:* validates against the CDS Hooks response shape using a sample prefetch.
- [x] **T-082 (S)** `docs/EMR-INTEGRATION.md`: how a FHIR EMR (A/B/C) connects, FHIR-version and profile caveats, what is *not* supported.
- [~] **T-083 (M)** Proof of consumption: show both analytics apps can read the published connectome (adapter file + selftest in this repo; **no edits to the other repos**, only a documented patch proposal). *Done when:* adapter loads released connectome and returns package links for DM2/HTN.
- [~] **T-084 (S)** CCIS mapping stub: `mappings/ccis-vcc-map.json` linking native CCIS ids to FHIR concepts (versioned, explicit). *Done when:* validates; no change to CCIS repo.

### Phase 9: Release
- [ ] **T-090 (S)** Full test run, fix failures, tidy README, record known limits in `docs/KNOWN-LIMITS.md`.
- [ ] **T-091 (S)** Tag `v0.1.0-demo`, write `CHANGES.md` entry, publish first connectome release (DM2 + HTN).

### 7A. Fast-track order (shortest route to visual browsing + Update + filter)
Claude follows this order first (§0 step 3). Tasks keep their original ids; skipped Phase 2, 3 and 6 work is **deferred, not cancelled**. Terminology tasks (T-020 to T-023) later enrich the same connectome with display names and IS-A edges.

`T-040 → T-041 → T-041b → T-042 → T-043 → T-050 → T-053 → T-055 → T-044 → T-045 → T-056 → T-075 → T-076 → T-076b → T-077 → T-078 → T-079 → T-079b`

After T-076 you can already browse the whole Marketplace as lists with Update and Reviewed-only / Show all. After T-077 you can browse it visually.
Edit this list to change the order; when it is empty, Claude returns to §7 order.

---

## 8. LOG
(Claude adds one line per finished task: date, task id, files changed, test result)

| Date | Task | Result | Notes |
|---|---|---|---|
| 2026-12-07 | T-001 | pass | Scaffold; `npm test` runs (0 selftests registered). |
| 2026-12-07 | T-002 | pass | Added docs/REUSE-MAP.md. Findings: analytics are referenced by id, not packaged; pathways use free-text condition terms. T-003 will vendor 3 files. |
| 2026-12-07 | T-003 | pass | Vendored 3 files from case app commit 0e569a3 via scripts/vendor-copy.js; vendor/verify.js selftest registered (npm test: 1 selftest). |
| 2026-12-07 | T-010 | pass | schema.js validator (concept, package node, edge, connectome), generated JSON Schemas, docs/CONTRACTS.md + 3 examples; selftest has 28 bad cases. Class/status pairing already enforced; T-011 keeps the remaining class rules. |
| 2026-12-07 | T-011 | pass | Class rules in schema.js: type per class, origin per class, reviewer/evidence/context for reviewed-clinical. Selftest now 42 bad cases + full class x type x status matrix. CONTRACTS.md updated. |
| 2026-12-07 | T-012 | pass | src/signals/rule-schema.js: signal-rule/1 + signal/1 validators, closed condition grammar, order-wording check; selftest 44 bad cases. CONTRACTS.md §5-6, 2 schemas, 2 examples. missingWhen replaced by automatic matched/missing report (V-012). |
| 2026-12-07 | T-004 | pass | Plan revision only (no code): visual explorer, Update-from-Marketplace, review filter. Added §3a, §7A, T-044/045/055/056/075-079b; T-071 superseded; V-014 to V-017. `npm test` unchanged. |
| 2026-12-07 | T-040 | pass | src/marketplace/reader.js (local + HTTP, sha256 for 9 FHIR files and 28 artefacts, tamper/missing/unsafe-path/format cases). Checked against the real clone (9 + 28 verified) and live raw GitHub URL. Selftest skips the real-clone part if no clone is found (set VCC_MARKETPLACE_DIR). |
| 2026-12-07 | T-041 | pass | src/marketplace/concepts.js + scripts/gen-concept-coverage.js; generated docs/MARKETPLACE-CONCEPT-COVERAGE.md. Real Marketplace: 41 FHIR packages, 51 concepts (LOINC 10, SNOMED 10, ICD-10 18, RxNorm 13), 15 gaps, 0 integrity problems. Added T-041b (CCIS scan + contract types). |
| 2026-12-07 | T-041b | pass | src/marketplace/ccis.js scans the 28 CCIS entries (26 artefact ids, 50 links, 24 local field codes, 0 standard, 20 gaps, 0 problems); schema.js gains 4 `ccis-*` package types + dotted package keys (3 new bad cases, 45 total); CONTRACTS.md and regenerated schemas; coverage doc now has a CCIS section. |
| 2026-12-07 | T-042 | pass | src/marketplace/package-nodes.js: `buildPackageNodes(mp, {marketplaceCommit})` -> 67 validated package nodes on the real Marketplace (41 FHIR + 26 CCIS), checksums re-checked against manifest/index; meta keeps Marketplace status for T-055. Analytics point at `fhir/manifest.json` (V-021). `readCloneCommit` added. |
| 2026-12-07 | (deploy stub) | pass | Not a plan task, done on owner request: src/server/app.js, ui/index.html, `npm start`, docs/DEPLOY-RENDER.md (V-022). T-070 still open. |
| 2026-12-07 | T-043 | pass | src/connectome/structural-edges.js: 175 structural edges on the real Marketplace (69 package->concept, 106 package->package), byte-identical on re-run, validates as a draft connectome with the 67 package nodes + 51 concepts. Selftest has a mini Marketplace plus real-clone checks. V-023. |

---

## 9. BACKLOG (not in scope yet)
- Require reviewer different from author (two-person review) once more than one person authors
- SMART on FHIR launch flow and auth hardening
- FHIR Subscriptions for event-driven evaluation
- More diseases beyond DM2/HTN (CKD first, to match Marketplace `ckd`)
- Terminology as a Marketplace artefact type (blocked by Marketplace M-002)
- FHIR R5 profile coverage
- VCC-CCIS edition (internal, uses same engine)
- Clinician review workflow with real identity

---

## 10. QUICK COMMANDS FOR YOU
- `do next`: next task
- `do next small`: next `S` task
- `do task T-0xx`: specific task
- `run tests`: run `npm test`, report, no new work
- `split T-0xx`: break a task into smaller pieces
- `status`: summarise ticked/unticked per phase

---

## FHIR EMR plan (added 2026-12-08)
A FHIR R4 EMR is planned beside this work. See [`FHIR_EMR_INTEGRATION.md`](FHIR_EMR_INTEGRATION.md). It does not change the task order in this file.
