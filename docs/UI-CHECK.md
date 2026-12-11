# UI-CHECK (T-076 onwards)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

Start: `npm run update` (or `node src/server/app.js --allow-refresh --marketplace-dir ../Vibe-Rounds---Marketplace`), then `npm start` and open http://localhost:3000/. Checked with Playwright (Chromium) on 2026-12-11 against the Market clone (123 nodes, 182 edges).

## S8.02b: list browser
| # | Check | Expected | Result |
|---|---|---|---|
| 1 | Open the page | banner "Prototype. Synthetic data only"; status "0 of 67 packages reviewed; 123 nodes, 182 edges" | pass |
| 2 | Concepts, Show all | 56 shown; unreviewed rows in italics | pass |
| 3 | Click `Reviewed only` | 8 shown, "48 hidden because not reviewed" (counts only concepts) | pass after fix |
| 4 | Packages, package type `disease-module` | 3 shown | pass |
| 5 | Relationships; 182 shown; class `terminology` | 7 shown | pass |
| 6 | Search `hemoglobin` in Concepts | 1 row, Hemoglobin A1c, status unverified | pass |
| 7 | Reload after choosing `Reviewed only` | the choice is remembered | pass |
| 8 | Width 1280 and 390 | no sideways page scroll; no script errors | pass |
Not yet checked: dark-mode look by eye.

## S8.02c: Update button
Run the server with `--allow-refresh --marketplace-dir <clone> --cache <empty dir>`; without the flag the button answers that Update is off. Checked 2026-12-11 with Playwright against a copy of the Market clone moved between commits.
| # | Check | Expected | Result |
|---|---|---|---|
| 9 | Page opens with no build | "No connectome has been built yet" | pass |
| 10 | Click Update | button disabled and "Updating..." while it runs; banner "First build: 123 nodes."; "Last updated <UTC time>"; the tables fill | pass |
| 11 | Click Update again | banner "Already up to date." | pass |
| 12 | Upstream clone moved to a newer commit that changes `fhir/manifest.json` | green banner; last-updated time and Marketplace commit change; a change with no package added, changed or removed says so | pass |
| 13 | A listed file tampered in the clone | red banner "Marketplace verification failed ... sha-mismatch"; status line and tables unchanged (still 123 nodes, 56 concepts) | pass |
Not covered here: a change that adds, changes or removes packages shows "N new, N changed, N removed" (the counts come from the diff the server already tests); a Marketplace history with such a change was not at hand.

## S8.03: Marketplace value view (`/market.html`)
Checked 2026-12-11 with Playwright against the real Market build (`d42a0c3`). The "changed" badge used a planted `working/last-diff.json` (two real package ids), because no Marketplace history at hand changed a package.
| # | Check | Expected | Result |
|---|---|---|---|
| 14 | Package count | 67 on screen = 41 FHIR (3 pathway, 3 profile, 3 module, 17 case + 15 cohort analytics) + 26 CCIS (28 index entries, 26 artefact ids); equals `/connectome/status` and the sync counts | pass |
| 15 | Grouped by type, each group shows its count and its no-link count | pass |
| 16 | Gap flags against `docs/MARKETPLACE-CONCEPT-COVERAGE.md` | the 12 case analytics without codes are exactly the 12 flagged `case-` packages; all 15 cohort analytics have links; every CCIS package is flagged "local codes only" (the doc: 0 standard terminology in 28 entries); the doc's 21 listed CCIS gaps are all among the 26 flagged (the other 5 are 4 pathways and 1 group, listed in the doc's table, not its gap list) | pass |
| 17 | Changed badge | the two planted packages show `changed`, no others; header says "Changed in the last Update (from to): 2" | pass |
| 18 | `Open` link | goes to the Connectome browser, Packages tab, searched for that package (the graph explorer, S8.04, replaces this later) | pass |
| 19 | Width 1280 and 390; script errors | no sideways page scroll; none | pass |
Review state is draft for all 67 ("0 of 67 packages reviewed"), shown in italics. Dark-mode look not checked by eye.
