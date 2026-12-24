### Phone loading rows omitted slots and a chip baseline

- **What happened:** An ungrouped phone table lost its lead, time and marks during loading. In WebKit, loading a 100-row list with chips shortened it by 50 px.
- **Root cause:** Only grouped tables derived the phone loading shape from existing rows. The marks skeleton also lacked the status dot that supplies a chip's first flex baseline: in WebKit a wrapped log row measured 72.5 px loaded and 72 px loading, while time alone matched exactly. A generic chip shape also changed text marks, so tables retain their known marks unseen and standalone loading offers an explicit chip shape.
- **Error class:** A loading state copies outer dimensions without sharing the result's slots and baseline structure.
- **Guard:** `packages/ui/src/v2/loading-shape.browser.test.ts` compares every row and whole-list height with zero tolerance at 390 px in Chromium and WebKit, including ungrouped phone tables with marks, avatars, selection, mixed shapes, excess loading rows, no data and 100 rows. Time-only and chip-only cases isolate baseline changes. The documentation screen tests retain the approved loaded layouts.
