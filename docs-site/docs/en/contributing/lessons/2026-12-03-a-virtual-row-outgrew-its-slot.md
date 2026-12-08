### A virtual row outgrew its slot on the phone

- **What happened:** Chat's list on `VirtualList` (two lines, 53 px slots) overlapped its rows on the phone and in the side panel: a last message longer than the line wrapped to a second line, and a place's mark grew to 40 px with the phone's 56 px row while the people beside it kept 32.
- **Root cause:** The slot height came from `VirtualList lines`, but the row's own rules still applied inside it: the second line wrapped as in an ordinary list, and the phone rule for rows with a mark (56 px, mark 40) was more specific than the virtual row's `min-height: 0`. The size of a face followed the kind of lead, not the density of the row.
- **Error class:** A fixed-size slot holds content whose own rules can make it taller than the slot.
- **Guard:** `dense-row-media.browser.test.ts` checks at 1440 px, at 390 px and in a column of the panel's width that every virtual row is exactly its slot, each line one line cut with "…", and every face of a two-line row among people is 32 px, while a list of things alone keeps its marks.
