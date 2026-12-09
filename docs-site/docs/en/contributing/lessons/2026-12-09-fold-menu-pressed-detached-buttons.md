### A folded deed did nothing after the app drew its deeds again

- **What happened:** In Mail's selection bar, "Als gelesen markieren" from the "…" closed the menu and did nothing. No request left the page and the selection stayed. It showed once the selection started on one row and then grew to all rows. Mail then made its actions anew with the same words.
- **Root cause:** The bar's fold (`bar-fold.ts`) drew its menu again only when the words or states of the folded buttons changed. New buttons with the same words kept the old menu. Each entry pressed the button it was made from, which was no longer in the page.
- **Error class:** A cache keyed by what an element shows, not by the element itself, keeps acting on a detached element after a redraw.
- **Guard:** The fold draws its menu again when the folded buttons are other elements, as well as when their words change. `bar-fold-redrawn.browser.test.ts` draws a selection's deeds again with the same words and presses the last folded deed, by pointer and by keys. It checks that the deed of the newest drawing runs.
