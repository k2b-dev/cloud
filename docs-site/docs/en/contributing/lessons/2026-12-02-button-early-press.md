### A failure's retry skipped what the app does after a success

- **What happened:** The Accounts migration (#5106) failed on the phone. A person reviews a draft's recipients, the review fails, and they press "Erneut versuchen" in the toast. The review ran again, but the dialog never opened.
- **Root cause:** A v2 `Button` bound to a mutation used its own `action` as retry only when it had recorded the press itself. In every other case it fell back to `mutation.retry()`. That repeats the request but skips what the app does after a successful `mutate()`, here opening the dialog. The press went unrecorded in two cases:
  - on the phone, the Workspace's floating copy of the head button started the call;
  - a quick first click came before the button's lazily loaded watcher existed.
- **Error class:** Retry repeated the transport instead of the deed, and lazy loading dropped state that the first interaction needs.
- **Guard:** `button-mutation.browser.test.ts` in `packages/ui` has two tests. Both fail on the old code and pass in Chromium and WebKit:
  - a call that no button pressed must retry with the bound button's action;
  - for rows that share one mutation, a press in the same task as the render must retry that row.
