### A table formula added up only the start of each number

- **What happened:** `=SUM` over `89,40`, `14,90` and `1.234,50` in a note showed 104.234 instead of 1338.80. The same formula added 2026 for a date and 10 for `10-20`. Nothing pointed to a problem.
- **Root cause:** The formula engine read cell text with `Number.parseFloat`, which stops at the first character it does not know and returns what it has so far.
- **Error class:** Text from people read with a prefix parser: a value it understands only in part looks like a complete one.
- **Guard:** `packages/editor/src/table-number.test.ts` lists the written forms with their value, their two possible values, or "unreadable", and `formula.test.ts` asserts that every aggregate, comparison and calculation names the cell it cannot read. The reader hands the digits to the strict `decimalParse` of `@k2b/stdlib`, which refuses a partial match. No repository rule against `parseFloat`: most of its uses read CSS lengths such as `12px`, where the prefix is the intent.
