# How the EMR relates to VCC (T-082, S8.11c)
> **PROTOTYPE. Synthetic data only. Not for clinical use.**

**Short answer: the EMR does not use VCC.** Owner decision 2026-12-10 (S6.21, S6.22a): only VCF suggests to the EMR. VCC only displays.

| Question | Answer |
|---|---|
| Does the EMR call VCC? | No. The signals and context routes (`POST /signals`, `POST /context`, `/setup`) no longer exist. |
| Does VCC receive patient data? | No. It takes no patient data over HTTP and stores none. |
| Who suggests forms, contextual elements, pathways and analytics to the EMR? | VCF, from relations that an admin activated there (relations are written and reviewed in the Marketplace). |
| What is VCC for? | Analysts and builders browse the connectome built from the Marketplace: list browser, Marketplace value view, graph explorer (`docs/SIGNALS-API.md` lists the read-only routes). |
| How does a person get from the EMR to VCC? | An optional "Explore" link on problems, lab results and vital signs (EMR, S8.08). It opens `graph.html?q=<code>` in a new tab and carries the code only. It is shown only when `EMR_EXPLORER_URL` is set. |
| Which FHIR versions or profiles? | None: nothing is exchanged. FHIR concerns only the Marketplace packages VCC reads (`docs/FHIR-VERSIONS.md`). |

**Not supported, on purpose:** a FHIR client in VCC (T-080), a CDS Hooks service in VCC (T-081; VCF serves CDS Hooks), a signal viewer for patient Bundles (T-072) and a review screen (T-073). The signal engine in `src/signals/` stays as code with its selftests but has no route.

A link in VCC is package or terminology metadata, not a clinical relationship, and everything in this prototype is draft and synthetic.
