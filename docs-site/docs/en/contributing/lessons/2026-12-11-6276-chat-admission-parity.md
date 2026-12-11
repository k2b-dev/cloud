### Preserve operation semantics when moving admission to an entry

- **What happened:** Conversation joins and concealed target errors changed when Chat admission moved out of services; the large-channel plan test inspected a query the entry no longer used.
- **Root cause:** A provider permission was folded into local membership, admission errors skipped endpoint-specific mappings, and the EXPLAIN test retained a collection query.
- **Error class:** Authorization refactors lose operation-specific semantics or leave performance guards on inactive paths.
- **Guard:** Chat HTTP regressions distinguish system-provider access from local membership and pin concealed errors for all reaction methods and item events; the 5,000-member plan test explains the actual admission resolver.
