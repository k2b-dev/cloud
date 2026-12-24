### Opening a file large lost the place in the document

- **What happened:** A file beside a task had different controls depending on the application. Opening a generated PDF in a separate tab lost the page the reader had reached.
- **Root cause:** Each host built its own preview and chose how to open the file again.
- **Error class:** A shared interaction depends on state that each caller has to transfer separately.
- **Guard:** The shared viewer carries the page into the overlay. Browser tests open the second page from the host's own button and check the page, the strip of tools and focus after Escape and Close.
