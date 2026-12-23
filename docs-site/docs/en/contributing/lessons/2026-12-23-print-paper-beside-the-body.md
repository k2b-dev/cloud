### Printing an open file printed the page's note instead

- **What happened:** Print in the Lightbox gave one sheet with "This view does not print well." The file itself was missing. In the same review the focus ring of the search in Files was cut off at its upper edge.
- **Root cause:** The Lightbox put its paper into the body. The print styles of Cloud hide every part of the body that is no print region, with more weight than the rule of the paper, and show the note of `Layout`. The Lightbox tests print on a page without `Layout`. The search field stood at the edge of a surface that cuts off its content, and the ring reaches 3 px past the field.
- **Error class:** A part of `@k2b/ui` that takes over the page works alone, but not inside the page rules of its host. A focus ring outside a control needs room where a scroll surface begins.
- **Guard:** `print.browser.test.ts` opens the Lightbox over the real `Layout`, with and without a print region, and checks that only the file prints. `FolderView.browser.test.ts` checks at 1440 and 390 px that no surface around the open search cuts off its ring.
