# FHIR versions

Prototype. `src/fhir/extract.js` reads **R4** only. The notes below are from knowledge of the specification and have not been checked against the published pages or tested.

| Area | R4B | R5 (what the extractor would need) |
|---|---|---|
| Resources read here | Expected to match R4 | |
| MedicationRequest, MedicationStatement | as R4 | `medicationCodeableConcept` becomes `medication` (CodeableReference) |
| MedicationStatement | as R4 | `status` values change (`recorded`, `entered-in-error`, `draft`); "taken or not" moves to `adherence` |
| Procedure | as R4 | `performed[x]` becomes `occurrence[x]` |
| Encounter | as R4 | `period` becomes `actualPeriod`; `finished` status is renamed `completed` |

An R5 Bundle is not detected: its medications would be listed as `uncoded`.
