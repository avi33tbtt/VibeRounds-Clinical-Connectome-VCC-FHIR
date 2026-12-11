# VCC API (browsing only)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

The EMR signals contract (EMR-2, S6.11a) is **retired** (S6.22a, owner 2026-12-10: only VCF suggests to the EMR). `POST /signals`, `POST /context` and the `/setup` routes no longer exist, and VCC takes no patient data. The API is read-only: every method except `GET` and `HEAD` is refused (`405`).

## Reading the graph (S6.11b)
`GET /connectome[?reviewState=reviewed|all]` returns `{ connectome, packageStatus }` for the built working connectome (`npm run update`), or `404 not-built`. `GET /concept/:system/:code[?reviewState=]` (`:system` is `loinc`, `snomed`, `rxnorm`, `icd10` or the URL-encoded system address) returns the concept node, the packages that name it and its neighbours. `reviewState` defaults to `reviewed`: results from unreviewed edges are left out and counted in `hiddenCount`; `all` shows everything with each item's review state. Unknown concept: `404 not-found`; unknown system: `400 bad-system`.
