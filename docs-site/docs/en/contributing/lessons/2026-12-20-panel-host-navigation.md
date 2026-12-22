### Following a link from a panel could reload the entire app

- **What happened:** Following a link from the panel to another page in the same application could discard the open panel and an unfinished draft.
- **Root cause:** A provider without a leave guard changed the parent location directly. Only the host knows which pages can keep the current shell.
- **Error class:** A child frame bypasses the document that owns navigation and its lifecycle.
- **Guard:** `PanelRuntime.behavior.test.tsx` checks the message and its destination. The twenty swaps in `page-swap.browser.test.ts` start with a link in a real provider frame and preserve its document, draft, and pending read.
