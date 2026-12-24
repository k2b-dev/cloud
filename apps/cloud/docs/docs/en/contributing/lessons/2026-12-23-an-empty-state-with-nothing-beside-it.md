### An empty state was right in its own column and wrong in the whole view

- **What happened:** A search without a hit showed its picture and sentence in the list. The separator and a wide, empty preview stayed beside it. In the SQL console, an empty list in the side showed a bare sentence. A failed search for Pulse sources showed the browser's own "Failed to fetch".
- **Root cause:** Each state was checked as a component and not as the screen a person sees. One test even expected the preview to be there and empty.
- **Error class:** A state is tested in its own box, and what remains around it is not.
- **Guard:** The search test now measures the state against the whole dialog and expects no separator and no preview beside it. The SQL test counts the picture in every tab of the side, and a Pulse test cuts the connection and expects the page's language and a way to try again.
