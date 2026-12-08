### The sign of a notice stood between the lines of its wrapped title

- **What happened:** a notice with a title that wrapped onto two lines showed its sign between the two lines instead of beside the first.
- **Root cause:** the sign of a titled notice took the grid's centring, which centres it on the whole title row. The untitled notice and the deeds already followed the first line.
- **Error class:** one part of a row placed by a different rule than the parts beside it.
- **Guard:** the sign of a titled notice starts on the title's first line. `notice-alignment.browser.test.ts` now has wrapped titles and checks the sign against the first line at 1440 and 390 px.
