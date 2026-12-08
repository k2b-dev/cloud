### A row's second line ran past the row's end

- **What happened:** In Chat's search results, a plain v2 `List`, a second line that held a code without a break point (`Rechnung RE-2026-000…`) ran past the row's end. The code stood under the next column, and no "…" marked the cut.
- **Root cause:** The row's title breaks a word that is wider than the line (`overflow-wrap: anywhere`), but the second line did not. A token without a break point therefore kept its full width.
- **Error class:** Text in a fixed-width column without a rule for a token wider than the column.
- **Guard:** `.k2-row-l2` breaks such a token as the title does, while normal words still break only between words. `row-line-overflow.browser.test.ts` checks at 390 and 1440 px, with each kind of lead, that the second line ends inside the row, that nothing in the row scrolls sideways, and that only the code breaks inside a word.
