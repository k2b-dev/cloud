### Long names split inside words and hidden rows left a trailing line

- **What happened:** A long account identifier wrapped inside a word on phones. A hidden last row left a line below the last visible row.
- **Root cause:** The heading allowed arbitrary breaks, and dividers depended on the final child in the DOM.
- **Error class:** Layout rules confused text length with word boundaries and DOM position with visible order.
- **Guard:** Object head tests measure the avatar, actions, text and copy target at narrow widths. The section tests hide the final row and check the remaining borders.
