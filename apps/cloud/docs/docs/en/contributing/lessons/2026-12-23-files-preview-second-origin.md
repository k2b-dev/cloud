### File previews failed wherever the storage has its own address

- **What happened:** Markdown, text, CSV and XLSX files showed "The preview could not be loaded" on installations with object storage. The Markdown editor and the page pictures of the PDF merge dialog failed the same way. Pictures and videos worked.
- **Root cause:** The page read a signed storage URL with `fetch`. A browser allows that only when the storage sends CORS headers, and an S3 bucket sends none by default. An `<img>` or `<video>` needs none.
- **Error class:** A page reads from a service whose browser rules the application does not control, and the test puts both on one origin. Playwright hides the fault a second time: `route.fulfill` adds the missing CORS header by itself.
- **Guard:** The Lightbox browser test of Files now runs Cloud and the storage as two real servers on different origins, and the storage sends no CORS headers. It opens every text and table type and checks that the page reads nothing from the storage.
