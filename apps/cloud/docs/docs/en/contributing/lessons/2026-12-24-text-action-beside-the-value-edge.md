### A text action ignored the start edge of its value

- **What happened:** An action set to `variant="text"` and `flush` stood 9 px to the right of the value above it. The same action as `ghost` stood on its edge.
- **Root cause:** Every button writes `data-flush`, but the two rules that move the words to the edge named only the `ghost` variant.
- **Error class:** A shared option reaches the markup of every variant, and the stylesheet handles only one of them.
- **Guard:** `packages/ui/src/v2/ghost-flush-edge.browser.test.ts` measures both variants in Chromium and WebKit: alone, as a fact's value, in a pane's column, right to left, and as a menu that keeps room for its longest value.
