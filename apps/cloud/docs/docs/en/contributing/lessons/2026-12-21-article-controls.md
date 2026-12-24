### The article list lost controls between layout changes

- **What happened:** The phone view clipped the article title, hid tabs and let adjacent buttons intercept taps. At 700 px, the table still had column headings, but its column menu was missing.
- **Root cause:** The title, tabs, and controls competed for one line. The filter bar hid the menu before the table switched to phone rows. The icon buttons extended their touch targets into each other.
- **Error class:** A responsive layout can hide actions or leave overlapping touch targets between breakpoints.
- **Guard:** `article-table.browser.test.ts` checks the title and tabs from 320 to 1440 pixels and tests the edges of each touch target on narrow screens. It changes a column on each side of the filter bar breakpoint and checks that the table reflects both changes.
