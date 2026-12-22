### Keep the Same Controls While a Pane Loads

- **What happened:** The Mail search field disappeared while the list became interactive. In a short window, a submenu could open below the bottom edge.
- **Root cause:** A rule for a pane with its own search field also hid the header field in panes with tabs. A menu used the entire window height even when the space below its trigger was smaller.
- **Error class:** A layout rule used the outer container as a substitute for the space and controls actually available.
- **Guard:** The Mail browser tests compare the server and interactive views at several widths. A keyboard test opens both menu levels at a height of 445 px, checks their bounds, then returns focus to the trigger.
