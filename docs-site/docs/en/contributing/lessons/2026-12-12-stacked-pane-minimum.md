### A stacked pane kept its desktop minimum width

- **What happened:** A narrow phone could cut off the right side of a pane with a declared width. In Mail's phishing protection at 390 px, the list pane stayed 520 px wide, so "Regel hinzufügen" and "Weitere Aktionen" stood past the edge of the screen, out of reach. The Mail browser test still passed: it only looked for the open tab, which had room only because the pane ran past the screen.
- **Root cause:** The phone layout reset the width of every pane but reset the minimum width only for flexible panes.
- **Error class:** A desktop sizing constraint survived a responsive layout change, and a test that checked only what is visible could not see what was cut off.
- **Guard:** The split-stacks browser test gives the split less room than its first pane’s minimum and checks both pane widths and every visible descendant. The Mail test now checks that both head actions stand inside the phone, and that the menu tab stands for the open tab where not even that tab has room.
