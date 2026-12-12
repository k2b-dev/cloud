### A text action ignored the start edge of its value

- **What happened:** Switching a flush action from ghost to text moved its words into the value column.
- **Root cause:** Both buttons render the flush attribute, but only the ghost variant offset its inset.
- **Error class:** A shared alignment option stopped working across variants.
- **Guard:** `ghost-flush-edge.browser.test.ts` measures both variants in both writing directions, including their clickable edges and room for keyboard focus.
