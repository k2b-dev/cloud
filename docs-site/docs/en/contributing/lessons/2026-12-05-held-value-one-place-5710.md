### A node value broke Facts and Cells when loading turned on

- **What happened:** `Facts` and `Cells.Cell` showed their island's error
  fallback when `loading` turned on for a row whose value was a DOM node made
  once, such as a link. Solid threw a `HierarchyRequestError`. String values
  and rows added together with `loading` worked.
- **Root cause:** The value was written twice: once as the children of a `Show`
  and once inside the `PlaceholderValue` fallback. When `loading` switched, the
  fallback moved the node into its held slot while the old branch still
  referred to it as its current content. Replacing that content then inserted
  the node's new parent into the node itself.
- **Error class:** The same JSX value is rendered in two branches or two places.
  This works for strings and for JSX that is created again on each read. It
  breaks for a node created once, which can only stand in one place.
- **Guard:** `HeldValue` in `packages/ui/src/v2/states.tsx` resolves a value
  once and keeps it in one slot whether it is loading or not. `Facts`,
  `Cells.Cell` and `Figures` use it. The browser test
  `packages/ui/src/v2/loading-node.browser.test.ts` switches `loading` on, off
  and on again for node values in `Facts` and `Cells.Cell`.
- **Second gap:** The held slot has no box of its own (`display: contents`).
  The shared layout measurement counted a text only when its parent element
  had a box, so every held value dropped out of the type-role check. It now
  measures such a text in the nearest box around it and takes visibility from
  its own element.
