### A list mapped all its rows for every row, and a test that counted too early showed it (#5236)

- **What happened:** The Notebooks test of a backlink that moves between pages counted 199 of 250 rows once in CI. Opening "Verlinkt von" with 100 rows took 2 s on the test VM, its second page 7.5 s and the last 51 rows 11.4 s.
- **Root cause:** A getter prop, `rows={links().map(row)}`, was read by every row to compare it with the one before, so the whole list was built again for each row, and each build made new date formatters. Every page also made all loaded rows anew. The test waited for the way to more to go, which leaves when the last page starts to load, and counted before the late rows were there.
- **Error class:** A list derives all its rows inside each row; a test waits for the start of the work instead of its end.
- **Guard:** `NoteDetails.behavior.test.tsx` counts the reads of the links when the list opens (once per link); `detail-panel.browser.test.ts` checks that loaded rows stay the same elements, holds the last page back and waits for the rows themselves (`backlinksReach`). `shortWhen` keeps its formatters.
