# FHIR EMR integration: what it means for this repo

Date: 2026-12-08. Master plan: `PLAN.md` in the proposed repo `VibeRounds-EMR-FHIR` (file `EMR_PLAN.md` until that repo exists). If this note and the master disagree, the master wins.
These rows are **not** part of this repo's "do next" order until the owner asks for one by id.

## The idea, so it stays intact
- **FHIR stack:** new FHIR R4 EMR, VCF, VCC-FHIR, the `fhir/` part of the Marketplace, case and cohort analytics.
- **CCIS side (already there):** EMR Enhancer, Clinical Intelligence Studio, native CCIS and `ccis-market/1`.
- **Coding:** SNOMED CT for everything except LOINC for labs (and vital signs) and RxNorm for drugs.
- **Data:** the EMR is the only writer of clinical records. It feeds de-identified rows into `fhir_*_emr` tables with the analytics apps' schema.
- **UI standard:** the case and cohort analytics apps.

## Rows for this repo
- [x] **EMR-1** Record that the stack coding rule replaces V-007 for new content: ICD-10 only as a read-side crosswalk from Marketplace modules. Existing ICD10 nodes are not deleted silently. Recorded as V-024 (`DECISIONS.md`).
- [x] **EMR-2** (retired by S6.22a, 2026-12-11: VCC offers nothing to the EMR) Signals API contract as part of T-070: input one patient's Bundle; output signals with rule id and version, matched, missing, evidence, review status.
- [ ] **EMR-3** `ui/` follows the analytics apps' tokens and layout.
- [ ] **EMR-4** Optional context reader for the `fhir_*_<batch>` tables (owner wants this schema). Needs an owner decision against V-001. Released connectomes stay as files.

Unchanged: signals are read-only; only reviewed rules fire.
