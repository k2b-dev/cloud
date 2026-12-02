### A quick first press lost its retry

- **What happened:** The Accounts migration (#5106) failed in WebKit only. A person reviews a draft's recipients, the review fails, and they press "Erneut versuchen" in the toast. The review ran again but the dialog never opened.
- **Root cause:** A v2 `Button` bound to a mutation loads its failure watcher after mount, to keep islands small. The watcher also recorded which button started the call. A press that came before the watcher had loaded was not recorded, which in a slower engine is the first click on a fresh page. Retry then fell back to `mutation.retry()`. That repeats the request but skips what the app does after a successful `mutate()`, here opening the dialog.
- **Error class:** Lazy loading moved state that the first interaction needs out of the part that exists at that interaction.
- **Guard:** In `button-mutation.browser.test.ts` in `packages/ui`, the harness presses the button in the same task as the render, before the watcher can load. The test expects the toast's retry to run the button's own action. It fails without the fix in Chromium and passes in Chromium and WebKit.
