### A sibling rule made every small change style the whole page

- **What happened:** An element that came or went styled all elements after it again, in every application. On a page with 3,400 elements that was 3,282 of them.
- **Root cause:** Rules such as `> * + *`, `h2 + *` and `> :not([hidden]) ~ :not([hidden])` name no class on either side of `+` or `~`. Chromium can then not tell which elements they concern, so every element counts. `[class~="not-prose"] *` did the same for each class that changed. Taking out one group of rules changed nothing while another one was left.
- **Error class:** A selector that looks local but depends on every element of the page.
- **Guard:** The repository rule `css-page-wide-rules` refuses these shapes in the stylesheets of every page. `page-wide-rules.browser.test.ts` counts the elements that Chromium styles for one change.
