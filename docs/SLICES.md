# Connectome slice contract (`connectome-slice/1`)
> **PROTOTYPE. Synthetic data only. Not for clinical use.** Programme row S6.13. Design: `program/CONNECTOME_SLICES.md` in the EMR repo. Code: `src/connectome/slice.js`. Example: `docs/examples/slice-fever.json`.

A slice is the part of the connectome that touches **one package** (a pathway, analytics package, disease module, profile, form or rule). It holds knowledge only, never patient data. Unknown fields are refused.

| Field | Meaning |
|---|---|
| `format`, `id`, `version`, `status` | `connectome-slice/1`; slice id (lower-case words, hyphens, dots); MAJOR.MINOR.PATCH; `draft` or `released` |
| `package` | `{id, type, version}` of the package it belongs to |
| `nodes` | things the slice talks about: `{kind, id, version, name}`; kinds `element`, `group`, `pathway`, `form`, `rule`, `analytics-spec`, `fhir-path`. Every relation end and every concept or requirement element must be listed here |
| `relations` | **the Marketplace relation format, unchanged** (`relation-set/1`, Market `scripts/relation-schema.js`): `id`, `relationType` (requires, signals, memberOf, measuredBy, involves), `from`, `to`, `rationale`, `source` (`authored`), `reviewStatus`, `version`, and `reviewer` plus `evidence` when reviewed. `coOccursWith` and derived relations are refused. A `signals` relation may also carry `when` (S5.09c1, decision D-10): extra conditions in a closed grammar (`all`, `any`, `not`; leaves `recency` and `form-completed`), checked by `src/connectome/when.js`; any other relation type with `when` is refused. `evaluateWhen(when, ctx)` there judges it as true, false or unknown (S5.09c2; the same meaning as VCF, no clock); the matcher uses it since S5.09c3 |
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
- `signals` from an element the patient has (or a group it is `memberOf`): to an element, suggested when the patient lacks it; to a pathway, suggested when the pathway's `requires` are met, else not enough data.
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

## Setup catalogue (S6.19b)
`GET /setup/catalogue` (read-only, `src/setup/catalogue.js`): what this installation could switch on: the installed rules (reviewed or draft; proposed and retired are listed under `notOffered`) and the slices in `cache/slices/` (or `slicesDir`), each with version, checksum, `status` (`reviewed` only when a slice has relations and all are reviewed; `released` does not mean reviewed), `group` (`pathway` for a pathway package, `disease` for any other slice, `rules`), `on`, and `pinnedVersion` when the pinned version is not the one offered. A damaged slice file is listed in `skipped` and never offered. `POST /setup/change` can now switch a slice on or off by id; the pin comes from the slice file.

## Setup preview (S6.19c)
`GET /setup/preview?kind=rule|slice&id=...` (read-only, `src/setup/preview.js`): plain sentences on what the item would show or suggest (`whatItDoes`), what data it needs (`dataNeeded`), and what it would do for each of the seven synthetic fixtures (`onFixtures`: `would-show`, `would-not-show`, `would-suggest`, `would-say-data-missing`, `would-not-match`). It runs in demo mode so a draft can be seen, and says draft wherever it rests on a draft. No patient can be sent: the route takes no body. Text is checked with `findOrderWording`; an order-like word makes the preview fail (500 `preview-failed`) rather than be shown.

## Setup screen, part 1 (S6.19d)
`ui/setup.html` (served at `/setup.html`): lists `GET /setup/catalogue` grouped, every item labelled draft or reviewed, with an on/off switch that posts to `/setup/change`. The admin token is typed into the page and kept in memory only (never stored, cleared from the field at once, lost on reload); without it the switches are disabled. Refusals are shown in words and the switch goes back. The preview, and the show reviewed or draft choice, are S6.19e. Browser check (not part of `npm test`): `python3 test/browser/setup-ui.check.py` (Playwright and Chromium needed).

## Setup screen, part 2 (S6.19e)
Beside each item a Preview button opens the `/setup/preview` text (what it does, data it needs, what it would do for each of the seven synthetic patients); it stays open across changes. A radio choice sets show reviewed or draft through `/setup/change` (admin token needed; draft is only shown on a demo-mode server and stays labelled). Same browser check: `python3 test/browser/setup-ui.check.py` (60 checks at 1200 and 375 px).

## Setup updates report (S6.20a)
`GET /setup/updates` (read-only, `src/setup/updates.js`): after `npm run update`, which switched-on items are no longer offered as pinned: `newer-version`, `changed` (same version, other content), `other-version`, `not-offered`; each with the pinned and the offered version and checksum. `offChangedCount` counts the packages in the last Update's diff (`cache/working/last-diff.json`, saved by `npm run update` when something changed) that no switched-on slice belongs to. Report only: `applied` is always false and the setup is never changed here. Today an item whose pinned content is replaced is simply not used (`select` leaves it out as `version-changed` or `checksum-changed`) until an admin switches it on again; the pinned copy and accept are below (S6.20b).

## Pinned copies and accept (S6.20b)
Switching an item on (or accepting) keeps a copy of the pinned content in `<setup folder>/pinned/<kind>/<id>.<sha256>.json` (default `data/pinned/`, outside git; `createServer({ pinnedDir })`). `POST /signals` reads the copy first (`src/setup/pinned.js`, `withPinned`), so after an Update the same Bundle gives the same answer until an admin accepts. A copy that is missing, damaged or altered is not used: `select` leaves the item out and reports it (an altered or missing copy of a no-longer-offered item shows as `not-available`). An item switched on before S6.20b has no copy and behaves as before; switching it off and on again, or accepting, makes one.

`POST /setup/change` with `{ "action": "accept", "kind": "rule" | "slice", "id": "..." }` (admin only, like every change): pins the highest version now on offer and records it in the history as an `on` entry under the admin's name; the version and checksum come from the offered content, never from the request. `not-on` (400) if the item is not switched on, `unknown-item` (404) if nothing is offered, and no change is recorded if the pin already equals the offered content. Copies no longer pinned are removed after the setup is saved. The slice matcher is not called by a server route yet; whoever calls `select()` for slices passes `withPinned(...)` as `available` the same way.

## Updates on the setup screen (S6.20c)
`ui/setup.html` has an Updates section above the list. It reads `GET /setup/updates` and shows, for each switched-on item that changed, what happened in words (newer version, same version with other content, older version, no longer offered), the pinned and the offered version, a preview of the offered version (the same synthetic-patient preview as the list, `GET /setup/preview` reads the offered content) and an Accept button (`POST /setup/change`, action `accept`; disabled until an admin token is held, absent for an item that is no longer offered). It also says how many other changes of the last Update touch items that are switched off; those need no action. Browser check: `python3 test/browser/updates-ui.check.py` (40 checks at 1200 and 375 px).
