### A page with several live tables stopped responding while it opened

- **What happened:** The Lists and tables topic took over 20 seconds to become interactive in WebKit. Its server had already sent the examples.
- **Root cause:** Each example replaced its markup and styles, then measured the document before the next example started. The overview's search rules also made changes inside examples affect links throughout the article.
- **Error class:** Alternating DOM writes and layout reads across repeated island instances.
- **Guard:** The island lifecycle tests check that all instances are present when the first measures its content and that a failed measurement leaves the others working. A browser test types into two instances before their scripts load and checks focus and selection after mounting.
