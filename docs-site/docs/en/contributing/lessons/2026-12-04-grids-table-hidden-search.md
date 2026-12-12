### A filter the page cannot show must not filter

- **What happened:** A Grids v2 table opened from an address with `q` showed "8 von 642" with no chip and no search field, so the person saw a filtered table with no way to see or clear why.
- **Root cause:** `tableQuery` declared a search for every table with search fields. The table page showed no search field, because the approved v20 design searches through the global search.
- **Error class:** The list query and the page disagree about which filters the page shows, so part of the address filters out of sight.
- **Guard:** A page with no search field declares `tableQuery(…, { search: false })` on the server, in the island and in the test fixture that stands in for the server. A unit test and a browser test open a table with `q` in the address and expect the full table.
