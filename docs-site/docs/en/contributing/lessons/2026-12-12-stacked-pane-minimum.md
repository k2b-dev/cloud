### A stacked pane kept its desktop minimum width

- **What happened:** A narrow phone could cut off the right side of a form in a pane with a declared width.
- **Root cause:** The phone layout reset the width of every pane but reset the minimum width only for flexible panes.
- **Error class:** A desktop sizing constraint survived a responsive layout change.
- **Guard:** The split-stacks browser test gives the split less room than its first pane’s minimum and checks both pane widths and every visible descendant.
