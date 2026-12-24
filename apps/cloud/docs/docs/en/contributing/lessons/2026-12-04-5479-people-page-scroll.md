### Wait for appended rows before scrolling to their end

- **What happened:** The Core people-list WebKit test timed out waiting for the last account after requesting its second page.
- **Root cause:** The test waited for the request to be sent, then scrolled to the first page's end before the response extended the list. With the response held back, scroll height grew from 4,576 to 10,164 px while scrollTop stayed at 3,857 px; the final account remained outside the mounted window. Preserving that position is normal virtual-list behavior.
- **Error class:** A network request is mistaken for the rendered state that a later UI action requires.
- **Guard:** The shell test gates the second-page response and waits for rendered list items to report the complete aria-setsize before its final scroll. It retains the fewer-than-40 mounted-row checks and the exact 231-entry size for 230 unique accounts plus their group heading. No fixed delay or timeout increase is needed.
