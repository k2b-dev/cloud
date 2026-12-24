### Row titles looked like plain values

- **What happened:** Titles that opened entries looked like plain values. Hovering over a grid row hid its selection tint, and a disabled link button could inherit the row's pointer. Narrow cells cut off the focus ring of a text link.
- **Root cause:** A list row stretches an empty control over a separate title. A table resets the title control's styles, applies hover and cursor rules to the whole row and reserves focus space only for the row opener.
- **Error class:** Visual feedback follows a container instead of the interactive target.
- **Guard:** `packages/ui/src/v2/row-links.browser.test.ts` checks titles, plain values, row actions, disabled links and selection in both themes at desktop and phone widths. `table-mark-centre.browser.test.ts` measures the space around focused row and text links.
