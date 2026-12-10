# Signals API (EMR-2 contract, S6.11a)
> **PROTOTYPE. Synthetic data only. Not for clinical use.** Signals are read-only information, never orders.

The EMR (or any caller) sends one patient's FHIR R4 Bundle and gets back the signals that apply. Nothing is stored or logged, and the Bundle is never sent back, not even in an error.

## Requests
`POST /signals[?asOf=YYYY-MM-DD]` and `POST /context[?asOf=YYYY-MM-DD]`. Body: one FHIR Bundle (JSON, at most 2 MB, one patient). `asOf` is the date the answer is for; if left out, the server's date (UTC) is used. Records dated after `asOf` are left out. Every other method or route is refused (`405` or `404`).

## `POST /signals` response (`vcc-fhir/signals-response/1`)
| Field | Meaning |
|---|---|
| `asOf`, `demo` | the date used; whether draft rules were allowed (server started with `VCC_DEMO=1` **and** the setup says `show: draft`) |
| `setup` | `{ show, rulesOn, leftOut }`: what the installation's setup allowed. `leftOut` names rules that are on but did not run (`draft-hidden`, `version-changed`, `checksum-changed`, `not-available`, ...) |
| `connectome` | `{ loaded }`: whether a built connectome was available (an empty graph is used when not) |
| `signals` | array of `signal/1` (see `docs/schemas/signal.schema.json`): `ruleId`, `ruleVersion`, `ruleStatus`, `category`, `severity`, `title`, `message`, `matched`, `missing`, `links`, `evidence`, `asOf`, `readOnly`, `notice` |
| `explanations` | `{ ruleId: plain-language text }` for each signal |
| `insufficient` | `[{ ruleId, ruleVersion, reasons }]`: rules that apply but could not be judged (`age-unknown`, `value-not-comparable`, `undated-result`). No signal is made for them |
| `readOnly`, `notice` | always `true` and the prototype notice |

A signal from a draft rule (demo mode only) says `ruleStatus: "draft"` and its explanation starts "Draft rule, not reviewed". The caller must show that label. Without demo mode only `reviewed` rules run.

**Only rules switched on in the setup run.** With no setup (the default) the answer has no signals.

## `GET /setup` (`vcc-fhir/setup-response/1`, S6.18c)
`{ show, demoMode, items: [{ kind, id, version, checksum, at }] }`, read-only. Who changed an item is kept in the file but not served (there is no sign-in yet). No route changes the setup (S6.19). The file is `data/setup.json` (or `VCC_SETUP_FILE`), read on each request. On a host with a temporary disk, point it at a persistent one.

## `POST /context` response (`vcc-fhir/context-response/1`)
`{ asOf, connectome, context }` where `context` is `vcc-fhir/context/1` (active conditions, latest observations, medications and classes, `ageYears`, encounter recency, `missingExpected`). Meant for checking and for the explorer, not for display to patients.

## Refusals (fixed text, JSON `{ error, message }`)
`bad-json` 400, `bad-as-of` 400, `too-large` 413, `not-a-bundle` 422, `many-patients` 422, `setup-damaged` 500 (also for `GET /setup`).

## Rules the server reads
`rules/reviewed/*.rule.json` (none yet) and, only in demo mode, `rules/demo/*.rule.json`. A rule file that fails `validateRule` stops the server from starting.

## Reading the graph (S6.11b)
`GET /connectome[?reviewState=reviewed|all]` returns `{ connectome, packageStatus }` for the built working connectome (`npm run update`), or `404 not-built`. `GET /concept/:system/:code[?reviewState=]` (`:system` is `loinc`, `snomed`, `rxnorm`, `icd10` or the URL-encoded system address) returns the concept node, the packages that name it and its neighbours. `reviewState` defaults to `reviewed`: results from unreviewed edges are left out and counted in `hiddenCount`; `all` shows everything with each item's review state. Unknown concept: `404 not-found`; unknown system: `400 bad-system`.
