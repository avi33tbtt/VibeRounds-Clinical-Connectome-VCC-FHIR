# Proof of consumption (T-083, S8.11d)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

Question: can the two analytics apps read the released connectome and find their package links?

- `src/consumers/app-links.js`: `loadReleasedConnectome(file)` (refuses a file that fails `validateConnectome`) and `linksForConcept(connectome, conceptId)`. The Case app takes `analytic` packages keyed `case-*`; the Cohort app takes `disease-module` packages and `analytic` packages keyed `cohort-*`. Read-only; nothing else in this repo or any other is changed.
- Result on the real build (Marketplace commit `d42a0c3`, 123 nodes), checked 2026-12-11 by `node src/consumers/app-links.js --selftest`:

| Concept | Case analytics | Cohort (module + analytics) |
|---|---|---|
| DM2 (SNOMED 44054006) | **0** | 11 (modules `dm2`, `dm2-htn`; 9 `cohort-dm2-*`) |
| HTN (SNOMED 38341003) | **0** | 10 |

- The 0 for Case is real: no Case analytic names a DM2 or HTN code in the Marketplace today (the 12 gaps in `MARKETPLACE-CONCEPT-COVERAGE.md`). The adapter does not guess a link from names. It closes when Case analytics carry codes (S5.12c).
- Both apps already read the Marketplace and VCC slices themselves (Case S3.08, S3.10, S7.09b; Cohort S3.09, S3.11, S7.09c). This adapter shows the released connectome gives the same package metadata. No patch proposal is needed.
- A link here is package metadata, not a clinical relationship.
