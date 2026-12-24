### The notes list lost its result count

- **What happened:** Neither All notes nor Favorites showed how many notes matched a search or a tag.
- **Root cause:** The list passed its count to a filter bar that reserves the space for the phone sheet when filter statements sit below the search. The active tab had no count.
- **Error class:** A layout change removed the only visible owner of a result.
- **Guard:** Server tests check the count on the current tab for both views. Browser tests filter and sort the list, check the updated count, and rule out a second count beside the search field.
