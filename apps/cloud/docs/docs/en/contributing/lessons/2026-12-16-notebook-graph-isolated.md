### Notebooks with no links lost the graph

- **What happened:** A notebook containing only standalone notes opened a list. A phone could also start with an empty neighborhood around the first note.
- **Root cause:** The graph required an edge even though its model included every visible node in the requested scope. The server drew two default views to accommodate different device widths.
- **Error class:** A valid collection of nodes was mistaken for an empty result.
- **Guard:** Graph tests cover a notebook with no links and a 26-page exhibition notebook with two isolated pages. They check the first view on both screen sizes, searching for an isolated page, filtering and the explicit list view.
