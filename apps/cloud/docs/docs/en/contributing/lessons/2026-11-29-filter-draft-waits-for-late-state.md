### A new filter's editor vanished for a moment when the app took the value in late, and Escape got lost

- **What happened:** On the Spaces board in WebKit, Escape right after picking the value of a new filter could do nothing, and the editor stayed open (#4671). The board takes a filter change into its state only after the route has loaded.
- **Root cause:** `FilterBar` ended the draft of the new filter as soon as it wrote the address. Until the app's `state` held the value, the field was neither a draft nor an active filter, so its statement and the open popover were unmounted and mounted again when the state came. An Escape in that gap found no layer to close.
- **Error class:** A component that drops its own UI state on the assumption that a controlled `onChange` updates its props in the same tick.
- **Guard:** The draft now ends when a new `state` holds a value for it, and closing the editor keeps a draft whose value is on its way. `filter-bar.browser.test.ts` ("a value an app takes in late …") was red with the statement gone before the fix. Its demo's `_late` flag holds the state back by 300 ms, as the board does.
