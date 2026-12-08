### A record's main deed stood twice on the phone

- **What happened:** On the phone, an open record whose main deed carries
  `floats` showed it twice: in its `RecordHead` and as the workspace's
  floating button.
- **Root cause:** The stylesheet took the twin out of a head's `Bar` and a
  status row only. A `RecordHead` keeps its deeds in a row of its own, which
  no rule reached. A plain "hide every twin" rule would have taken the main
  deed away from pages whose workspace has no floating button, such as an open
  group in Core.
- **Error class:** A shared head marker (`Button floats`) is honoured in one
  head shape and not in another, because each shape's stylesheet lists its own
  rows.
- **Guard:** `record-head-floats.browser.test.ts` checks, at 390 px:
  - with a floating button, the twin is not in the head or in its line, and
    the "…" holds every other deed;
  - without a floating button, the head keeps its main deed;
  - a focused twin hands the focus to the "…" as the page narrows to the
    phone, also when the stylesheet hides it and drops its focus before any
    event reports the new width. A first hand-off that waited for the media
    query's `change` event passed locally and failed in CI, where the browser
    applied the stylesheet first. The hand-off now checks what is drawn after
    the layout instead of predicting the order.
