### Switching between a table and tiles lost the visible article

- **What happened:** The requested article opened underneath the column and group headings. Switching back to tiles could show the preceding article instead.
- **Root cause:** The virtual list treated a starting key like a saved pixel offset and waited for an unrelated page to load. The example then chose the first link inside the pane, including links behind a sticky heading.
- **Error class:** A row inside the scroll area can still be hidden by another element.
- **Guard:** `virtual-list.browser.test.ts` checks both edges of the requested row and holds the next page back to check the position before and after it arrives. `article-table.browser.test.ts` checks the same article by ID before and after each switch, with and without groups, on desktop and phone.
