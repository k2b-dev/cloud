### File icons touched the edge of the template picker

- **What happened:** The search field had space on both sides, but the file icons touched the left edge of the dialog and phone sheet.
- **Root cause:** The picker used `List flush`, which expects its parent to provide the inset. A dialog lets each child align its contents.
- **Error class:** A child removes spacing that its parent leaves to the child.
- **Guard:** The file picker browser test compares the left edge of a template icon with the search field at phone and desktop widths.
