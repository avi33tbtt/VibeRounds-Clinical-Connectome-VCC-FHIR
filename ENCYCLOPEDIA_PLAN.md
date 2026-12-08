# VibeRounds Clinical Intelligence Encyclopedia: Plan and Tracker

The encyclopedia is the **Marketplace repo, expanded** (`avi33tbtt/Vibe-Rounds---Marketplace`). It is not a separate application. This file defines the process, the model and the build chunks. Work one chunk per chat and tick it off in section 11.

---

## 0. How to use this file

- Each chunk in section 9 is a self-contained task with a deliverable and a "done when" check.
- Start a chat with "do next chunk" and paste this file plus the progress log.
- After each chunk, update the checkbox and add a line to the progress log (section 11).
- Do not start a phase before the previous phase's "done when" checks pass, except where a chunk says it is independent.

---

## 1. Purpose and principles

**Purpose.** A machine-readable clinical knowledge base in which one **contextual element** is the hub. Forms, pathways, rules, analytics and codes all attach to elements. The same knowledge serves the internal VibeRounds ecosystem and external FHIR-based EMRs.

**Principles.**

1. **The element is the hub.** Everything internal or external is a binding to an element.
2. **One source, two projections.** Author once; generate the native package (internal) and the FHIR package (external). Never hand-maintain both.
3. **FHIR + SNOMED CT is the main frame.** LOINC for labs and observations. ICD and local codes are crosswalks to that frame.
4. **Suggestions, not decisions.** The system suggests; the clinician or author decides. A suggestion is never a diagnosis.
5. **Reviewed knowledge is never rewritten automatically.** Usage data may propose changes; a human reviewer approves them.
6. **Respect terminology licensing.** Reference codes and versions; do not redistribute restricted content.

---

## 2. Decisions

| # | Decision | Status |
|---|---|---|
| D1 | Encyclopedia = expanded Marketplace | Decided |
| D2 | Internal gets the full architecture; external gets no FHIR SDC forms (the EMR builds its own and maps fields to elements) | Decided |
| D3 | Element hub with bindings and crosswalks (FHIR + SNOMED CT; LOINC for labs; ICD and local via crosswalk) | Decided |
| D4 | Suggestion service for authors (Channel A) and EMR/analytics users (Channel B) | Decided |
| D5 | Element ID: **own stable ID**, SNOMED CT as a binding (not the ID) | **Assumed, confirm** |
| D6 | v1 relations are **authored only**; the interaction log is built so derived relations can be added later | **Assumed, confirm** |
| D7 | Canonical schema is native; FHIR is a generated projection | **Assumed, confirm** |

Rationale for D5: SNOMED concepts can be retired, and composite elements (for example "fever episode") have no single code.

---

## 3. Architecture

```
                  Authors (Studio)
                        |
            Contextual Element Encyclopedia  (Marketplace)
   elements | bindings | crosswalks | relations | artifacts
        |                  |                      |
 Internal native package   |            FHIR package (external)
        |                  |                      |
 Studio / CCIS /     Suggestion service     EMR connector
 EMR Enhancer              |               (CDS Hooks / FHIR API)
        \                  |                      /
         Case analytics + Cohort analytics (both read elements)
                        |
              Interaction log -> feedback to authors
```

| | Internal ecosystem | External EMR / FHIR |
|---|---|---|
| Elements | Yes | Yes |
| Forms | Yes (built from elements) | No. The EMR maps its own fields to elements |
| Pathways / trajectories | Yes | Yes, as suggestions and definitions |
| CQL rules | Yes | Yes, executed as suggestions |
| Analytics definitions | Yes | Yes |
| Data shape | Form field + local code, or form field + SNOMED/LOINC | FHIR resource + terminology codes |

---

## 4. Contextual element schema (target)

| Group | Fields |
|---|---|
| Identity | `id` (stable, VibeRounds), `name`, `definition`, `kind` (observation, condition, procedure, medication, derived, composite), `status` |
| Value | `valueType`, `unit`, `plausibleRange`, `allowedValues` |
| Canonical anchor | `fhirResource`, `fhirPath`, `snomedCt`, `loinc` (labs/observations), terminology versions |
| Dependencies | measurement time, method, body site, other required elements |
| Internal binding | `formField`, `localCode` or `snomedCt`/`loinc` |
| External binding | FHIR profile/element, terminology used by the EMR (many allowed) |
| Crosswalks | `{ system, code, mapType, sourceVersion, reviewStatus }` for ICD and local codes |
| Governance | `version`, `reviewStatus`, `reviewer`, `provenance`, `license` notes |

`mapType`: equivalent, broader, narrower, related. ICD mainly maps to condition elements, not to observations such as BMI or HbA1c.

---

## 5. Relationship layer

Typed relations between elements, groups, pathways, forms, rules and analytics specs.

| Relation | Example |
|---|---|
| `requires` | fever requires temperature |
| `signals` | BMI signals metabolic syndrome pathway (a prompt to assess, not a diagnosis) |
| `memberOf` | HbA1c is part of the diabetes monitoring group |
| `measuredBy` | element measured by a form field or FHIR path |
| `involves` | diabetes pathway involves CKD and hypertension pathways |
| `coOccursWith` | derived, **not in v1** (D6) |

Each relation carries: type, rationale, source (`authored` or `derived`), reviewStatus, version.

---

## 6. Artifact types and dependencies

Existing in the Marketplace: elements, element groups, pathways, composed pathways, analytics packages.

To add: terminology references, forms (internal), CQL libraries, decision-support packages, trajectory definitions, relation sets, analytics specs.

Dependency direction: pathway -> forms and CQL -> elements -> terminology references. Every artifact lists its dependencies, compatible versions and review status.

---

## 7. Lifecycle (every artifact)

1. **Author** in Studio against the canonical schema.
2. **Validate**: schema, terminology codes resolve, dependencies exist, CQL compiles, projections are valid, unmapped codes flagged.
3. **Review** clinically: draft -> reviewed -> published -> deprecated, with a named reviewer.
4. **Version and publish** to the Marketplace (stable ID, semantic version, dependencies, license notes).
5. **Project** to the native package and the FHIR package.
6. **Consume**: internal apps, the external connector, and both analytics apps.
7. **Feed back**: interaction log and mapping coverage return to authors as proposed revisions.

---

## 8. Suggestion service

**Channel A, authors (in Studio)**

- Completeness: missing dependencies, thin pathways.
- Reuse: an existing element covers this concept.
- Mapping: proposed SNOMED/LOINC/ICD codes; crosswalk gaps.
- Related knowledge: elements and pathways that usually go together.
- Consistency: conflicts with existing rules or versions.
- Usage feedback: rarely captured elements, form questions with missing data.

**Channel B, EMR and analytics users**

- EMR users: missing elements, relevant forms or pathways, what to explore next, always as optional suggestions.
- Analytics users: related elements to chart, related pathways, comparable cohorts, care-gap prompts.
- Feedback: accept, dismiss, not relevant, with an optional reason.

**Loop.** Suggestion shown -> response logged against the relation or rule that produced it -> statistics updated -> surfaced to authors as proposed revisions -> reviewed -> new version.

Suggestion labels distinguish: *suggestion*, *indication for assessment*, *confirmed finding*. BMI alone never confirms a diagnosis or pathway eligibility.

---

## 9. Phases and chunks

### Phase 0: Foundation
- **0.1 Audit the Marketplace repo.** Document current artifact types, schemas, folder layout and how Studio, EMR Enhancer and CCIS consume it. *Done when:* a short audit note lists what exists and what is demo-only.
- **0.2 Conventions.** Folder layout for new artifact types, ID format, semantic versioning rules, naming. *Done when:* conventions file committed.
- **0.3 Close decisions D5-D7.** Record the final choices in section 2.

### Phase 1: Element schema and bindings
- **1.1 Element JSON Schema** (section 4) with validation.
- **1.2 Binding model:** internal and external bindings, many per element.
- **1.3 Crosswalk model** with map type, source version, review status.
- **1.4 Migrate the 11 existing elements** to the new schema.
- **1.5 Element validator** (CLI plus CI check). *Done when:* all migrated elements validate and errors are readable.

### Phase 2: Terminology and mapping
- **2.1 Terminology reference records** (system, version, license note; no redistributed content).
- **2.2 Crosswalk records** for the vertical-slice elements (ICD, local codes).
- **2.3 Inbound resolver:** code from any system -> element.
- **2.4 Outbound resolver:** element -> codes and FHIR representation for a consumer.
- **2.5 Mapping coverage report** (mapped vs unmapped, by element and system).

### Phase 3: Relationship layer
- **3.1 Relation schema** (section 5).
- **3.2 Author initial relations** for the slice (diabetes, hypertension, metabolic risk).
- **3.3 Relation validator:** dangling references, invalid types, cycles where disallowed.
- **3.4 Graph queries:** bottom-up (from an element), top-down (from a disease), context-driven (from a patient's available elements).

### Phase 4: Artifact types and packaging
- **4.1 Internal forms** built from elements.
- **4.2 Trajectories and pathways** linked to elements and forms.
- **4.3 CQL libraries and decision-support packages** (triggers, eligibility, missing-data checks).
- **4.4 Analytics specs** for case and cohort apps, expressed on elements.
- **4.5 Dependency and compatibility metadata.**
- **4.6 Review status, provenance and license fields** across all artifact types.

### Phase 5: Projections
- **5.1 Native package** (everything, for internal apps).
- **5.2 FHIR package** (ObservationDefinition/StructureDefinition, ValueSet, CodeSystem references, PlanDefinition, Library/CQL, Measure; **no Questionnaire**).
- **5.3 Projection validation** against FHIR validators. *Done when:* generated output validates with no manual edits.

### Phase 6: Suggestion engine
- **6.1 Author suggestions** (Channel A rules from section 8).
- **6.2 Context suggestions** from a patient's available elements (Channel B, EMR).
- **6.3 Analytics exploration suggestions** (related elements, pathways, cohorts).
- **6.4 Interaction log** (what was suggested, from which relation or rule, and the response).
- **6.5 Feedback reports to authors** (proposals only, never auto-applied).

### Phase 7: Consumers
- **7.1 Studio** shows Channel A suggestions during authoring.
- **7.2 EMR Enhancer and CCIS** consume the native package and Channel B.
- **7.3 Case and cohort analytics apps** read element definitions and analytics specs.
- **7.4 External connector** (CDS Hooks / FHIR API) plus a **field-mapping tool** for an EMR to map its own fields to elements.

### Phase 8: Vertical slice and hardening
- **8.1 Slice content:** 20-30 diabetes and hypertension elements (BMI, blood pressure, HbA1c, fasting glucose, creatinine, eGFR, albuminuria, and so on) with bindings, crosswalks and relations.
- **8.2 End-to-end test:** author -> validate -> publish -> project -> internal use and external suggestion -> analytics -> feedback.
- **8.3 Clinical review pass** on slice content; update review status.
- **8.4 Demo and gap list.**

---

## 10. Risks and out of scope

- **Content is demo-only and not clinically reviewed.** Nothing is clinical advice until Phase 8.3 is done.
- **Terminology licensing** (SNOMED CT, LOINC, ICD maps) needs a check before any public distribution.
- **ICD mapping fits conditions better than observations**; expect uneven coverage.
- **Out of scope for v1:** derived (data-driven) relations, automatic knowledge updates, external FHIR SDC forms, full terminology server hosting.

---

## 11. Progress log

| Chunk | Status | Notes |
|---|---|---|
| 0.1 | [ ] | |
| 0.2 | [ ] | |
| 0.3 | [ ] | |
| 1.1-1.5 | [ ] | |
| 2.1-2.5 | [ ] | |
| 3.1-3.4 | [ ] | |
| 4.1-4.6 | [ ] | |
| 5.1-5.3 | [ ] | |
| 6.1-6.5 | [ ] | |
| 7.1-7.4 | [ ] | |
| 8.1-8.4 | [ ] | |

**Next task:** 0.1 Audit the Marketplace repo.

---

## FHIR EMR plan (added 2026-12-08)
A FHIR R4 EMR is planned beside this work. See [`FHIR_EMR_INTEGRATION.md`](FHIR_EMR_INTEGRATION.md). It does not change the task order in this file.
