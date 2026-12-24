### Inserting one row made the browser check every possible leading element

- **What happened:** In a virtual mail list, adding one row could spend most of a frame recalculating styles in Chromium and several frames in WebKit.
- **Root cause:** Alignment and divider rules used relational selectors that enumerated the possible children of the leading slot and searched each row for its trailing actions and marks. Even an unrelated insertion could make the browser test many combinations of ancestors and descendants.
- **Error class:** A structural selector makes the cost of a small edit depend on the size of the surrounding interface.
- **Guard:** `row-lead-children.render.test.ts` checks that rows, loading rows and digests expose the slots they render. It also checks that the stylesheet uses these markers and avoids inspecting the children.
