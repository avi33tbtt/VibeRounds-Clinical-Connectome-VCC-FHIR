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
Not yet checked: dark-mode look by eye; the Update button (S8.02c).
