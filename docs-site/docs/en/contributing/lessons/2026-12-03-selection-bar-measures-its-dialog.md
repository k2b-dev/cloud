### A selection bar in a dialog measured the page behind it

- **What happened:** A `SelectionBar` in a `Dialog` at 1440 px drew "Aufheben", "Drucken" and "Esc" over each other, and in the phone's sheet it covered the dialog's foot buttons.
- **Root cause:** The bar took its room from `closest(".k2-pane")`, the wide pane the dialog opened from, so nothing folded into "…". Its absolute place at the bottom of a pane put it on the dialog's foot.
- **Error class:** A floating part measures or places itself against an ancestor it does not stand in.
- **Guard:** The bar measures the nearest pane or dialog body, and stands sticky at the end of a dialog's body. `selection-dialog.browser.test.ts` checks at 1440 and 390 px that no part of the bar lies over another and that the bar ends above the foot's buttons.
