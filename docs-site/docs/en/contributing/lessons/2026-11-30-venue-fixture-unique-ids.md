### Allocate bulk fixture IDs without hash collisions

- **What happened:** Unrelated pull requests failed while the Venue page-data fixture inserted 525 opening rules with duplicate short IDs.
- **Root cause:** Truncating random-seeded hashes to six hexadecimal characters provides only 24 bits of space. The bulk fixture could assign the same ID to different rules, violating the unique index.
- **Error class:** Probabilistic uniqueness in bulk test fixtures.
- **Guard:** The page-data fixture uses one monotonic counter for every six-character short ID in its private test database. Before inserting the 525 opening rules, it checks the row count, uniqueness of the complete batch, and the public short-ID format. Venue, override, template, assignment, and section fixtures use the same allocator; production ID generation is unchanged.
