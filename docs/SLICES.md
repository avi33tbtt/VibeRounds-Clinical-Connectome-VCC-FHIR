# Connectome slice contract (`connectome-slice/1`)
> **PROTOTYPE. Synthetic data only. Not for clinical use.** Programme row S6.13. Design: `program/CONNECTOME_SLICES.md` in the EMR repo. Code: `src/connectome/slice.js`. Example: `docs/examples/slice-fever.json`.

A slice is the part of the connectome that touches **one package** (a pathway, analytics package, disease module, profile, form or rule). It holds knowledge only, never patient data. Unknown fields are refused.

| Field | Meaning |
|---|---|
| `format`, `id`, `version`, `status` | `connectome-slice/1`; slice id (lower-case words, hyphens, dots); MAJOR.MINOR.PATCH; `draft` or `released` |
| `package` | `{id, type, version}` of the package it belongs to |
| `nodes` | things the slice talks about: `{kind, id, version, name}`; kinds `element`, `group`, `pathway`, `form`, `rule`, `analytics-spec`, `module`, `fhir-path`. Every relation end and every concept or requirement element must be listed here |
| `relations` | **the Marketplace relation format, unchanged** (`relation-set/1`, Market `scripts/relation-schema.js`): `id`, `relationType` (requires, signals, memberOf, measuredBy, involves), `from`, `to`, `rationale`, `source` (`authored`), `reviewStatus`, `version`, and `reviewer` plus `evidence` when reviewed. `coOccursWith` and derived relations are refused. A `signals` relation may also carry `when` (S5.09c1, decision D-10): extra conditions in a closed grammar (`all`, `any`, `not`; leaves `recency`, `form-completed` and, since S20.04b2, `value`: a LOINC result against a limit with a unit, `{ op: 'value', concept, cmp: lt|lte|gt|gte|eq|ne, value, unit }`; no record is false; a non-number, a result with a comparator such as "<5", another unit or no unit is unknown, never converted), checked by `src/connectome/when.js`; any other relation type with `when` is refused. `evaluateWhen(when, ctx)` there judges it as true, false or unknown (S5.09c2; the same meaning as VCF, no clock); the matcher uses it since S5.09c3 |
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

## Matcher (`src/connectome/matcher.js`, S6.14)
`match(merged, items, { demo, asOf, responses })`: merged slices and a patient's extracted items (`extractBundle().items`) in; `suggested`, `not-enough-data` (with `missing`: element, reason `absent`, `too-few-readings`, `interval-too-long` or `no-date`) or `no-match` out. By code, no LLM, no clock; the same input gives the same answer; nothing from the patient is copied into the result.
- **Draft relations are hidden unless `demo: true`**, and in demo mode every result that rests on one says `draft: true`.
- `signals` from an element the patient has (or a group it is `memberOf`): to an element, suggested when the patient lacks it; to a pathway, suggested when the pathway's `requires` are met, else not enough data. To an `analytics-spec` (S5.12c2a, Market S5.12c1): valid in a slice and kept, but the matcher says nothing about it; it is knowledge for the Case app. To a `module` (S5.12d2, Market S5.12d1, a Cohort disease module): the same, valid and kept, nothing suggested; a module only ever ends a `signals` relation.
- `requires` from an element the patient has: one reading is enough. A package's `requires` (pathway, rule, analytics-spec) use the slice `requirements` for that element (`minReadings`, `maxIntervalHours` between the newest readings).
- `when` on a `signals` relation (S5.09c3) replaces "the patient lacks it": true fires (a pathway's `requires` still apply), false is listed in `suppressed`, unknown in `gaps` (status `not-enough-data` if nothing else). Recency reads items of type `Observation` only; `asOf` and filled forms (`responses`) are given by the caller. Fixture: `fixtures/when/fever-dm2.slice.json`.
- Not judged: condition status (a resolved condition still counts; VCF triggers on active ones only), crosswalk codes, `involves`.
- Fixtures: `fixtures/slices/fever-profile.slice.json`, `fixtures/slices/dm2-htn.slice.json` (draft, synthetic, codes `demo-1` unchecked, S0.10), with `docs/examples/slice-fever.json`. The apps copy this file with provenance (S3.08a, S3.09a).

### `matchSpecs` (S3.08a): which analytics profile suits the data
`matchSpecs(merged, items, { demo })` reads `requires` relations from an `analytics-spec` (a Case or Cohort profile or template) to elements. A spec with all its elements in the patient's data is `complete`, with some `partial` (with `matched` and `missing`), with none it is left out. `status`: `suits`, `partly` or `no-matching-profile`. Same draft rule as `match`. Fixtures: `fixtures/slices/case-profile-{dm2,htn,dm2-htn}.slice.json`. Readings counts and recency are not judged here.

### Cohort module slices (S3.09a)
`fixtures/slices/cohort-module-{dm2,htn,dm2-htn}.slice.json`: one `analytics-spec` per installed Cohort disease module (`cohort.module.<key>`, package type `disease-module`) that `requires` the same elements as the Case profile of that key. Draft, synthetic, codes `demo-1` unchecked (S0.10). The Cohort `ckd` module has no slice: the encyclopedia has no CKD element yet, so a CKD patient matches no module until one is added in the Marketplace. The Cohort app copies these files with provenance.

## Exporting (S6.15)
`npm run update`, then `npm run export-slices -- --dir <Marketplace clone>`. One draft slice per connectome package that names a code an encyclopedia element is anchored on, written to `cache/slices/` with an `index.json`. Nothing is published (S7.11). `requirements` is empty until packages declare their data needs.
