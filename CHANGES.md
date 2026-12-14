# Changes

## Unreleased
- S20.04b2 / W16 (VCC row): `when` accepts and judges the leaf `{ op: 'value', concept, cmp, value, unit }` (grammar and messages as Marketplace `relation-schema.js`, S20.04b1; meaning as VCF `runtime/suggest.js`): no record is false; a non-number, another unit or no unit is unknown (no conversion). One addition to VCF: a result with a comparator ("<5", ">8") is unknown too, because it is not an exact number. `matcher.js` passes the value and unit of the latest Observation per code. Selftests: VCF's value cases, and real fixture Bundles against limits; 38 pass.
- S25.02 / W73 (VCC row): the encyclopedia reader skips the three package v2 types (clinical-rule, agentic-workflow, hybrid) like the other Marketplace types instead of refusing the whole encyclopedia; selftest added; 38 selftests pass with Marketplace `bef9a80` and with a v2 copy that holds a real clinical-rule item. No other code changed.
- S5.12d2 (2026-12-12): slice relations: `signals` may end at a node of kind `module` (a Cohort disease module, Market S5.12d1); only `signals` may end there and a module never starts a relation. The matcher says nothing about it. `docs/SLICES.md` updated.
- S8.15g3 (security findings 7, 8, 10): listens on 127.0.0.1 by default (HOST wins, 0.0.0.0 on Render); Host check (421, `VCC_ALLOWED_HOSTS`); Content-Security-Policy and Referrer-Policy on every answer; HSTS when the request came over HTTPS; selftest extended.

- S8.15a (T-090): full test run 38/38 with and without a Marketplace clone; encyclopedia reader now skips the other Marketplace types (analytics-spec and five more) instead of failing (fixed 2 selftests); README rewritten; docs/KNOWN-LIMITS.md added. Tag and first release (T-091) wait for the other repos and the owner's security decision.

- T-043: src/connectome/structural-edges.js (package -> concept and package -> package structural edges, deterministic, 175 on the real Marketplace); registered in scripts/run-tests.js; CONTRACTS.md structural-edge mapping; DECISIONS V-023.

- Deploy stub (V-022, outside the task order): src/server/app.js (/health + ui/), ui/index.html, `npm start`, docs/DEPLOY-RENDER.md. T-070 still open.

- T-042: src/marketplace/package-nodes.js (package nodes with verified source checksums + readCloneCommit); registered in scripts/run-tests.js; CONTRACTS.md package-node source note; DECISIONS V-021.

- T-041b: src/marketplace/ccis.js; schema.js package types + dotted package keys; CONTRACTS.md; regenerated docs/schemas/; coverage doc gains a CCIS section; scripts updated.

- T-041: src/marketplace/concepts.js, scripts/gen-concept-coverage.js, docs/MARKETPLACE-CONCEPT-COVERAGE.md; registered in scripts/run-tests.js; PLAN adds T-041b.

- T-040: src/marketplace/reader.js (verified Marketplace reader, local clone or HTTP); registered in scripts/run-tests.js; removed src/marketplace/.gitkeep.

- T-004: PLAN.md revised (visual Connectome explorer, Update-from-Marketplace, Reviewed-only / Show-all filter, fast-track order); DECISIONS.md V-014 to V-017.

- T-012: src/signals/rule-schema.js (signal-rule/1, signal/1, condition grammar, wording check), 2 JSON schemas, 2 examples, CONTRACTS.md sections 5-6.

- T-011: edge class rules in schema.js (type, origin, reviewer, evidence, context); CONTRACTS.md updated.

- T-010: src/connectome/schema.js (contracts + validator), scripts/gen-schemas.js, docs/CONTRACTS.md, docs/schemas/, docs/examples/.

- T-003: vendor/ (lab-ranges.js, import-core.js, patient-graph-view.js from case app 0e569a3), vendor/PROVENANCE.json, vendor/verify.js, scripts/vendor-copy.js.

- T-002: docs/REUSE-MAP.md (what to reuse from the three analytics repos).

- T-001: repo scaffold (package.json, test runner, folders, README, NOTICE, DECISIONS, ignore/attributes files).

- S8.04b: `ui/graph.html` graph canvas (search, expand neighbours on click, colour by node type, line style by edge class, draft items dashed and faded, zoom, pan, fit); links from the browser tables and nav links on all pages; selftest for the page.

- S8.04c: graph page keeps a model of fetched items; drawn-node cap (40, `?cap=`, Show 40 more) with "N more hidden" notice; Reviewed only / Show all (shared `vcc.review`); edge class filters; graph/list toggle.

- S8.05: `GET /graph/detail?id=` (node or edge, with build and last-Update history) and a detail panel on the graph page (click a node, an edge or a list item); selftest for a concept, a package, a structural edge and a reviewed-clinical edge.
