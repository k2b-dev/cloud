### Boxes were set off by a coloured stripe at their start

- **What happened:** A document lead drew a 4 px action-coloured border at its start, a marked diff line a 3 px inset stripe, a discussion thread a 2 px focus-coloured rail while writing, and a Notebooks diagnosis box a 3 px neutral rule. Quotes drew 2 or 3 px rules, depending on the stylesheet. The maintainer rated the thick coloured start line on a box as generated decoration.
- **Root cause:** A start border is the quickest way to make a box look different, and no rule told a stripe from a quote's rule, so each surface chose its own width and colour.
- **Error class:** A box marked by a coloured `border-left`, `border-inline-start`, or inset shadow of 2 px or more at its start, instead of a tint, a dot, or a symbol.
- **Guard:** The `accent-stripes` rule (UI-31) finds such stripes in CSS, `@apply`, and class lists. A quote keeps exactly 2 px, and any other exception names its reason in a comment. `content-styles.browser.test.ts` pins the 2 px neutral quote rule, and `discussion-thread.browser.test.ts` pins the 1 px focus-coloured line while writing.
