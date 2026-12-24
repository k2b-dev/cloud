### Reading a toast label created a new Solid memo on each click

- **What happened:** The Undo and Error states of the dialogs example triggered Solid warnings when the toast read its German button labels.
- **Root cause:** Solid compiled a conditional in the locale prop into a getter that created a memo. The toast read the getter from an event callback outside the component owner.
- **Error class:** A lazy JSX prop allocates reactive state in a callback that cannot dispose of it.
- **Guard:** `topics.browser.test.ts` waits for both translated actions and fails on Solid warnings. The recipe keeps the conditional in a plain locale accessor.
