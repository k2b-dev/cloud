### Keep catalog styles out of the documentation reader

- **What happened:** A large gap separated the navigation cards from the footer on wide screens. Guides also downloaded the entire UI kit.
- **Root cause:** A catalog rule forced the reader into two columns. The section outline needed a third column, so the browser placed it in a new row under the sidebar.
- **Error class:** A page-specific stylesheet changes the layout of unrelated pages.
- **Guard:** The Spaces browser tests check the outline position, footer gap and stylesheet links. They also check that the API still renders its search icon.
