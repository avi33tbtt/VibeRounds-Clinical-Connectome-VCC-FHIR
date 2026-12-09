# Terminology notes

Prototype. Demo content only.

## LOINC (T-020)

- Code: `src/terminology/loinc.js`. Demo data: `terminology/loinc-demo.json` (26 concepts for the DM2 + HTN milestone).
- **Demo status is `unverified`.** The demo subset was typed from memory. Every code passes the LOINC mod-10 check digit (so none is mistyped), but **display names and units are not checked against a LOINC release**. The units are example UCUM units taken from the sibling apps, not LOINC data.
- **To verify or extend:** download the LOINC release (free licence, loinc.org) and load its `Loinc.csv`:
  `loadLoincCsvFile('/path/Loinc.csv', { version: '2.78', codes: [...] })`. Concepts loaded that way take their status from the release (`ACTIVE` / `TRIAL` become `active`, anything else `inactive`) and pin the release version. Do not commit the release file (`.gitignore` covers `terminology/licensed/`; keep it there).
- Search: lowercase, every word must match; a synonym match scores above a name-word match above a substring match; ties go to the shorter (more general) name, then to the code. Exact code first.
- `toConcept(code)` returns a node that passes the concept contract (`docs/CONTRACTS.md` section 1).

## Versions (T-022)

- Every index has `system` and `version`; `index.lookup(code)` returns `{ system, version, entry }` (or `null`), and `toConcept(code)` pins that version in the node.
- `src/terminology/pins.js`: `checkPins(nodes, indexes)` compares each concept node's pinned version with the index now loaded for its system: `ok`, `version-changed`, `unknown-code` or `no-index`. It reports only; it never rewrites a node or an edge. A changed pin means a person looks at the edges of that concept again.

## SNOMED CT (T-021, part a)

- Code: `src/terminology/snomed.js`. Demo data: `terminology/snomed-demo.json` (13 concepts for DM2, hypertension, CKD, fever; status `unverified`).
- **The demo subset is not a SNOMED CT release.** Names are typed from memory and the is-a links are a simplified hierarchy for tests (the real one has more levels and parents). Every code passes the SNOMED check digit (Verhoeff) and the concept partition, which catches a mistyped digit and nothing else. No release is committed (NOTICE.md, V-006).
- Same shape as the LOINC index (`get`, `has`, `lookup`, `search`, `toConcept`), so `pins.js` works on it; plus `parents`, `children`, `ancestors`, `descendants` and `isA`. A concept with two parents is listed once under a shared ancestor, and a loop in the is-a links is refused when loading.
- Still to do in T-021: the loader for a user-supplied RF2 snapshot (part b).
