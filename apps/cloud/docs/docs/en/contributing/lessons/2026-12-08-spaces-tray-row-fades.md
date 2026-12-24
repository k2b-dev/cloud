### The Spaces calendar's task row cut its last words at the edge

- **What happened:** On a wide screen, the row of tasks below a Space's day view held more than fit. Its end stopped hard at the edge, in the middle of a task or of the hint "Drag into free time to plan it".
- **Root cause:** The row scrolls sideways with a hidden scrollbar, but had no fade at its end. A cut word therefore looked broken rather than continued.
- **Error class:** A horizontal strip that scrolls without a visible sign that it goes on.
- **Guard:** `.sp-tray-scroll` ends in a fade over its last 1.5 rem, as `.spaces-pwa-space__filters` does, and the strip keeps 1.5 rem of padding at its end. At the end of the scroll, the fade covers only that padding. `calendar-days.browser-suite.ts` checks at 1440 px that the row overflows, that it carries the fade, and that its hint ends at least 24 px from the edge once scrolled to the end. The test fails with the old CSS.
