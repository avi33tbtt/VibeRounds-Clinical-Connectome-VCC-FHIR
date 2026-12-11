# Known limits (VCC-FHIR, v0.1.0-demo candidate)

> **PROTOTYPE. Synthetic data only. Not for clinical use.** Written 2026-12-11 (S8.15a).

## Content
- Nothing is clinically reviewed: on the real Marketplace, 0 of 67 packages are reviewed, so `Reviewed only` shows an almost empty graph. `Show all` shows draft and proposed content, marked as such.
- Only structural edges exist in the real build. There is no reviewed-clinical edge yet, so that detail panel was checked with a mocked response.
- All codes are draft placeholders from small demo indexes (LOINC, SNOMED CT). No licensed terminology is loaded. Unmapped codes are reported, not guessed.
- Coverage is DM2 and HTN only. The build holds no monitoring links; only 2 of 11 DM2 and 2 of 10 HTN analytics link to any concept; `cohort-dm2-control` links to no pathway.
- The CCIS to FHIR map is a stub: 22 local codes, all unmapped.

## Explorer
- The drawn graph picture and drawn shortest path were never seen in a real browser; the UI checks ran in no-canvas mode (structure, lists, panels, filters). S8.09 (owner browse) is still open.
- Version history is the build plus what the last Update changed; only the last difference is stored.
- Edge classes other than structural were not exercised on real data.

## Behaviour
- Read-only. No signals route, no context route, no setup route: the EMR does not call VCC.
- `POST /connectome/refresh` exists only with `--allow-refresh`.
- No sign-in, no HTTPS of its own: run it on a trusted machine or behind the stack's HTTPS. Since 2026-12-11 (S8.15g3) it listens on 127.0.0.1 unless `HOST` is set (0.0.0.0 on Render), answers only to loopback names plus `VCC_ALLOWED_HOSTS` and `RENDER_EXTERNAL_HOSTNAME` (421 otherwise; none checked on Render without a name), sends a Content-Security-Policy and, over HTTPS, `Strict-Transport-Security`. The policy still allows inline script and style, because the pages use them; it was checked by the selftest, **not in a real browser**. Security review findings are in the EMR repo (`docs/SECURITY_REVIEW_S8_14.md`).
- Marketplace content is read from a local clone, checksum-verified. Entries of Marketplace types other than elements and relation sets (forms, analytics specs and so on) are skipped by the encyclopedia reader, not shown as nodes from the encyclopedia.

## Tests
- `npm test` passes 38/38 with and without a Marketplace clone (2026-12-11).
- Browser checks (`docs/UI-CHECK.md`) are manual.
