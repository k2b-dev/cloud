### A Tailwind fallback selector put the sticky table head under its rows

- **What happened:** In a windowed table with sticky first columns, the sticky head cell scrolled under the rows' sticky cells in Chromium.
- **Root cause:** The rule `:is(th, td)[data-sticky]` was compiled with a `:-webkit-any(th, td)` fallback. Chromium gives `:-webkit-any()` the specificity of a class, so the shared rule outranked the head's own `th[data-sticky]` rule and reset its higher `z-index`.
- **Error class:** A build-time selector fallback changes the specificity of a rule that other rules depend on.
- **Guard:** The rule lists `th[data-sticky], td[data-sticky]` instead of `:is()`, and the Accounts browser test checks with `elementFromPoint` that every head cell is on top after scrolling.
