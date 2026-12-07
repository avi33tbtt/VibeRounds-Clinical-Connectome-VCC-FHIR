# VCC-FHIR: VibeRounds Clinical Connectome (FHIR edition) — PLAN & TRACKER

> **This file is the tracker.** Claude reads it, does the next task, ticks it, and hands back a zip.
> Prototype. Synthetic data only. Not for clinical use. No patient data, ever.

---

## 0. HOW TO USE THIS FILE (instructions for Claude, and for you)

**You (Avi) say:** `do next`  (or `run tests`, or `do task T-012`)

**Claude must, every session, in this order:**
1. **Clone first.** Clone this repo and every repo in §2 marked "needed now" (shallow: `git clone --depth 1 <url>`). If a clone fails, say so and stop; do not guess file contents.
2. **Read this file**, then `DECISIONS.md` and `CHANGES.md` in the repo (if present).
3. **Pick the first unticked task** in §7 (or the one you named). Do only that task.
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
| https://github.com/avi33tbtt/Vibe-Rounds---Marketplace | Source of published pathways/analytics; `fhir/` (case pathways, case profiles, cohort modules), `index.json`, `catalog.json`, `fhir/manifest.json` (sha256 per file) | now |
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
- V-014: Demo terminology subsets have status unverified. Concepts loaded from an official release take their status from it and pin its version. Search ties go to the shorter name, then the code.
- V-008: VCC links to analytic **ids** (with package+step provenance); it does not package or run analytics (finding from T-002).

---

## 7. TASK LIST

Legend: `S` small, `M` medium. `[ ]` open, `[x]` done. "Done when" is the acceptance check.

### Phase 0: Scaffold
- [x] **T-001 (S)** Repo scaffold: `package.json` (name `vcc-fhir`, node>=18, `npm test`), folders from §3, `README.md` (prototype banner, what/why), `NOTICE.md` (LOINC notice, SNOMED statement), `DECISIONS.md`, `CHANGES.md`, `.gitattributes` (`* -text`), `.gitignore`. *Done when:* `npm test` runs and passes (empty suite).
- [x] **T-002 (S)** Read the 3 "needed now" repos and write `docs/REUSE-MAP.md`: for each reusable file, what it does, its inputs/outputs, what to copy, what to skip. *Done when:* every file listed has path + commit + decision (copy/skip/reference).
- [x] **T-003 (S)** Copy the 3 modules chosen in REUSE-MAP §7 (lab-ranges.js, import-core.js, patient-graph-view.js) into `vendor/` with provenance headers + `vendor/PROVENANCE.json` (repo, path, commit, sha256). *Done when:* selftest verifies every vendored file against its sha256.

### Phase 1: Contracts
- [x] **T-010 (M)** Write `docs/CONTRACTS.md` and JSON Schemas for concept, edge, connectome (§5), plus `src/connectome/schema.js` validator. *Done when:* selftest accepts good fixtures and rejects ≥10 named bad cases (missing provenance, unknown class, `proposed` edge marked reviewed, etc.).
- [x] **T-011 (S)** Edge-class rules (class/status pairing already done in T-010): edge `type` allowed per class; `terminology`/`structural`/`proposed` edges cannot carry `reviewedBy`; `reviewed-clinical` requires evidence, reviewer and non-empty context. *Done when:* selftest covers each rule.
- [x] **T-012 (S)** Signal-rule + signal contracts and validator (`signal-rule/1`, `signal/1`); `when` grammar limited to: code present, code absent, value comparison, age range, recency window. *Done when:* selftest rejects any rule with free-form code/expressions.

### Phase 2: Terminology
- [x] **T-020 (M)** `src/terminology/loinc.js`: load a LOINC subset CSV/JSON, lookup by code, search by text. Ship a small **demo subset** (HbA1c 4548-4, glucose, creatinine, eGFR, BP panels 85354-9 / 8480-6 / 8462-4, lipids). *Done when:* selftest lookups + search pass.
- [ ] **T-021 (M)** `src/terminology/snomed.js`: loader for a user-supplied RF2 snapshot path (concepts, descriptions, IS-A relationships) → in-memory index; plus a tiny hand-made **demo subset** (DM2, HTN, CKD, related findings) clearly marked demo. Ancestor/descendant queries. *Done when:* selftest passes on demo subset; loader errors clearly if RF2 path missing.
- [ ] **T-022 (S)** Terminology versioning: every concept lookup returns `{system, version}`; connectome nodes pin versions. *Done when:* selftest shows a version change is detected.
- [ ] **T-023 (S)** Terminology → `terminology`-class edges generator (IS-A etc.) for chosen concept set. *Done when:* edges validate under T-010/T-011.

### Phase 3: FHIR layer
- [ ] **T-030 (M)** `src/fhir/extract.js`: from a FHIR Bundle extract concepts (Condition.code, Observation.code + value, MedicationRequest, Procedure, Encounter dates) normalised to `system|code` with dates and values. Handle R4 first; record R4B/R5 differences in `docs/FHIR-VERSIONS.md`. *Done when:* selftest on synthetic DM2 + HTN bundles.
- [ ] **T-031 (S)** `fixtures/`: 6 synthetic bundles (DM2 complete, DM2 missing HbA1c, DM2+HTN, HTN only, DM2 stale HbA1c, empty). Reuse generators from the two analytics apps where possible. *Done when:* all validate as FHIR Bundles (basic structural check).
- [ ] **T-032 (S)** Concept-to-FHIR mapper data: for each demo concept, which FHIR resource/element/valueset carries it (`mappings/fhir-concept-map.json`). *Done when:* validator + selftest.

### Phase 4: Marketplace connector
- [ ] **T-040 (M)** `src/marketplace/reader.js`: read Marketplace `index.json`, `catalog.json`, `fhir/manifest.json` from a local clone **or** the Pages URL; verify sha256 against manifest. *Done when:* selftest reads the real cloned Marketplace and verifies all FHIR files.
- [ ] **T-041 (M)** `src/marketplace/concepts.js`: scan the 3 case pathways, 17 case analytics, 3 cohort modules, 15 cohort analytics and extract the clinical concepts/data elements each uses (LOINC/SNOMED where present; report where only local codes exist). *Done when:* `docs/MARKETPLACE-CONCEPT-COVERAGE.md` generated, listing coverage and gaps.
- [ ] **T-042 (S)** Package nodes: create `package` nodes (pathway / analytic / module) with Marketplace id, version, checksum. *Done when:* nodes validate and checksums match the manifest.
- [ ] **T-043 (M)** `structural` edge generator: package → concept (`uses`, `reports-on`). Deterministic and re-runnable. *Done when:* same input → byte-identical output (selftest).

### Phase 5: Connectome builder & store
- [ ] **T-050 (M)** `src/connectome/builder.js`: assemble nodes + edges from T-023/T-042/T-043 into a `connectome/1` object; stable ordering; checksum. *Done when:* selftest builds DM2+HTN connectome twice with identical checksum.
- [ ] **T-051 (S)** Identity resolution: same concept via different codes/versions, `system|code` normalisation, unresolved-concept report. *Done when:* selftest covers duplicate + unresolved cases.
- [ ] **T-052 (M)** `reviewed-clinical` authoring: add/edit `proposed` edges in a draft file; promote to `reviewed` only with evidence + reviewer id; every change appends to an audit log. *Done when:* selftest proves a proposed edge cannot reach published output.
- [ ] **T-053 (S)** Graph queries: neighbours, path between concepts, "what packages relate to concept X", "what concepts does package Y use". *Done when:* selftests.
- [ ] **T-054 (M)** Publisher: write `connectome/released/<id>/<version>.json` (immutable), index file, checksum; refuse overwrite. *Done when:* second publish of the same version fails; new version succeeds.

### Phase 6: Context Resolver + Signal Engine
- [ ] **T-060 (M)** `src/context/resolver.js`: Bundle → resolved patient state: active conditions (mapped to connectome nodes), latest value + date per observation, med classes, encounter recency, **missing expected data** (from connectome `structural` edges). *Done when:* selftest on all 6 fixtures.
- [ ] **T-061 (M)** `src/signals/engine.js`: deterministic evaluation of `reviewed` rules only; returns `signal/1` with matched inputs, missing inputs, evidence, rule version. *Done when:* selftest: reviewed rule fires, proposed rule never fires, missing-data signal fires on "DM2 missing HbA1c".
- [ ] **T-062 (S)** Seed demo rules (status `draft`, fired only in engine demo mode per V-013): HbA1c overdue (recency window), HbA1c missing, DM2+HTN → show cardiometabolic pathway link, cohort analytics available. *Done when:* each fixture produces the expected signal set (golden files).
- [ ] **T-063 (S)** Signal explanation text generator (plain language, no imperatives; "consider/available"). *Done when:* golden-file test, plus a check that no output contains order-like verbs.
- [ ] **T-064 (S)** Safety tests: engine never mutates input; unknown concepts produce "insufficient context", not a guess; draft rules are labelled in output. *Done when:* tests pass.

### Phase 7: API + UI
- [ ] **T-070 (M)** `src/server/` read-only HTTP API: `POST /context` (bundle → state), `POST /signals` (bundle → signals), `GET /connectome`, `GET /concept/:system/:code`, `GET /health`. No write routes. *Done when:* smoke test with all fixtures.
- [ ] **T-071 (M)** UI 1: **Graph explorer** (reuse `patient-graph-view.js` approach): search concept, see neighbours coloured by edge class, click edge → provenance/evidence panel. *Done when:* manual checklist in `docs/UI-CHECK.md` passes.
- [ ] **T-072 (M)** UI 2: **Signal viewer**: upload/paste a Bundle, see resolved state and signals with explanations and "why / what's missing". *Done when:* checklist passes with all fixtures.
- [ ] **T-073 (M)** UI 3: **Builder/review** screen for proposed → reviewed edges. *Done when:* checklist passes.
- [ ] **T-074 (S)** Accessibility + clear banners ("prototype, synthetic, not for clinical use"). *Done when:* `docs/A11Y-CHECKLIST.md` passes.

### Phase 8: EMR integration & proof
- [ ] **T-080 (M)** FHIR client (read-only): fetch a patient's data from a FHIR base URL (SMART-style token placeholder, no secrets in repo); test against a public HAPI test server **or** a local fixture server. *Done when:* end-to-end: server → resolver → signals.
- [ ] **T-081 (M)** CDS Hooks service wrapper (`/cds-services`, `patient-view` hook returning cards from signals; read-only). *Done when:* validates against the CDS Hooks response shape using a sample prefetch.
- [ ] **T-082 (S)** `docs/EMR-INTEGRATION.md`: how a FHIR EMR (A/B/C) connects, FHIR-version and profile caveats, what is *not* supported.
- [ ] **T-083 (M)** Proof of consumption: show both analytics apps can read the published connectome (adapter file + selftest in this repo; **no edits to the other repos**, only a documented patch proposal). *Done when:* adapter loads released connectome and returns package links for DM2/HTN.
- [ ] **T-084 (S)** CCIS mapping stub: `mappings/ccis-vcc-map.json` linking native CCIS ids to FHIR concepts (versioned, explicit). *Done when:* validates; no change to CCIS repo.

### Phase 9: Release
- [ ] **T-090 (S)** Full test run, fix failures, tidy README, record known limits in `docs/KNOWN-LIMITS.md`.
- [ ] **T-091 (S)** Tag `v0.1.0-demo`, write `CHANGES.md` entry, publish first connectome release (DM2 + HTN).

---

## 8. LOG
(Claude adds one line per finished task: date, task id, files changed, test result)

| Date | Task | Result | Notes |
|---|---|---|---|
| 2026-12-07 | T-001 | pass | Scaffold; `npm test` runs (0 selftests registered). |
| 2026-12-07 | T-002 | pass | Added docs/REUSE-MAP.md. Findings: analytics are referenced by id, not packaged; pathways use free-text condition terms. T-003 will vendor 3 files. |
| 2026-12-07 | T-003 | pass | Vendored 3 files from case app commit 07b64c6 via scripts/vendor-copy.js; vendor/verify.js selftest registered (npm test: 1 selftest). |
| 2026-12-07 | T-010 | pass | schema.js validator (concept, package node, edge, connectome), generated JSON Schemas, docs/CONTRACTS.md + 3 examples; selftest has 28 bad cases. Class/status pairing already enforced; T-011 keeps the remaining class rules. |
| 2026-12-07 | T-011 | pass | Class rules in schema.js: type per class, origin per class, reviewer/evidence/context for reviewed-clinical. Selftest now 42 bad cases + full class x type x status matrix. CONTRACTS.md updated. |
| 2026-12-07 | T-012 | pass | src/signals/rule-schema.js: signal-rule/1 + signal/1 validators, closed condition grammar, order-wording check; selftest 44 bad cases. CONTRACTS.md §5-6, 2 schemas, 2 examples. missingWhen replaced by automatic matched/missing report (V-012). |
| 2026-12-07 | T-020 | pass | src/terminology/loinc.js + terminology/loinc-demo.json (26 concepts, all pass LOINC check digit; names/units unverified) + Loinc.csv loader for the real release; docs/TERMINOLOGY.md. |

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
