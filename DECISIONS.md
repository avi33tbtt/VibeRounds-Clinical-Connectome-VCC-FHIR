# Decisions

| ID | Decision | Why |
|---|---|---|
| V-001 | Node >= 18, CommonJS, JSON-file storage, no database in v1 | Matches sibling apps; fastest to a demonstrator. |
| V-002 | First milestone: Diabetes (DM2) + Hypertension (HTN) only | Matches existing Marketplace FHIR content. |
| V-003 | VCC consumes the Marketplace and does not execute analytics | Avoid a fourth analytics engine. |
| V-004 | Signals are read-only; only `reviewed` rules may fire | Safety; clinical governance. |
| V-005 | Other repos are never edited; reused code is copied to `vendor/` with provenance | Keeps provenance and avoids cross-repo breakage. |
| V-006 | SNOMED release is never committed; demo subset + user-supplied RF2 loader | Licensing. |
| V-007 | ICD10 and RxNorm codes are carried as concepts but no terminology services are built for them in v1 | Marketplace modules already use them; dropping them would lose data. |
| V-008 | VCC links to analytic ids with package + step provenance; it does not package or run analytics | T-002 found analytics are referenced by id; logic lives in the apps. |
| V-009 | Vendored files are a provenance header plus untouched source bytes; refreshed only by scripts/vendor-copy.js | Lets verify.js prove both that nothing was hand-edited and that the source bytes are unchanged. |
| V-010 | Node ids are system\|code and package\|type\|key; edge class and status are paired; released connectomes hold no proposed edges | Makes the safety rules checkable by the validator. |
| V-011 | Each edge class has fixed allowed types and provenance origins; reviewed-clinical needs reviewer, evidence and context | A machine-suggested or derived edge can never look human-reviewed. |
| V-012 | No separate missingWhen field in rules; the engine reports matched[] and missing[] for the concepts a rule reads | Simpler; "not found" is an absent condition. |
| V-013 | Engine fires reviewed rules only; draft rules fire only in explicit demo mode and are labelled; retired never fire | Keeps V-004 true while letting demos run. |
| V-014 | Review state derived per node/edge; unmapped Marketplace status = draft; `Reviewed only` keeps reviewed items and derived edges whose package endpoints are all reviewed | Fail-safe: anything not clearly reviewed is shown as draft. All Marketplace content is draft today, so the view says "0 reviewed". |
| V-015 | Update-from-Marketplace is the only mutating action: opt-in `--allow-refresh`, localhost, writes only to gitignored `cache/`, fails closed on checksum mismatch | Keeps the API read-only otherwise; released files stay immutable. |
| V-016 | Review toggle is a view filter only and never affects signal firing; default `Show all` | V-004/V-013 remain the only authority on what may fire. |
| V-017 | PLAN §7A fast-track order puts visual browsing + Update + filter ahead of terminology, FHIR extraction and signals | Gets a browsable Marketplace sooner; deferred work is not cancelled. |
| V-018 | Marketplace reader verifies FHIR manifest files and all index artefacts, fails closed, refuses unsafe paths, serves only verified bytes; same code for local clone and HTTP | A matching checksum is the only integrity check available; an unverified read must be impossible, not just discouraged. |
| V-019 | Analytic package keys namespaced by family (`case-`/`cohort-`); cohort analytics linked at module level only; monitoring kind lab/procedure read as LOINC/SNOMED CT | Five real id collisions between case and cohort analytics; metadata does not say which cohort analytic uses which code; assumption is flagged, not hidden. |
| V-020 | CCIS package types added to the contract; dots allowed in package keys only; one node per artefact id (latest version); local/demo codes create no concepts and are gaps; rules still reference FHIR types | CCIS ids look like `dm.glycaemic-monitoring`; two ids have two published versions; the field codes are local, so calling them concepts would be wrong. |
| V-021 | Package-node source: a package's own file and checksum; a FHIR analytic (no file of its own) uses `fhir/manifest.json` and the manifest's sha256; the Marketplace commit is a required caller input, never guessed | The 32 FHIR analytics are catalogue entries (T-040); the manifest is the verified file that actually holds them. A made-up per-analytic checksum would look like proof and prove nothing. |
| V-022 | A read-only deploy stub (`npm start`: /health + static ui/) was added ahead of T-070 so the repo can be put on Render | The owner asked to check Render; T-070 (full API) is unchanged and still open. |
| V-023 | Structural edges: module -> concept and package -> package are `uses` (link kind or role in `context.note`); only case-analytic drill codes are `reports-on`; one edge per source file, so an analytic named by two profiles gets two parallel edges; no cohort-analytic or CCIS concept edges | Keeps the two structural types honest to the metadata: `uses` is the plain "refers to", `reports-on` is kept for analytics. Provenance points at the file the statement came from (the profile, not the file-less analytic). Parallel edges keep each source checkable instead of merging two files into one claim. |
| V-024 | For new content the stack coding rule replaces V-007: SNOMED CT, LOINC for labs and vital signs, RxNorm for drugs. ICD-10 is only a read-side crosswalk from Marketplace modules; existing ICD10 nodes are kept, not deleted. | Programme integration EMR-1: one coding rule across the stack, without silently losing what the Marketplace already holds. |
