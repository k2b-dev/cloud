### Long field labels escaped their columns

- **What happened:** Unbroken field labels overlapped the neighbouring column on desktop and were cut on phones. A form bar also cut the installation name without an ellipsis.
- **Root cause:** Field labels combined an unbounded flex text item with a fixed 20 px grid row. Text inside a bar’s Inline could not shrink, so Inline clipped it before the text could draw an ellipsis. The Grids configuration editor and filter editor heading also left text items at their intrinsic minimum widths.
- **Error class:** Intrinsic text sizing escapes a constrained grid or flex item.
- **Guard:** `packages/ui/src/v2/field-overflow.browser.test.ts` checks server and mounted fields in two-column grids and label-left rows at 1440 and 390 px, including two-line clamps, complete accessible names, title hints, short-label heights and the public form bar. The Grids configuration and FilterBar browser suites also check long editor labels.
