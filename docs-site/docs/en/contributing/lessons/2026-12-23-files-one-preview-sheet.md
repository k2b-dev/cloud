### Each kind of document had its own frame in the small preview

- **What happened:** In the details of a file, a PDF filled the width of the frame without an edge. A text stood on a narrow sheet with wide edges. The page of a spreadsheet was so small that nobody could read it.
- **Root cause:** Two parts draw the small preview: one shows the picture of a page, the other shows text. Each part had its own sizes. The test compared the outer frame only.
- **Error class:** Two parts draw the same thing with their own numbers, and the test looks at the box around them.
- **Guard:** One CSS rule sizes the sheet for every kind of document. The browser test of the small preview measures the edge on all four sides for each kind. It reads the cells of a workbook in the preview, and it checks a page that is still being drawn, a slide and a file without a page.
