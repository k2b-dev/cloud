### An island selector could match its own anchor

- **What happened:** A rule for a group inside a panel also matched a panel that was itself the group.
- **Root cause:** The stylesheet build wrapped the paths in `:has(.group > .child)` in a single `:is()`. Only the child had to be inside the panel. WebKit also lost the child class it uses to narrow the search.
- **Error class:** A CSS transform changes the scope of a relative selector.
- **Guard:** `v2-island-css.test.ts` checks the generated paths. `island-css-cost.browser.test.ts` checks the match with a direct child and both kinds of island wrapper, including the case where the group is the panel itself.
