### An inset notice in a dialog lost its bottom edge

- **What happened:** In Grids v2's "Import abgebrochen" dialog, the red inset `Notice` ("Grids hat nichts angelegt.") drew its frame on three sides; the maintainer saw the bottom edge as cut off.
- **Root cause:** `v2.css` removed the bottom line of every `.k2-notice` inside a dialog (`.k2-dialog .k2-notice { border-bottom: 0 }`). The rule was written for the band notice, whose line separates it from what follows, and also hit the inset notice, whose frame runs all round.
- **Error class:** A rule for one variant of a part, written against the part's base class, takes a side of the frame from another variant.
- **Guard:** The rule now reads `.k2-dialog .k2-notice:not([data-inset])`. `packages/grids/src/frontend/v2/transfer/transfer.browser.test.ts` checks that the notice in the failed-import dialog has a 1 px frame on all four sides and that its bottom edge lies inside the dialog's scroller, at 1440 and 390 px.
