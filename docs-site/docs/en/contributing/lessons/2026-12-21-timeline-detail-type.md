### Opening a timeline entry changed the text spacing

- **What happened:** A timeline passed the layout check until someone opened an entry. Both the extra text and its link used an unsupported line height.
- **Root cause:** The detail set an 18 px line height to fill a 30 px space. The 12 px text normally uses a 16 px line height.
- **Error class:** A layout check on a collapsed control misses content that only appears after a user action.
- **Guard:** `digest-timeline.browser.test.ts` opens the detail on a phone and a desktop, checks the text styles and measures the height of a single line with its padding.
