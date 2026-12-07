# VibeRounds Clinical Connectome: FHIR edition (VCC-FHIR)

**Prototype. Synthetic data only. Not for clinical use.** Nothing here has been clinically reviewed.

## What this is
A governed knowledge layer that turns FHIR clinical data into contextual clinical intelligence.
The EMR supplies the patient context; the Connectome supplies the knowledge to interpret it.

```
FHIR EMR -> Context Resolver -> Connectome -> Signal Engine -> read-only signals
```

It uses FHIR, SNOMED CT and LOINC, and consumes published content from the
[Marketplace](https://github.com/avi33tbtt/Vibe-Rounds---Marketplace). It is **not** a new analytics engine, and it never writes to the EMR.

## Status
Scaffold only. Work is tracked in [`PLAN.md`](PLAN.md); decisions in [`DECISIONS.md`](DECISIONS.md); changes in [`CHANGES.md`](CHANGES.md).

## Run
```
npm test
```
Requires Node 18 or later. No dependencies yet.

## Rules
- No patient data, ever. Synthetic fixtures only.
- A released file never changes; a change is a new version.
- Only human-reviewed knowledge may produce signals; signals are read-only and explainable.
- See `NOTICE.md` for terminology licensing.
