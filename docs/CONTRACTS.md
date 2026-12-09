# VCC-FHIR contracts (T-010)

Prototype, synthetic data only. Not for clinical use.

The authoritative checks are in `src/connectome/schema.js` (`validateNode`, `validateEdge`, `validateConnectome`). The files in `docs/schemas/` are JSON Schema (2020-12) **generated** from the same constants (`node scripts/gen-schemas.js`); the selftest fails if they drift. JSON Schema cannot express the cross-field rules below, so use the JS validator.

All objects are **strict**: unknown properties are errors. Errors are `{ code, path, message }`.

Valid examples (validated by the selftest): `docs/examples/concept.json`, `docs/examples/edge-reviewed-clinical.json`, `docs/examples/connectome-draft.json`.

## 1. Concept node (`vcc-fhir/concept/1`)

| Field | Rule |
|---|---|
| `id` | Must equal `<system>\|<code>`, e.g. `http://loinc.org\|4548-4` (the FHIR canonical form). |
| `kind` | `"concept"` |
| `system` | One of: SNOMED CT `http://snomed.info/sct`, LOINC `http://loinc.org`, ICD-10 `http://hl7.org/fhir/sid/icd-10`, RxNorm `http://www.nlm.nih.gov/research/umls/rxnorm` (V-007: ICD-10 and RxNorm are carried, not served). |
| `code` | Non-empty, no whitespace, no `\|`, max 64. |
| `display` | Non-empty, max 300. |
| `version` | Terminology release the code was read from (string). Demo subsets use `demo-1`. |
| `status` | `active`, `inactive`, or `unverified` (code not yet checked against a licensed source; all demo codes are `unverified`). |

## 2. Package node (`vcc-fhir/package-node/1`)

A Marketplace item that the Connectome links to (V-008: linked by id, never run).

| Field | Rule |
|---|---|
| `id` | Must equal `package\|<packageType>\|<key>`. |
| `kind` | `"package"` |
| `packageType` | FHIR section: `pathway`, `analytic`, `disease-module`, `profile`. CCIS market (T-041b): `ccis-pathway`, `ccis-element`, `ccis-element-group`, `ccis-analytics-package`. |
| `key` | Lowercase letters, digits, hyphens, and dots (dots are allowed for package keys only, because CCIS ids look like `dm.glycaemic-monitoring`). FHIR analytic keys are namespaced `case-<id>` / `cohort-<id>` (V-019). |
| `title`, `version` | `version` may be `null` when the source file has none. |
| `source` | `{ repo, path, commit (40 hex), sha256 (64 hex) }`. `commit` is the Marketplace commit the package was read from (supplied by the caller, it is not in `index.json`). `sha256` is the verified checksum of `path`. A FHIR analytic (case or cohort) has no file of its own, it is a catalogue entry, so its `path` is `fhir/manifest.json` and its `sha256` is the manifest's (V-021). |

## 3. Edge (`vcc-fhir/edge/1`)

Required: `id, type, class, from, to, context, evidence, provenance, status, version, createdBy`. Optional: `reviewedBy`.

| Field | Rule |
|---|---|
| `type` | `is-a`; `uses`, `reports-on`, `requires-data`, `applies-to`; `associated-with`, `monitored-by`, `treated-by`, `leads-to`, `risk-factor-for`, `interacts-with`, `screened-by`. |
| `class` | `terminology`, `structural`, `reviewed-clinical`, `proposed` (never mixed; only `reviewed-clinical` can fire a signal). |
| `from`, `to` | Node ids. Must differ (no self-loop). Inside a connectome both must exist. |
| `context` | Object with optional `condition`, `population`, `setting`, `note` (strings). May be `{}` for derived edges. |
| `evidence` | Array of `{ type, ref, note? }`; `type` is `guideline`, `publication`, `marketplace-package`, `terminology`, `expert-opinion`, `other`. |
| `provenance` | `{ origin, source, sourceVersion?, sourceSha256? }`; `origin` is `terminology-release`, `marketplace-package`, `human-authored`, `machine-suggested`. No timestamps, so generated edges are byte-reproducible. |
| `status` | `derived`, `proposed`, `reviewed`, `retired`, paired with class (below). |
| `version` | Integer >= 1. |
| `createdBy`, `reviewedBy` | Non-empty strings. |

**Class and status pairing (enforced now):**

| Class | Allowed status |
|---|---|
| `terminology` | `derived` |
| `structural` | `derived` |
| `reviewed-clinical` | `reviewed`, `retired` |
| `proposed` | `proposed` |

**Class rules (enforced, T-011):**

| Class | Allowed `type` | Allowed `provenance.origin` | `reviewedBy` | Also required |
|---|---|---|---|---|
| `terminology` | `is-a` | `terminology-release` | not allowed | |
| `structural` | `uses`, `reports-on`, `requires-data`, `applies-to` | `marketplace-package` | not allowed | |
| `reviewed-clinical` | `associated-with`, `monitored-by`, `treated-by`, `leads-to`, `risk-factor-for`, `interacts-with`, `screened-by` | `human-authored` | **required** (also when `retired`) | at least one `evidence` entry; non-empty `context` |
| `proposed` | same clinical types | `human-authored` or `machine-suggested` | not allowed | |

So a machine-suggested edge can never be labelled `reviewed-clinical`, and a derived edge can never look human-reviewed.
Not enforced: that the reviewer differs from the author (single-developer prototype; see PLAN backlog).

**How the Marketplace becomes structural edges (T-043, `src/connectome/structural-edges.js`, V-023):**

| Edge | Type | Read from | `context.note` |
|---|---|---|---|
| module -> concept (condition, lab, drug class, monitoring, complication, threshold) | `uses` | the module's own file | `role: <roles>`; roles that share a module, concept and source merge into one edge |
| case analytic -> concept (drill code) | `reports-on` | the case **profile** file that names the code (the analytic has no file); one edge per profile | `role: drill-code; detail: <source>` |
| package -> package (step, template, includes, module, element, analytic, group, member, input, includes-pathway) | `uses` | the owning package's file (cohort analytics: the manifest catalogue) | `link: <kind>`, plus `optional`, `requirement`, `fields`, `target version(s)` when the Marketplace states them |

Edge ids are `edge|structural|<type>|<from>|<to>|<source tag>` (source tag = `module:<key>`, `profile:<key>` or `link:<kind>`). `provenance.source` is the file the statement was read from (with the tag for concept edges) and `provenance.sourceSha256` its verified checksum.
Never made: cohort analytic -> concept (the metadata names the module only, so the analytic links to its module and no further), and CCIS package -> concept (CCIS field codes are local, V-020). A structural edge says "this package refers to this"; it is not a clinical claim.

**Terminology edges (T-023, `src/connectome/terminology-edges.js`):** `is-a`, child -> parent, for the chosen SNOMED CT codes and their ancestors; id `edge|terminology|is-a|<from>|<to>`. Codes missing from the index are listed in `problems`. LOINC has no hierarchy here, so it makes none. Edges from the demo subset say `unverified` in `context.note`, although the contract's only origin for this class is `terminology-release`.

Rule that never changes: **co-occurrence of two concepts never creates a clinical relationship.**

## 4. Connectome (`vcc-fhir/connectome/1`)

Required: `format, id, version, status, nodes, edges, sources, checksum`.

| Field | Rule |
|---|---|
| `format` | Exactly `vcc-fhir/connectome/1`. |
| `id` | Lowercase key, e.g. `dm2-htn-demo`. |
| `version` | `x.y.z`. A released version never changes (new content = new version). |
| `status` | `draft` or `released`. |
| `nodes` | Concept and package nodes; ids unique. |
| `edges` | Edges; ids unique; every `from`/`to` is a node id. |
| `sources` | `{ kind (terminology, marketplace, fhir), name, version, commit?, sha256? }`. |
| `checksum` | `null` while draft; 64 hex once released. |

**Released connectome rules (enforced):** checksum present; at least one source; **no `proposed`-class edges**. A draft must have `checksum: null`.
The checksum **value** is computed and verified by the publisher (T-054); the validator checks only its form.

## 5. Signal rule (`vcc-fhir/signal-rule/1`)

Validator: `src/signals/rule-schema.js` (`validateRule`). Schema: `docs/schemas/signal-rule.schema.json`. Example: `docs/examples/signal-rule.json`.

A rule says **when** a piece of read-only information may be shown. It is **data, not code**.

| Field | Rule |
|---|---|
| `format`, `id`, `version`, `title` | `format` is `vcc-fhir/signal-rule/1`; `id` is a lowercase key; `version` integer >= 1. |
| `status` | `draft`, `reviewed`, `retired`. See "Who may fire" below. |
| `appliesTo` | `{ conditions: [concept ids], match: "any" \| "all" }`. Condition ids must be SNOMED CT or ICD-10 concepts. |
| `when` | A condition (below). |
| `output` | `{ category, severity, title, message, links? }`. `category`: `monitoring`, `missing-data`, `pathway`, `analytics`, `context`. `severity`: `info`, `attention`. `links`: package node ids. |
| `evidence`, `provenance`, `createdBy`, `reviewedBy?` | Same shapes as edges. Provenance origin is `human-authored` or `marketplace-package`. |

**Condition grammar (closed list):**

| Form | Meaning |
|---|---|
| `{ "op": "present", "concept": id }` | The concept is in the record. |
| `{ "op": "absent", "concept": id }` | The concept is not in the record. |
| `{ "op": "value", "concept": loincId, "cmp": lt\|lte\|gt\|gte\|eq\|ne, "value": number, "unit": string }` | The latest value compared with a number. LOINC concepts only. A result in another unit is never compared (no conversion). |
| `{ "op": "age", "minYears"?: n, "maxYears"?: n }` | Age in whole years on the evaluation date; at least one bound. |
| `{ "op": "recency", "concept": id, "state": "within"\|"older-than", "days": n }` | The latest record of the concept is within / older than n days before the evaluation date. Needs a record to exist; use `absent` for none. |
| `{ "all": [..] }`, `{ "any": [..] }`, `{ "not": cond }` | Combine. 1 to 10 children; at most 4 levels deep and 20 parts in total. |

Anything else is refused: strings, `expr`, `script`, `jsonLogic`, `sql`, `fhirpath`, `cql` and similar keys give the error `free-form-expression`. There is no code to execute.

**Wording:** `title` and `message` must inform, not instruct. Words such as order, prescribe, start, stop, discontinue, initiate, titrate, increase, decrease, administer, must, should are refused (`order-wording`).

**Status rules:** a `draft` rule has no `reviewedBy`. A `reviewed` rule needs `reviewedBy`, at least one `evidence` entry, and a `human-authored` origin.

**Who may fire (decision V-013):** the engine fires `reviewed` rules only. `draft` rules fire only when the engine is explicitly run in demo mode, and every resulting signal carries `ruleStatus: "draft"`. `retired` rules never fire.

**Missing information** is not a separate field: the engine reports which concepts a rule reads (see `conceptsOf`) were found and which were not (`matched` and `missing` in the signal). A rule such as "HbA1c not found" is simply an `absent` condition (decision V-012).

## 6. Signal (`vcc-fhir/signal/1`)

Validator: `validateSignal`. Schema: `docs/schemas/signal.schema.json`. Example: `docs/examples/signal.json`.

The engine's result for one rule and one patient context. Fields: `format, ruleId, ruleVersion, ruleStatus (draft|reviewed), category, severity, title, message, matched[], missing[], links[], evidence[], asOf, readOnly, notice`.

- `matched`: `{ concept, date?, value?, unit? }` for each input found. `missing`: concept ids not found.
- `asOf` is the evaluation date **given to the engine** (`YYYY-MM-DD`); the engine never reads the clock, so results are reproducible.
- `readOnly` is always `true`. `notice` is the fixed prototype notice.
- Signal text is subject to the same wording check as rules.
