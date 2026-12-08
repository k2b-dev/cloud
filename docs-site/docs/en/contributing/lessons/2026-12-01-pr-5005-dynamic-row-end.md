### A status beside a menu grew its row

- **What happened:** An image row grew from 53 to 57 px when decoding finished and its target format appeared beside the menu. Following rows moved down.
- **Root cause:** The end joined the grid's baseline group when text appeared. Its 28 px control still contributed extra descent to baseline sizing despite the negative margins on the end, expanding the first track from 20 to 24 px.
- **Error class:** A control's box participates in text baseline sizing across a state transition.
- **Guard:** `row-geometry.browser.test.ts` checks exact row and table boxes before, during and after a status appears beside a menu, with one, two and three lines, times, marks, progress and empty cells at desktop and phone widths. The margins now belong to the control beside the text. `row-baseline.browser.test.ts` checks shared text baselines; `ImageConverter.browser.test.ts` checks the real decoding transition.
