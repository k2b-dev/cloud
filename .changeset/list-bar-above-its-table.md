---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The search and the filters of a list now always stand directly above its table, below all figures, charts and notices. Before, some pages showed them above the figures and others below. This changes, among others, Runs, Telemetry, browser telemetry, AI usage, sign-in with Linux accounts, the audit log, your account activity, the feedback of a venue and the lists of OAuth and proxy clients. The search, the filters and the first row now also stay where they are when a filter shortens or removes what stands above them. **For your own applications**, `Pane` has the new place `controls` for the `FilterBar` of a list. The pane draws it directly above its content, which begins with the list. Figures, charts and notices go into `above`. A `FilterBar` in `Pane status` keeps working as before.
