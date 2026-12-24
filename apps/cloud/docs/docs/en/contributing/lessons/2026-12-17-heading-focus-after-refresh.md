### A live refresh dropped focus after a page change

- **What happened:** Opening a Code project focused its title. The first live refresh left focus on the document body.
- **Root cause:** Navigation gave the heading a temporary negative tab index. Replacing the island with fresh markup lost that attribute before the focus transfer.
- **Error class:** A replacement restores the target element but loses a property needed for browser interaction.
- **Guard:** The island focus and navigation refresh browser suites in `packages/ssr/test/engine` exercise a heading focused before mount and before a live refresh.
