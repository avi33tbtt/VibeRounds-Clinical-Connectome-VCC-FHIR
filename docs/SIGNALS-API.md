# VCC API (browsing only)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

The EMR signals contract (EMR-2, S6.11a) is **retired** (S6.22a, owner 2026-12-10: only VCF suggests to the EMR). `POST /signals`, `POST /context` and the `/setup` routes no longer exist, and VCC takes no patient data. The API is read-only: every method except `GET` and `HEAD` is refused (`405`).

## Reading the graph (S6.11b)
`GET /connectome[?reviewState=reviewed|all]` returns `{ connectome, packageStatus }` for the built working connectome (`npm run update`), or `404 not-built`. `GET /concept/:system/:code[?reviewState=]` (`:system` is `loinc`, `snomed`, `rxnorm`, `icd10` or the URL-encoded system address) returns the concept node, the packages that name it and its neighbours. `reviewState` defaults to `reviewed`: results from unreviewed edges are left out and counted in `hiddenCount`; `all` shows everything with each item's review state. Unknown concept: `404 not-found`; unknown system: `400 bad-system`.

## Explorer API, part a (S8.01a, T-075)
All `GET`, read-only, JSON, `404 not-built` until `npm run update` has built a connectome. Every graph route takes `reviewState=reviewed|all` (default `reviewed`; hidden results are counted in `hiddenCount`), `nodeType=` (a node kind such as `concept` or `package`, or a package type such as `pathway`, comma list), `edgeClass=` (`structural`, `terminology`, `proposed`, `reviewed-clinical`, comma list), `edgeType=` (comma list) and `limit=` (default 50, at most 200).
- `GET /connectome/status`: where the build came from (`snapshot`, `commit`, `checksum`; `null` if there is no build record), counts of nodes (by kind, package type, review state) and edges (by class, review state), and `packages.text`, for example "0 of 28 packages reviewed".
- `GET /graph/search?q=`: nodes whose id, display, title, code or key contains `q`.
- `GET /graph/neighbours?id=`: each edge at the node, with the node at the other end and the edge's review state.
- `GET /graph/path?from=&to=`: one shortest path (`found: false` and `null` items when there is none). Honours `reviewState` and `edgeClass` only.
A path or a neighbour is a link in package metadata or terminology, **not** a clinical relationship: read the edge classes. Errors: `bad-review-state`, `bad-query`, `bad-limit`, `bad-node-type`, `bad-edge-class`, `missing-id` (400), `unknown-node` (404).
Still to come: `GET /graph/packages` and `GET /graph/changes` (S8.01b), and the opt-in `POST /connectome/refresh` (S8.01c).
