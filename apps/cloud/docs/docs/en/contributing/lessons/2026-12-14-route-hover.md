### A table hover ended against the text

- **What happened:** The route and error rate touched the edges of the highlighted row in the operations overview. Host links inside a group had the same problem.
- **Root cause:** Rows with no horizontal padding align with the section heading. Their hover fill stopped at the text edges.
- **Error class:** A visual state uses the bounds of the content even when the surrounding gutter has room.
- **Guard:** The operations and host browser tests sample the painted row on both sides and check that hovering leaves the contents in place.
