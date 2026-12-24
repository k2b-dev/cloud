### A redirect address broke in the middle of a word

- **What happened:** In a narrow column, `Facts` broke a long address as "genera" and "ted". An ID that fitted on the next line was cut at the end of the first one.
- **Root cause:** A `mono` value had `word-break: break-all`, which fills each line to its last character and ignores the parts of the value.
- **Error class:** A rule for a value without break points is applied to values that have them.
- **Guard:** `technical-values.browser.test.ts` reads the lines of addresses, dotted names, UUIDs and a checksum at three widths. A line that holds a sign must end on one, and the copied text must equal the value.
