### Text shifted when selectable phone rows finished loading

- **What happened:** The text moved by 24 px when a checkbox appeared and by 32 px when a product picture stood beside it.
- **Root cause:** The placeholders reserved the picture but omitted the selection box and its gap. The tests compared row heights and the presence of pictures alone.
- **Error class:** A loading state preserves row height but changes the horizontal position of the content.
- **Guard:** `loading-shape.browser.test.ts` compares the box, picture, and text with the loaded rows, including the first page and grouped results. `virtual-list.browser.test.ts` compares the same positions while the next page loads.
