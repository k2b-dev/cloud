### Keep large image batches responsive

- **What happened:** A batch of 1,000 images stalled the browser before the first row became usable.
- **Root cause:** The list built a preview and two menus for every file as soon as the batch opened.
- **Error class:** Unbounded rendering of a collection.
- **Guard:** The converter opens a batch of 1,000 images at phone and desktop widths. The test counts mounted rows, rotates the first image, selects the last, and checks both edits after scrolling away and back.
