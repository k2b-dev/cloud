### Bound the scanned range as well as the returned page

- **What happened:** Code key-value pagination returned bounded pages but scanned earlier pages and keys beyond the requested prefix.
- **Root cause:** The primary-key range started at the prefix instead of the continuation key and had no upper bound. A `LIMIT` and an indexed query plan did not bound the work.
- **Error class:** Unbounded scans behind bounded pagination.
- **Guard:** A 400,000-key fixture counts SQLite row visits in-process for late pages, short pages and missing prefixes. Removing either range bound exceeds its page-sized work budget. RSQL integration tests also cover continuation and the U+10FFFF prefix boundary.
