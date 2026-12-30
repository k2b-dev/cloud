### Live membership updates enumerate paths through the same groups

- **What happened:** A membership write in a depth-16 diamond reaches a 500 ms statement timeout with only 32 groups.
- **Root cause:** Both the affected-project lookup and its recipient lookup carry path arrays through `UNION ALL`, producing 98,303 rows for 32 reachable groups.
- **Error class:** A reachability query enumerates paths instead of deduplicating the identities it needs.
- **Guard:** `live-group-reachability.integration.test.ts` checked this until Projects and these functions went away. Test the same for every traversal of groups: read the plan at depths 8, 12 and 16, bound it to one row per group, and check diamonds, multiple parents and cycles.
