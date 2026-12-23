### Read the new scroll position before loading the next page

- **What happened:** Selecting Newest entries in the log history could immediately load the older page again.
- **Root cause:** A virtual table kept a focused row in the DOM while it was off screen. Revealing that row scrolled the browser, but the next page could arrive before the scroll event updated the virtual window.
- **Error class:** A continuation decision uses an outdated viewport after a programmatic scroll.
- **Guard:** The log history tests scroll to the end and return to the start with and without a focused first row. Both layouts must issue exactly one request for the first page and show its first entry.
