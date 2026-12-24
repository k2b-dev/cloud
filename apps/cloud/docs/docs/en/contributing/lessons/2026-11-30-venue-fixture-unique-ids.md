### Allocate bulk fixture IDs without hash collisions

- **What happened:** Unrelated pull requests failed while the Venue page-data fixture inserted 525 opening rules with duplicate short IDs.
- **Root cause:** Truncating random-seeded hashes to six hexadecimal characters provides only 24 bits of space. The bulk fixture could assign the same ID to different rules, violating the unique index.
- **Error class:** Probabilistic uniqueness in bulk test fixtures.
- **Guard:** The `test-short-ids` rule rejects truncated SQL hashes, including hashes whose input crosses template interpolations, with regression cases for the former Venue expression and related SQL truncation forms. Every short ID in the page-data fixture now comes from the existing `testShortId()` helper, whose reserved marker separates fixture IDs from service IDs and whose counter does not restart at zero. The fixture also checks the row count, uniqueness, and format of all 525 opening rules before insertion. Production ID generation is unchanged.
