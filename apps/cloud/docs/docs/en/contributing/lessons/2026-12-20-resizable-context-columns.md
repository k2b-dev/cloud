### Keep context columns resizable

- **What happened:** The side columns of records, fields, bases, Code projects and the SQL console had a static line. Some lines stopped at the last entry.
- **Root cause:** The drawings sized columns and drew their edges independently of the workspace. The layout check also skipped the line of a shared Seam inside a Canvas while measuring its grip.
- **Error class:** Missing interaction and incorrect layout measurement.
- **Guard:** Grids browser tests measure the edge against the workspace and drag, move and reset each separator. The UI test removes a Seam line to prove that the layout check can detect a missing divider.
