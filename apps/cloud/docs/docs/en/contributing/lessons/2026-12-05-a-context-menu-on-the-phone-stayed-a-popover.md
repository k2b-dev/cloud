### A context menu on the phone stayed a popover at the finger

- **What happened:** Every v2 menu opens as a sheet on the phone, but `Menu.Context` still opened a small popover at the finger after a long press. On the Grids board, the card's "Status ändern" menu had no head and was hard to hit at 390 px.
- **Root cause:** `@ui-sdk/core` forces the popover presentation for any menu opened through its context trigger, whatever the menu's own `presentation` says. `Menu.Context` bound that trigger on every width. The phone case was a `test.todo`, so no test failed.
- **Error class:** A presentation forced by the upstream trigger kind, hidden by a pending test for the missed case.
- **Guard:** On the phone, `Menu.Context` binds the long press and the menu key itself and opens the menu without the core context trigger, so the sheet presentation holds. `menus.browser.test.ts` opens the menu at 390 and 1440 by long press and by the menu key in Chromium and WebKit and checks sheet or popover, keyboard, Escape, focus return and unchanged row boxes. The board and Mail browser tests open their row menus by long press at 390.
