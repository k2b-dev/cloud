### A tapped entry kept its hover colour

- **What happened:** On a touch screen, an entry stayed grey after a tap, as if it were chosen: "More" in the phone menu, and most other parts of `@k2b/ui/v2`.
- **Root cause:** A touch browser keeps `:hover` on the part it tapped last. 100 hover rules in `v2.css` applied on every device, and the others used two different queries.
- **Error class:** Paint for a hovering pointer that also applies without one.
- **Guard:** `v2-css.test.ts` fails when a `:hover` in `v2.css`, in the charts or in the shared navigation stands outside `@media (hover: hover) and (pointer: fine)`. `touch-hover.browser.test.ts` taps one part of each kind and compares the paint of the whole page with the paint before the tap.
