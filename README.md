# VibeRounds Clinical Connectome: FHIR edition (VCC-FHIR)

**Prototype. Synthetic data only. Not for clinical use.** Nothing here has been clinically reviewed.

## What this is
A governed knowledge graph (the Connectome) built from content published in the
[Marketplace](https://github.com/avi33tbtt/Vibe-Rounds---Marketplace), plus a read-only explorer
for analysts and builders. It takes no patient data over HTTP and never writes to the EMR.
Only VCF suggests to the EMR; VCC offers the EMR nothing (see `docs/EMR-INTEGRATION.md`).

```
Marketplace fhir/ + encyclopedia/ -> Connectome (nodes, edges, review state) -> explorer UI (read-only)
```

## Run
```
npm test            # 38 selftests, no dependencies, about 2 seconds
npm start           # explorer on http://localhost:3000 (PORT to change)
```
Requires Node 18 or later. Nothing to install. Set `VCC_MARKETPLACE_DIR` to a Marketplace clone to run the selftests against real content (otherwise those parts are skipped).

## Explorer pages
- `ui/index.html`: list browser (concepts, packages, relationships; filters; Reviewed only / Show all; Update).
- `ui/market.html`: Marketplace value view.
- `ui/graph.html`: graph canvas (vendored Cytoscape.js, no CDN) with Global, Concept, Pathway and Analytics modes, detail panel, shortest path.

## Other commands
`npm run update` (refresh from a Marketplace clone), `npm run export-slices`, `npm run publish-connectome`.

## Rules
- No patient data, ever. Synthetic fixtures only.
- A released file never changes; a change is a new version.
- Only human-reviewed knowledge may produce signals; signals are read-only and explainable.
- Draft and unreviewed content is shown as such. See `docs/KNOWN-LIMITS.md` before relying on anything.
- See `NOTICE.md` for terminology licensing.

Work is tracked in the EMR repo (`program/TRACKER.md`); this repo's `PLAN.md`, `DECISIONS.md` and `CHANGES.md` keep the local detail.
