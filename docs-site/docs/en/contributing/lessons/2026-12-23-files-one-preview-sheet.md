### Each kind of document had its own frame in the small preview

- **What happened:** In the details of a file, a PDF filled the width of the frame without an edge. A text stood on a narrow sheet with wide edges. The page of a spreadsheet was so small that nobody could read it.
- **Root cause:** Two parts draw the small preview: one shows the picture of a page, the other shows text. Each part had its own sizes. The test compared the outer frame only.
- **Error class:** Two parts draw the same thing with their own numbers, and the test looks at the box around them.
- **Guard:** The details show the Lightbox itself, small and in place, so no second part draws a file. The browser test of the small viewer measures place, height, corners and tools for each kind at 1440 and 390 px.
