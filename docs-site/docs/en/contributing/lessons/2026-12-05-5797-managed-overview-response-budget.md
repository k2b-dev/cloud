### Nested list limits can exceed the response byte budget

- **What happened:** Managed Code lists with many long page titles could exceed the transport limit, so repeating the read could not recover them.
- **Root cause:** Fifty rows could each carry fifty page links; neither character limits nor item counts bounded the complete UTF-8 response.
- **Error class:** A bounded nested collection exceeds its enclosing transport budget.
- **Guard:** The managed-overview contract tests serialize maximum previews with multi-byte text and reject oversized metadata; the Core integration test pins byte-bounded cursor pagination, complete continuation, and unchanged statement counts.
