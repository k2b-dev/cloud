### Clearing a directory search lost the context of the open record

- **What happened:** Filtering groups could drop the members’ search and the open tab from the address. In the people directory, clearing filters from an empty list could also close the open person.
- **Root cause:** Each search wrote an address from its own fields. The empty list linked to the directory root even when an account was open beside it.
- **Error class:** Several independent queries write to one history entry without preserving its complete state.
- **Guard:** `directory.behavior.test.ts` checks both searches, traversal and recovery after failed reads. The directory browser tests clear filters beside an open record and verify the address and history length.
