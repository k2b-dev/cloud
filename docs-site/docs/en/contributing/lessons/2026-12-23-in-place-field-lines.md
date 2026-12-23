### Fields edited in place looked marked and changed their type on focus

- **What happened:** Values edited in place carried a dashed line under every word, and a Markdown note switched to another font and other line breaks when editing started. An invalid field turned blue on focus, and a date with a time never showed its error.
- **Root cause:** The resting look was built as a decoration of the text instead of a state of the field, and the note's reading and writing views each set their own type and inset. The error rule was weaker than the focus rule, and the two parts of the date field were cut off from the field's error together with its label.
- **Error class:** Two states of one control are styled as two designs, so a change of state moves the text or hides another state.
- **Guard:** `input-subtle.browser.test.ts` and `editor-font.browser.test.ts` compare the text's font and place at rest, under the pointer and while editing. `input-subtle.browser.test.ts` also checks the error under focus and both parts of a date with a time.
