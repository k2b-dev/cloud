### A record's identifier was cut off without "…"

- **What happened:** In a v2 detail of 560 px (Tools) and at 1024 px, a `RecordHead` with a long name and two identifiers cut an identifier's words off at its edge; `measureV2Layout` reported "span.k2-record-id … cuts its line without "…"", while the documentation promised "cut, then out of sight".
- **Root cause:** The identifier is an `inline-flex` box with `overflow: hidden`; a flex box cuts its text without drawing an ellipsis, and the words had no part of their own that could carry `text-overflow`.
- **Error class:** Text that should end with "…" placed directly in a flex or grid box that shrinks, where `text-overflow` has no block of its own to act on.
- **Guard:** `record-ids.browser.test.ts` renders the 560 px detail at 1440 and 1024 px and requires every cut identifier to end with "…" and the layout measure to find no cut line.
