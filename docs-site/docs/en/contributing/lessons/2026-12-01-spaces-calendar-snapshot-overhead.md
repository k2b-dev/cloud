### Calendar props paid for object structure on every entry

- **What happened:** The all-Spaces calendar sent 266,350 bytes of island props for its busy week, even after removing detail-only fields.
- **Root cause:** Its first-picture projection repeated object keys and nested time objects for every entry in the island serializer.
- **Error class:** Display projections carry repeated domain object structure into a large SSR payload.
- **Guard:** `calendar-snapshot.test.ts` checks that the compact transport restores every drawn field and saves space in Seroval. `pages.integration.test.ts` pins the bytes of the actual first HTML and its SQL statements. Calendar browser tests compare entry labels and layout before and after the island mounts.
