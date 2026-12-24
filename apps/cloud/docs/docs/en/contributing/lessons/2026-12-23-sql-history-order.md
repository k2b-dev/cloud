### The newest SQL runs stood at the end of the history

- **What happened:** The SQL history of a Grids base showed runs of this morning under a second "Today" behind older days, also after a reload.
- **Root cause:** The query read `id::text` and ordered by `id`. In Postgres a bare name in `ORDER BY` means the output column first, so the runs were ordered by the text of their number, where "99" comes after "100". The test kept 52 runs whose numbers all had two digits.
- **Error class:** A cast in the select list takes the name of its column, and an unqualified `ORDER BY` sorts the cast.
- **Guard:** The integration test inserts runs on both sides of a new digit and expects them newest first. The query names its table in `ORDER BY r.id`, which can only mean the column.
