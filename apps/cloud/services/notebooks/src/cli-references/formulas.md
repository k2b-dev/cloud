# Notebook table formulas

This is the complete formula language available in Markdown table cells. Functions not listed here do not exist. For the other Markdown constructs, read [Notebook Markdown](markdown.md); for CLI workflows, start with [Notebooks CLI](index.md).

## Contents

- [Cell addresses](#cell-addresses)
- [Numbers](#numbers)
- [Operators](#operators)
- [Progress](#progress)
- [Column aggregates](#column-aggregates)
- [Current-row aggregates](#current-row-aggregates)
- [Logic and errors](#logic-and-errors)
- [Text](#text)
- [Math](#math)
- [Dates](#dates)
- [Formula examples](#formula-examples)
- [Limits](#limits)

A table cell is a formula when its content starts with `=`. Function names and column names are case-insensitive. Reference a column by its header: a bare name contains only ASCII letters, digits, and `_` and does not start with a digit; wrap every other name in backticks, such as `` =SUM(`Größe (m²)`) `` or `` =`Unit price` * Quantity ``. Text values use double quotes. Comparisons return `1` for true and `0` for false.

A name between backticks is always a title. Function names are the same in every language.

Formulas compute when the note is displayed. `cat`, `search`, and queries see the formula source, not its result. A formula can use other formula cells; a cycle shows an error in the cell.

```markdown
| Item | Price | Quantity | Total |
|---|---:|---:|---:|
| Hosting | 20 | 3 | =Price * Quantity |
| Total | | | =SUM(Total) |
```

## Cell addresses

Besides titles, a formula can use addresses. Columns have the letters `A`, `B`, `C`, and so on. Rows are counted from the header, which is row 1, so the first row below the header is row 2. In the editor, the line above a table shows the address of the selected cell and its formula. While a person writes a formula there, the table shows the letters and numbers, frames the cells that the formula uses, and a click on a cell adds its address.

| Address | Meaning |
|---|---|
| `B4` | The cell in column B, row 4. |
| `D2:D5` | A range: the cells from D2 to D5. |
| `B2:D2` | A range across columns. |
| `E` | Column E. In arithmetic, its cell in the current row. |
| `E:E`, `B:D` | Whole columns without the header. |

- A title wins over an address. If a column has the title `E`, then `E` means that column, wherever it stands. `E:E` and `$E$2` always mean the letter.
- A formula never counts its own cell in `E` and `E:E`. A range that contains the cell of its own formula is an error. The error names a range without it.
- A range or a whole column belongs inside a function, such as `=SUM(D2:D5)`. On its own it is an error.
- An address outside the table is an error.
- An address in row 1, such as `C1`, reads the title. A number there is read like a number in a cell.
- `$` before a letter or a number is allowed and changes nothing.

When you insert, delete, or move rows or columns in the editor, the addresses in the formulas of that table follow their cells. A range keeps its cells and grows with a row inserted inside it. It shrinks when its first or last row leaves. When the cell of an address is deleted, the formula contains `#REF!` and shows an error. When you rename a column, the formulas that name it get the new title.

This only happens for actions on rows and columns in the editor. `cld notebooks edit`, `cld notebooks write`, and other changes of the Markdown text leave the addresses as they are. If you insert or delete a row there, correct the addresses yourself, or use titles.

## Numbers

Calculations read a cell the way people write numbers: `1234.5`, `1,234.5`, `1234,5`, `1.234,5`, `1 234,5`, or `1'234.5`. A sign, a currency such as `€`, `$`, or `EUR`, a percent sign, and a unit do not change the number: `19%` counts as `19`, and `1.5 kg` as `1.5`. A currency can stand before or after the number, a unit after it. The cell keeps its text; only the calculation uses the number.

A single dot or comma before exactly three digits, as in `1.234`, follows the other numbers in its column, or else in the rest of the table; without such a number, a dot is a decimal point and a comma is an error. If those numbers disagree, both are errors. To be certain, write `1234` or `1.2340`.

A cell that starts with a number but is not one number, such as `10-20`, `1 h 30 min`, `3/4`, or a date, makes the formula show an error that names the cell. A remark in parentheses, as in `12.50 € (incl. 19 % VAT)`, and a rate, as in `5.50 €/100 g`, are fine. A cell that starts with something else, such as `n/a`, `about 500`, or `**500**`, is text: aggregates skip it, and arithmetic with it is an error.

In a formula, write a decimal point, as in `=Price * 1.19`. Outside the parentheses of a function, a decimal comma works too, as in `=Price * 0,05`. Inside them, `,` and `;` separate arguments, so `ROUND(2,5)` has two arguments. Text that a formula builds follows the same rule, so `REPLACE("1,5", ",", ".")` is `1.5`.

`RANK`, `ROUNDUP`, `ROUNDDOWN`, and `DATEADD` ignore the tiny rest that a computer leaves behind some results: `1.1 * 3` counts as `3.3`. `RANK` uses eight decimals of a calculated number, the others six, and more when `ROUNDUP` or `ROUNDDOWN` keeps more than three digits.

## Operators

Arithmetic: `+`, `-`, `*`, `/`, and `^` for a power, as in `=2^10`.

Text: `&` joins two values, as in `=First & " " & Last`. It writes what the cells show on the page: `=B2 & " EUR"` is `1.500,00 EUR` when B2 is `1.500,00`, a link becomes its words, `**Oak**` becomes `Oak`, and a progress bar becomes its label, such as `50%` or `1/2`. A calculated number has at most six decimals and the decimal sign of the reader's language, as in its own cell, so the same formula can show `98,34 EUR` in German and `98.34 EUR` in English. `CONCAT` differs from `&`: it joins the source text of cells and writes a calculated number with a decimal point and all its digits.

A number in a text that `&` or `JOIN` wrote is read as it was written: when B2 is `1.500` in a column with decimal commas, `=B2 & " EUR"` counts as 1500, like B2 itself.

Comparison: `=` or `==`, `<>` or `!=`, `<`, `<=`, `>`, `>=`. ISO dates such as `2026-10-12` and timestamps such as `2026-10-12 09:30` compare in time order, so `=Due < TODAY()` works; ordering a date against a value that is not a date is a formula error.

## Progress

| Function | Meaning |
|---|---|
| `PROGRESS(ratio)` | Progress from a ratio such as `0.75`. |
| `PROGRESS(done, total)` | Progress from completed and total values. |
| `PERCENT(part, total)` | Percentage number; returns `40` for 40%, not `0.4`. |

## Column aggregates

Each `column` can be a title, a letter, `E:E`, or a range such as `D2:D5`.

| Function | Meaning |
|---|---|
| `SUM(column)` | Sum numeric cells. |
| `AVG(column)`, `MEAN(column)` | Arithmetic mean. |
| `MIN(column)`, `MAX(column)` | Smallest or largest numeric value. |
| `COUNT(column)` | Count non-empty values. |
| `MEDIAN(column)` | Median numeric value. |
| `UNIQUE(column)` | Count distinct non-empty values. |
| `STDEV(column)` | Standard deviation of numeric values. |
| `COUNTIF(column, value)` | Count cells equal to the value. |
| `SUMIF(sumColumn, conditionColumn, value)` | Sum values whose corresponding condition cell equals the value. |
| `COUNTIFS(column, condition, ...)` | Count rows that meet every condition. |
| `SUMIFS(sumColumn, column, condition, ...)` | Sum values of the rows that meet every condition. |
| `PRODUCT(column)` | Multiply numeric cells. |
| `RANK(number, column)` | Place of the number among the numbers of the column. The largest has place 1, and equal numbers share a place. |
| `LOOKUP(value, searchColumn, resultColumn)` | Find the first cell that equals the value and return the cell beside it, as `=B2` returns B2. No match and an empty value to search for are errors. |
| `JOIN(column, separator?)` | Join the non-empty cells into one text. The separator is `", "` unless you give another. Values are written as with `&`. |

`COUNTIF` and `SUMIF` match a cell the way `==` does: text exactly, numbers and ISO dates by value. A `1,50` cell matches `1.5`. A `5 €` cell matches both `5` and `"5 €"`, but not `"5.00 €"`. Every comparison and search uses the source of a typed cell: `"Oak"` matches neither `**Oak**` nor a link with the word Oak.

A condition of `COUNTIFS` and `SUMIFS` is a value that must match in the same way, or a text that starts with `=` or `==`, `<>` or `!=`, `<`, `<=`, `>`, or `>=`. Examples are `">10"`, `"<=2026-10-12"`, and `"<" & B2`. The sign can also stand in a cell, as in `B2 & C2`, and the symbols `≤`, `≥`, and `≠` that a page draws count too. Other signs such as `"=>10"` are an error. `"<" & B2` compares with the value of B2 as `=B3 < B2` does. A number that you type into the condition, such as `">1.000"`, is read like the numbers of the compared column; so is a number in quotes that `LOOKUP` searches for. `""` and `"="` match empty cells, and `"<>"` matches cells that are not empty. `"<>paid"` matches every cell that is not `paid`, also an empty one. After `<`, `<=`, `>`, or `>=`, an empty value and a text that is neither a number nor a date are errors, and cells without a number or a date do not match.

Columns or ranges that `SUMIF`, `COUNTIFS`, `SUMIFS`, and `LOOKUP` read side by side must have the same size.

A column aggregate reads every row of the column except its own cell, including other summary rows. Empty cells, text, and cells whose formula fails are skipped, except when the failure is a [number that cannot be read](#numbers): then the aggregate shows that error too. `COUNT` counts non-empty cells. Keep one summary row at the end of a table. A row in which at least half of the formulas start with `SUM`, `AVG`, `MEAN`, `MIN`, `MAX`, `COUNT`, `MEDIAN`, `ROWSUM`, `ROWAVG`, or `ROWMEAN` is styled as a total row. A function over cells of one row only, such as `=SUM(B4:D4)`, does not count for this.

## Current-row aggregates

| Function | Meaning |
|---|---|
| `ROWSUM()` | Sum numeric cells in the current row. |
| `ROWAVG()`, `ROWMEAN()` | Mean of numeric cells in the current row. |

They skip text, dates such as `2026-10-12` or `12.10.2026`, and ordinals such as `2. Halbjahr`, which label the row.

## Logic and errors

| Function | Meaning |
|---|---|
| `IF(condition, whenTrue, whenFalse)` | Conditional value. |
| `IFS(condition, value, ..., otherwise?)` | Value of the first condition that is true. A single last argument is used when none is; without it, the result is empty. |
| `IFEMPTY(value, fallback)` | Fallback for an empty value. |
| `IFERROR(value, fallback)` | Fallback when evaluation fails. |
| `AND(value, ...)` | True when every value is truthy. |
| `OR(value, ...)` | True when any value is truthy. |
| `NOT(value)` | Negate truthiness. |
| `CONTAINS(text, search)` | Test whether text contains a value. |

Truthy means a non-zero number or non-empty text. A cell such as `0` or `0,00` is zero and false. A cell such as `0 €` or `0%` is text and therefore truthy; compare the amount instead, for example `Price > 0`.

## Text

| Function | Meaning |
|---|---|
| `CONCAT(value, ...)` | Join values. To write them as their cells show them, use `&`. |
| `UPPER(text)`, `LOWER(text)` | Change case. |
| `TRIM(text)` | Remove surrounding whitespace. |
| `LEFT(text, count)`, `RIGHT(text, count)` | Take characters from one side. |
| `LEN(text)` | Character count. |
| `SUBSTRING(text, start, length)` | Extract a substring; `start` is zero-based. |
| `REPLACE(text, search, replacement)` | Replace text. |

## Math

| Function | Meaning |
|---|---|
| `ROUND(number, digits)` | Round to decimal digits. |
| `ROUNDUP(number, digits?)` | Round away from zero: `ROUNDUP(2.31, 1)` is `2.4`, `ROUNDUP(-2.1)` is `-3`. |
| `ROUNDDOWN(number, digits?)` | Round toward zero: `ROUNDDOWN(2.39, 1)` is `2.3`. |
| `ABS(number)` | Absolute value. |
| `SQRT(number)` | Square root. |
| `POW(base, exponent)` | Exponentiation. |
| `MOD(number, divisor)` | Remainder. |

## Dates

| Function | Meaning |
|---|---|
| `TODAY()` | Current date. |
| `NOW()` | Current date and time. |
| `DATEDIFF(start, end, unit?)` | Difference between dates. |
| `DATEADD(date, count, unit?)` | Date moved by a number of days, or by the unit. |
| `YEAR(date)`, `MONTH(date)`, `DAY(date)` | One part of a date as a number. |
| `WEEKDAY(date)` | Day of the week from `1` for Monday to `7` for Sunday. |
| `WEEK(date)` | Number of the calendar week after ISO 8601. |

Write dates as ISO dates, such as `2026-10-12`, or ISO timestamps, such as `2026-10-12T09:00:00Z`, in a cell or in quotes. `TODAY()` returns the current date as `YYYY-MM-DD` and `NOW()` as `YYYY-MM-DD HH:MM:SS`, both at the time the note is displayed. `DATEDIFF` returns `end` minus `start`, negative when `end` is earlier, in days unless a unit is given. Units are `ms`, `s`, `m`, `h`, and `d`, or `milliseconds`, `seconds`, `minutes`, `hours`, and `days`. Results can be fractional; wrap them in `ROUND(…, 0)` for whole numbers. Dates and timestamps without an offset are local time, like `TODAY()` and `NOW()`, in `DATEDIFF` and in comparisons alike. Two dates are always a whole number of days apart, also across a daylight saving change.

`DATEADD` accepts the units `d`, `w`, `m`, and `y`, or `days`, `weeks`, `months`, and `years`. Here `m` means months, while `DATEDIFF` reads `m` as minutes. A negative count goes back. If the month has no such day, the result is its last day: `DATEADD("2026-01-31", 1, "months")` is `2026-02-28`. A time in the text stays.

An empty cell is an error in the functions that read a part of a date, and in `DATEADD`.

`WEEK` starts a week on Monday and counts it in the year of its Thursday, so `WEEK("2027-01-01")` is `53`. These functions read the date as it is written and do not depend on a time zone.

## Formula examples

```text
=Price * Quantity
=IF(Status == "paid", Amount, 0)
=SUMIF(Amount, Status, "paid")
=IFERROR(DATEDIFF(Start, End, "d"), 0)
=ROUND(DATEDIFF(TODAY(), Deadline), 0)
=PROGRESS(Completed, Total)
=CONCAT(UPPER(Category), ": ", TRIM(Name))
=SUM(D2:D5) * 0,05
=B2 & " " & C2
=SUMIFS(Amount, Status, "open", Due, "<2026-11-01")
=LOOKUP("Ada", Name, Phone)
=IFS(Points >= 90, "A", Points >= 75, "B", "C")
=DATEADD(Start, 2, "weeks")
```

Use formulas for values derived from one table; a formula cannot read other tables or notes. To summarize several notes, put the facts in [data blocks](markdown.md#data-blocks) and list them with a `:::query`.

## Limits

Each limit shows an error in the cell: a formula has at most 8,192 characters and 64 levels of parentheses, a range such as `A2:D500` has at most 50,000 cells, and a result has at most 32,767 characters. A table whose formulas read too many cells shows an error in the formulas beyond the limit.
