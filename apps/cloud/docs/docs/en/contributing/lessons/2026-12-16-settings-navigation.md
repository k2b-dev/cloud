### Mailbox Settings Hid the Last Tab

- **What happened:** At 1440 × 900 pixels, a mailbox manager had to scroll to see the last tab. The people and avatars also started farther right than the search field.
- **Root cause:** Five headings and a long label for the connection pushed the last tab below the window. The tests clicked each tab, so the browser scrolled it into view. The panel, section, and row each added their own inset.
- **Error class:** A browser can scroll a control into view before a test checks its initial position.
- **Guard:** The mailbox settings browser test opens every available category for a manager with calendar access and measures the tab list before the first click. Smaller windows still let people scroll to every tab. Tests compare the leading edges of headings, search, labels, and faces on wide and narrow screens.
