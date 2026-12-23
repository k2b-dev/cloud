### Record links and section actions were hard to tap on tablets

- **What happened:** Short links in a record and adjacent section actions gave a finger less than 44 × 44 px, even on a wide tablet.
- **Root cause:** Standalone links inherited the height of a line of text. Section actions kept the 28 px text button height on touch screens.
- **Error class:** A compact visual size also sets the hit area, regardless of the input device.
- **Guard:** `packages/ui/src/v2/record-content.browser.test.ts` measures touch targets and checks which element receives a tap at each edge. It also checks the adjacent copy button, links inside sentences and the fixed height of virtual rows.
