### Editing one subject line made Chromium restyle every avatar in the list

- **What happened:** Replacing the text in one virtual row made Chromium check the styles of all visible avatars, icons, and image slots, even though their sizes stayed the same.
- **Root cause:** Selectors for lists, record headers and other controls used `:has()` on an ancestor to style those common elements. Chromium groups the affected descendants across the stylesheet.
- **Error class:** A local change triggers work across unrelated parts of a page.
- **Guard:** `v2-css.test.ts` checks which elements the selectors target. Set shared dimensions on the row and let its children inherit them. When two parts of one control depend on their order, use a sibling selector.
