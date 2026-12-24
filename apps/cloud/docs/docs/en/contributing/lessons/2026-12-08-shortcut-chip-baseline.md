### A shortcut beside a label sat off its baseline and looked heavy

- **What happened:** In the wide app bar, the shortcut beside "Suche" showed two boxed caps, "Strg" and "K", with a raised bottom edge. The caps sat lower than the word "Suche", and the row read as heavy. The v2 `Kbd` drew one filled box per key in the same way.
- **Root cause:** The app bar's caps were the older `k2b-kbd__key` keycaps: a 2 px inset bottom shadow faked a raised key, and each key drew its own box. The caps stood in an inline line inside a centred flex item, so their baseline followed the inherited 16 px strut, not the 13 px name beside them.
- **Error class:** A hint that stands beside text in a row draws its own boxes and line box instead of sharing the row's baseline and staying inside the label's line.
- **Guard:** `packages/cloud/src/ssr/rail-names.browser.test.ts` measures the baseline of the name and of the shortcut's words in the app bar (at most 1 px apart), keeps the chip inside the name's line box and checks that hover and focus move nothing. `packages/ui/src/v2/kbd.browser.test.ts` does the same for `Kbd` in a sentence and in a menu entry. Both run in Chromium and WebKit.
