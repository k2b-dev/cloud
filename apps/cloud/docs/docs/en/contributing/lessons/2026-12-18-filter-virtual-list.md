### Filtering a list forced layout while typing

- **What happened:** Typing in a dialog with 1,000 entries made the browser lay out the filtered results before the input handler returned.
- **Root cause:** Every row update read the list's visibility, scroll offset and viewport height even at the top, where the list had no row to keep in place.
- **Error class:** A data update measures a viewport that a resize observer already tracks.
- **Guard:** The VirtualList browser tests count synchronous layout reads while a search field has focus, check the first results and scroll to the last match in both plain and grouped lists.
