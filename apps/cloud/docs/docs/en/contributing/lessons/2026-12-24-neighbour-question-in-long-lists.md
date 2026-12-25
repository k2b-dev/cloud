### A question about the next row slowed long lists down

- **What happened:** After marked rows lost the lines above and below them, each scroll step of a long list took a quarter longer. The nightly scroll budget went red on slower runners, and two releases shipped the slower list.
- **Root cause:** The row before a marked one removed its own line with `:has(+ …)`. A virtual list adds and removes rows at every step, and the browser then asks that question again for the rows around each change. Leaving the rows out was not enough for tables. Their spacers matched the rule too and cost the same.
- **Error class:** A style rule whose cost depends on how often its elements come and go, checked only for how it looks.
- **Guard:** The repository rule `v2-row-neighbour-has` refuses `:has()` with `+` or `~` on the slots of a virtual list, on its details and on table rows unless the selector leaves out `[data-virtual-index]` and `.k2-virtual-gap`. In a long list the marked row covers the line above it itself. `packages/ui/src/v2/row-separators.browser.test.ts` reads the lines from the painted picture, so it holds for both ways to hide one.
