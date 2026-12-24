### Recipient pickers enumerate inheritance paths

- **What happened:** Recipient lookups on nested groups with multiple parents did work proportional to the number of paths, slowing request handlers even when few groups were reachable.
- **Root cause:** A recursive `UNION ALL` carried a path array to avoid cycles, preserving every path through a diamond instead of each distinct granting-root and descendant pair.
- **Error class:** Recursive graph traversal enumerates paths when the result needs reachable nodes.
- **Guard:** `recipient-reachability.integration.test.ts` explains the actual picker query on a bounded depth-16 diamond and asserts one recursive row per reachable group, one SQL statement, and result parity for labels, permission ranks, ordering and paging.
