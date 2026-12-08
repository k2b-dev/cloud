### A section's head action with items was a dead button

- **What happened:** A `Section` or `Group` head action with `items` rendered a button that opened nothing, and `busy` never showed, with no type error.
- **Root cause:** The heads built their own `Button` from the `Action` and copied only some of its fields, so `items` and `busy` were dropped; the same held for the `Group` "…" (`menu`).
- **Error class:** A component that turns `Action` data into a button by hand silently drops the fields `Action` gains later.
- **Guard:** The heads now render through `ActionButton`, the one place that maps every `Action` field; `head-actions.browser.test.ts` opens the menus of a Section action, a Group action and a Group "…", and checks that a busy head action shows progress and keeps its focus. No static check fits, because the remaining hand-built buttons render other data (tabs, links, the floating button).
