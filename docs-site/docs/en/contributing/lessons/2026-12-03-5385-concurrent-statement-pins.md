### Concurrent SQL reads need a statement multiset

- **What happened:** The Files Start statement pin intermittently failed even
  though the request executed the same 15 statements.
- **Root cause:** `startMarks` reads favorites and recent marks concurrently.
  The SQL meter records their arrival on separate connections; the test
  treated that arrival order as a service guarantee.
- **Error class:** A cost guard accidentally pins the order of independent
  work.
- **Guard:** Compare sorted statement lists, preserving duplicates, and keep
  the exact 15-statement limit. A controlled reproduction swaps the two
  reads between the small and large cases: the original comparison fails,
  while the multiset comparison accepts both orders. Product queries and
  test deadlines stay unchanged.
