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

## SNOMED CT

Not yet. T-021 adds the loader for your own licensed RF2 files plus a small demo subset. See `NOTICE.md`.
