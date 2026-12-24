### An interrupted boundary test looked like a leaked export snapshot

- **What happened:** The Files test runner stopped a full export while PostgreSQL was returning a batch. Teardown reported its active transaction.
- **Root cause:** The default five seconds expired during the 200 reads needed to stream 100,000 rows on a busy worker.
- **Error class:** A test deadline lets cleanup race the operation it checks.
- **Guard:** Only the maximum-size transfer gets the longer deadline used by other Files integration tests. It checks every batch, the exact total and the absence of open transactions. Separate tests interrupt blocked reads.
