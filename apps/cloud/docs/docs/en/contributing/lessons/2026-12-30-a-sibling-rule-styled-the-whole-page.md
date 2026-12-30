### A sibling rule made every small change style the whole page

- **What happened:** An element that came or went styled all elements after it again, in every application. On a page with 3,400 elements that was 3,282 of them.
- **Root cause:** Two shapes worked together. Rules such as `> * + *`, `h2 + *` and `> :not([hidden]) ~ :not([hidden])` name nothing before `+` or `~`, so Chromium counts them for every element. That costs something only in a list whose rows have a `+` rule. A rule such as `.fields + :not(.foot)` is tried on every element, which turned every list into one of these. `[class~="not-prose"] *` did the same for each class that changed. Taking out one group of rules changed nothing while another one was left.
- **Error class:** A selector that looks local but makes a small change style the whole page or a whole list.
- **Guard:** The repository rule `css-page-wide-rules` refuses these shapes in the stylesheets of every page. `page-wide-rules.browser.test.ts` counts the elements that Chromium styles for one change, in plain rows and in rows with a `+` rule. The first version of the test had plain rows only and missed most of the old rules.
- **Still open:** The typography rules for what follows a heading or a line name tags on both sides. In a list whose rows have a `+` rule they still style the whole list.
