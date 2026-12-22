### Filtering hid the count and offscreen marks fetched every thumbnail

- **What happened:** Selecting filters removed the toolbar count. A long table fetched even its distant images.
- **Root cause:** The bar only kept the count slot when no filter was active or a search was present. A mark loaded its image eagerly and called decode on mount.
- **Error class:** A shared component lost information about its display context.
- **Guard:** The shipping toolbar test checks the count with two active filters. The identity tests check the server markup, count browser requests before and after scrolling, and keep the record header eager.
