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

### Part b (S8.01b)
- `GET /graph/packages`: every package with its type, version, review state and `conceptCount` (its own concepts plus those of linked packages). `?id=` returns that one package and its concepts (`direct`, or reached `via` a linked package). A package hidden by `reviewState=reviewed` gives `package: null` with the concepts still counted; an id that is not a package gives `404 not-a-package`.
- `GET /graph/changes[?change=added|removed|changed][&type=]`: what the last Update changed in the Marketplace, read from `cache/working/last-diff.json` (`fromCommit`, `toCommit`, `summary`, `items`). `type` is the diff's own package type (`pathway`, `analytics-package`, `case-pathway`, ...). When no Update has changed anything the answer is `200` with `available: false`, not an error. `bad-change` (400) for another `change` value.

### Part c (S8.01c): the one write
`POST /connectome/refresh` runs the Update (`npm run update`: sync, diff, rebuild) and makes the running server read the new connectome without a restart (V-015).
- **Off by default.** Without `--allow-refresh` the route answers `404 refresh-disabled`. Start with `node src/server/app.js --allow-refresh [--marketplace-dir DIR] [--cache DIR]`; the server then listens on `127.0.0.1` only.
- **Refused:** a caller that is not on this machine, or a foreign `Host` or `Origin` (`403 not-local`); a body that is not `Content-Type: application/json` (`415`); a second refresh while one runs (`409 busy`); any method but `POST` (`405`).
- **Writes only under `cache/`** (snapshots, `working/connectome.json`, `meta.json`, `last-diff.json`); never released files. A failed refresh (checksum mismatch, a clone with local changes, a build that does not validate) answers `502 refresh-failed` and leaves the working connectome as it was.
- **Answer:** `status` (`first`, `nothing-new` or `updated`), `checksum`, `previousChecksum`, `stats` and the package `summary`.

### Part d (S8.02a): list routes for the browser tables
- `GET /graph/nodes[?q=]`: like `/graph/search`, but `q` is optional (no `q` lists every node that passes `reviewState`, `nodeType` and `limit`). `/graph/search` still needs `q` (`bad-query`).
- `GET /graph/edges[?q=]`: the relationships. Each item has `id`, `type`, `class`, `status`, `reviewState` and both ends (`from`, `to`: `id`, `label`, `type`). `q` matches the edge type or either end (id or label); `nodeType` matches either end; `edgeClass` and `edgeType` filter the edge. `total` is what is shown, `hiddenCount` the matches hidden by `reviewState=reviewed`, `byClass` and `byType` count the shown edges. Not a clinical relationship: read `class`.
