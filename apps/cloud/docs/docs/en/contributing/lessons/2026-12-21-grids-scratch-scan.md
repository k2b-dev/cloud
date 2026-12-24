### A busy temporary directory hid abandoned Grids transfers

- **What happened:** An abandoned transfer file could survive every cleanup pass when more than 1,000 entries preceded it.
- **Root cause:** Each pass opened the directory at the beginning. An unchanged first page used the entire inspection budget.
- **Error class:** A bounded scan restarts without making progress.
- **Guard:** A private test directory contains 1,001 files. The test puts the abandoned transfer last in the actual scan order and checks that the second pass reaches it. A separate test ensures that overlapping passes share the limit of 100 deletions.
