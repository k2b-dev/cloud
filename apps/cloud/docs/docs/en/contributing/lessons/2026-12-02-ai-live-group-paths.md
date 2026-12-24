### Live membership updates enumerate paths through the same groups

- **What happened:** A membership write in a depth-16 diamond reaches a 500 ms statement timeout with only 32 groups.
- **Root cause:** Both the affected-project lookup and its recipient lookup carry path arrays through `UNION ALL`, producing 98,303 rows for 32 reachable groups.
- **Error class:** A reachability query enumerates paths instead of deduplicating the identities it needs.
- **Guard:** `live-group-reachability.integration.test.ts` checks the installed functions' plans at depths 8, 12 and 16, bounds each traversal to one row per group, and checks audiences for diamonds, multiple parents, legacy cycles, deletes and migration replacement.
