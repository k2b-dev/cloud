### Hydration writes must be measured as a whole body

- **What happened:** Hydration cost 57 statements for one body and 931 for twenty, even without attachments: 46 statements per additional body.
- **Root cause:** A small source and its normalized text each took a provisional blob upload and a finalization transaction. Body projections then wrote MIME parts, search chunks and remote images separately.
- **Error class:** A per-message persistence path multiplies database round trips by each derived record (DATA-13).
- **Guard:** SQL-meter integration pins complete IMAP turns at 37/531 statements (one/twenty bodies) and JMAP turns at 36/140 (one/five), or 26 per additional body. One-chunk blobs cost one statement, including deduplication. Projection guards cover many search chunks and images, replacement, attachment short-ID collisions and rollback; blob guards cover concurrent deduplication and a failed chunk insert. Identity, claim, attachment-index and conversation-state suites protect behavior. Bodies still commit individually before yielding to waiting provider work; large blobs retain bounded streaming.
