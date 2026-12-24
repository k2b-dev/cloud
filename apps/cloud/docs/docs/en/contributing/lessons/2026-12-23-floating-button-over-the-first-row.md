### "New above" covered the first row

- **What happened:** On a phone the button "New above" of the activity list lay over the first entry and hid its words and its time.
- **Root cause:** `VirtualFeed` placed the button a fixed distance under the top, just below the group heading that stays there. That spot is always the first row. The test looked for the button and its number, not for what lies under it.
- **Error class:** A floating control is placed by a fixed distance, and nothing checks what it covers.
- **Guard:** With `stickySeparators` the button stands at the end of the heading's line, which has no words there, and no row moves. The browser test "arrive above" in `virtual-list-start.browser.test.ts` measures the button against the heading's line and its name.
