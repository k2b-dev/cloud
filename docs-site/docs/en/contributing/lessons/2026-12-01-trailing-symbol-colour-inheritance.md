### Trailing symbols inherit their label's colour

- **What happened:** The end symbols of inactive v2 tabs appeared darker than their labels, also after a tab folded into More.
- **Root cause:** An explicit icon tone overrode the label's colour; existing direct-child selectors also colour active leading icons and menu chevrons.
- **Error class:** A decorative child receives an independent colour instead of inheriting its control's state.
- **Guard:** `tabs-room.browser.test.ts` compares computed symbol and label colours on inactive, hovered, focused and active tabs, and on the folded menu entry, in Chromium and WebKit.
