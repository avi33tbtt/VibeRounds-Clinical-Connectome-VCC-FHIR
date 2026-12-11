# A11Y-CHECKLIST (T-074, S8.10a)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

Pages: `/` (list browser), `/market.html`, `/graph.html` (all modes). Start the server as in `docs/UI-CHECK.md`.
Automated: `npm i --no-save axe-core@4.10.2 playwright`, then `node scripts/a11y-axe.js` (WCAG 2 A, AA, 2.1 AA and best practice; light and dark; 1280 and 390 wide; exit 1 on any violation).

| # | Check | How | Result 2026-12-11 |
|---|---|---|---|
| 1 | Banner "Prototype. Synthetic data only. Not for clinical use." on every page, as text (`role=note`) | read the page | pass |
| 2 | No axe violation on 4 pages x light/dark x 1280/390 | `scripts/a11y-axe.js` | pass (before: toggle buttons used `aria-selected`, no `main` landmark, blue links unreadable in dark mode; fixed) |
| 3 | First Tab shows "Skip to content"; Enter moves focus to `main` | keyboard, 3 pages | pass |
| 4 | Toggles (`Show all`/`Reviewed only`, browsing modes) expose their state as `aria-pressed` and still work | click, read attribute, rows change | pass |
| 5 | Page language, one `h1`, labelled search and selects, live regions for status | axe + read | pass |
| 6 | Information is not by colour alone (draft = italic or dashed, not only faded) | read `ui/*.html` | pass (draft is italic in lists, dashed in the graph) |
| 7 | Keyboard use of the drawn graph canvas | by hand | **not covered**: the canvas has no keyboard path; the list view (`List view` button) carries the same facts |
| 8 | Screen reader (NVDA, VoiceOver) | by hand | **not run** (owner or a tester) |
