# Decisions

| ID | Decision | Why |
|---|---|---|
| V-001 | Node >= 18, CommonJS, JSON-file storage, no database in v1 | Matches sibling apps; fastest to a demonstrator. |
| V-002 | First milestone: Diabetes (DM2) + Hypertension (HTN) only | Matches existing Marketplace FHIR content. |
| V-003 | VCC consumes the Marketplace and does not execute analytics | Avoid a fourth analytics engine. |
| V-004 | Signals are read-only; only `reviewed` rules may fire | Safety; clinical governance. |
| V-005 | Other repos are never edited; reused code is copied to `vendor/` with provenance | Keeps provenance and avoids cross-repo breakage. |
| V-006 | SNOMED release is never committed; demo subset + user-supplied RF2 loader | Licensing. |
