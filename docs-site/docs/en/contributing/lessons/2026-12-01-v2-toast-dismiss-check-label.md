### Ported screens need the full primitive interaction

- **What happened:** Two v2 primitives lacked what a ported screen needed: an app could not close its Undo toast after undoing from a row, and a Check could not keep its accessible name without visible label space.
- **Root cause:** `useToast` exposed only show, including on the deferred Workspace host; Check always rendered its label in normal flow with an 8 px gap.
- **Error class:** Incomplete public primitive contracts across server markup and deferred browser attachment.
- **Guard:** `toast-action.browser.test.ts` checks selective dismissal without Undo for Workspace and standalone toasters; `attach.browser.test.ts` checks dismissal before live parts load; `server-markup.test.ts` and `form-controls.browser.test.ts` check the hidden label, accessible name, unchanged geometry and touch input area in Chromium and WebKit.
