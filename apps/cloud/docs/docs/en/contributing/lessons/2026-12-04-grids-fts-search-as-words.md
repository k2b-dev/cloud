### A search box hands the engine words, not a query language

- **What happened:** Searching a Grids table for `gibt-es-nicht` failed with "no such column: es", and on the v2 table page this failure broke the page.
- **Root cause:** `tablePage` bound the search text unchanged as an FTS5 `MATCH` expression, so `-`, `"`, `*`, `OR` and `NEAR` worked as FTS syntax, not as the text a person typed.
- **Error class:** User text reaches an interpreter (FTS5 query syntax) as code instead of data.
- **Guard:** The engine always turns a search into one quoted FTS5 phrase per word, escaping quotes, and never passes the text through as an FTS expression. A shared engine test (memory and rsql) searches for `gibt-es-nicht`, `server-miete`, a stray `"`, `*`, `kaff*`, `OR`, `NEAR(…)` and blank text.
