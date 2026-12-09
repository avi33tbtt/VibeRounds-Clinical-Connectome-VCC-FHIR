# Connectome slice contract (`connectome-slice/1`)
> **PROTOTYPE. Synthetic data only. Not for clinical use.** Programme row S6.13. Design: `program/CONNECTOME_SLICES.md` in the EMR repo. Code: `src/connectome/slice.js`. Example: `docs/examples/slice-fever.json`.

A slice is the part of the connectome that touches **one package** (a pathway, analytics package, disease module, profile, form or rule). It holds knowledge only, never patient data. Unknown fields are refused.

| Field | Meaning |
|---|---|
| `format`, `id`, `version`, `status` | `connectome-slice/1`; slice id (lower-case words, hyphens, dots); MAJOR.MINOR.PATCH; `draft` or `released` |
| `package` | `{id, type, version}` of the package it belongs to |
| `nodes` | things the slice talks about: `{kind, id, version, name}`; kinds `element`, `group`, `pathway`, `form`, `rule`, `analytics-spec`, `fhir-path`. Every relation end and every concept or requirement element must be listed here |
| `relations` | **the Marketplace relation format, unchanged** (`relation-set/1`, Market `scripts/relation-schema.js`): `id`, `relationType` (requires, signals, memberOf, measuredBy, involves), `from`, `to`, `rationale`, `source` (`authored`), `reviewStatus`, `version`, and `reviewer` plus `evidence` when reviewed. `coOccursWith` and derived relations are refused |
| `concepts` | per element, the codes that stand for it (SNOMED CT, LOINC, RxNorm only; `{system, code, version}`), so a matcher goes from a patient's code to an element. ICD and local codes are crosswalks in the Marketplace and are not slice content |
| `requirements` | what data the package needs: `{id, element, minReadings, maxIntervalHours?, note?}` |
| `checksum` | `sha256:` of the canonical bytes (keys sorted, no whitespace) of the slice without `checksum`; an edited slice with an old checksum is refused |

## Merging (`mergeSlices`)
An app merges the slices of its installed packages only.
- Same id and identical content: kept once.
- Same id, different content (another version of a relation, node or requirement): **reported in `conflicts` and left out**, never merged silently.
- One code given to two elements, or two versions of one code: a `code` conflict; that code is left out.
- The result lists the checksum of every slice used. Order of input does not change the result.
- Draft relations stay labelled `draft`; hiding them outside demo mode is the matcher's job (S6.14).

## Open points
- The relation rules are restated in `slice.js` (VCC does not import Marketplace code). The selftest pins the relation type table; a change to the Marketplace validator must be copied here.
- The example uses a demo LOINC code, not checked against a LOINC release (S0.10).
- Export of slices from a built connectome is S6.15; publishing next to a package is S7.11.
