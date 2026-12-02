### Keep wrapped record names complete at every width

- **What happened:** `RecordHead wrap` still cut names on desktop, and the phone cut them after two lines.
- **Root cause:** Wrapping lived only in the phone rules, with a line clamp, while the desktop head kept its fixed height.
- **Error class:** Responsive contract drift between text wrapping and its containing layout.
- **Guard:** A browser test checks complete names, contained actions and identical server and mounted geometry at 1440, 1024 and 390 px in Chromium and WebKit. Server markup also retains the wrap marker when a name has a meta line.
