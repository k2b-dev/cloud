### The save bar cut its count on the narrowest phones

- **What happened:** On a 320 px phone the v2 `UnsavedBar` showed "1 Änderu" beside "Verwerfen" and "Speichern" (#5498). At 360 px a count such as "11 Änderungen" was cut the same way.
- **Root cause:** The bar keeps the count and both buttons on one line of fixed height. Both buttons are single words that cannot wrap, so below about 380 px of its pane the count's place shrank under its words, and the count was cut without a sign.
- **Error class:** A one-line bar that sets its parts side by side without a layout for the width where they no longer fit.
- **Guard:** Below 380 px of its pane the bar breaks into two lines, and its column keeps the taller room free. `unsaved-bar.browser.test.ts` checks at 320, 360 and 390 px that the count and both buttons stand whole, two lines below 380 px, and that the bar covers no last row, in Chromium and WebKit.
