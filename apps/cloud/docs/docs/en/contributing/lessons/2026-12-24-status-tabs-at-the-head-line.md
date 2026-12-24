### Tabs in a pane's status stuck to the line of the head

- **What happened:** The words of tabs in the `status` of a pane stood right under the line of the head, with more room below them than above.
- **Root cause:** Tabs take their height from the place around them. The `status` slot gave them none, so they were as high as their words and the room above their mark. The guard for this slot measured only where the tabs start.
- **Error class:** A component relies on the height of its slot, and in a slot without that rule it shrinks to its content.
- **Guard:** `packages/ui/src/v2/status-tabs.browser.test.ts` now also measures the height of the tabs and the middle of their words, alone, under a head, under a head that scrolls away and in a `Bar`.
