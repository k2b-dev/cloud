---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The color picker has a color wheel, the code, and RGB with a switch to HSL. In browsers that support it, a button picks a color from the screen. The picker loads on its own, so a page does not get heavier at its start.

- A code that is no color stays in its field with the reason below it. It used to go back to the last color without a word.
- A drag, or an arrow key that is held down, is one change to save. Escape during a drag brings the old color back.
- Where a row of colors stands in a form, the code is now in the picker and no longer beside the row. The palette button at the end of the row opens it.
- With "no color", the wheel starts at blue instead of black.
- The words of some colored tags are darker, or lighter on a dark page, so they can be read on every color.
- On a phone, the picker opens as a sheet.
