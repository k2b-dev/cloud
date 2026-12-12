### Phone rows need the same destinations

- **What happened:** Managed pages and run errors vanished on phones.
- **Root cause:** Both appeared exclusively in columns hidden at narrow widths.
- **Error class:** Responsive loss of actions and feedback.
- **Guard:** The Code list browser test checks the actual page link and failure reason at both widths.
