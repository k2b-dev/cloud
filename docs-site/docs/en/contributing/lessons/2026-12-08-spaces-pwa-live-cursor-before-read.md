### The Spaces PWA list acknowledged live changes before reading them

- **What happened:** The task list of a Space in the PWA resolved each live batch at once and read the Space 150 ms later. The channel's cursor moved before the read showed the change, so a read that failed lost the change until the next event or return to the tab. A subscription that stopped read once and then followed nothing, without saying so.
- **Root cause:** The island wrote its own `liveConnection` handlers: `apply` and `resync` scheduled a debounced refresh instead of awaiting it, and `unavailable` only refreshed.
- **Error class:** A live subscription that acknowledges events before a covering read resolved, or ends without a visible state.
- **Guard:** Islands follow a channel with `live.create` from `@k2b/cloud/browser/live`, which awaits its `refresh` reads before the cursor moves and reports `"failed"`; `SpaceList.behavior.test.tsx` holds a batch open until the read answers and expects Try again after the channel stopped.
