### Recent policy changes disappeared on narrow screens

- **What happened:** The Code policy hid the names, changes, and link to the full history on a phone.
- **Root cause:** A container rule removed the context column below 1080 pixels without moving its content elsewhere.
- **Error class:** A responsive layout removed a path to information.
- **Guard:** `CodeArea.browser.test.ts` checks both histories at desktop and phone widths, including the link's hit target. A `Pane.Split` now stacks the recent changes below the form.
