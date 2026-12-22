### Mailbox views lost their links in the More menu

- **What happened:** People could open a view in place but could not copy its link or open it in a new tab from More. The menu still counted a view after it moved to the tab row.
- **Root cause:** Mail gave the menu a click handler and kept the selected view in both lists. A test exercised a tab strip that the mailbox no longer rendered.
- **Error class:** A second representation of a navigation target lost browser link behavior.
- **Guard:** The mailbox browser tests check the addresses, modified clicks, keyboard navigation and the set of views after a selection using the same tabs and menu as the app.
