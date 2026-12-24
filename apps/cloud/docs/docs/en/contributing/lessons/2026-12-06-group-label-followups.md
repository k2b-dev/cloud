### Keep group labels coherent across lookup, ordering and creation errors

- **What happened:** CLI group lookup rejected the label printed after creation. Person records ordered group labels by hidden identifiers and showed identifiers in inherited membership explanations. Invalid POSIX group creation reported a name conflict.
- **Root cause:** Label rendering changed without updating exact reference resolution, group ordering or inherited membership explanations. POSIX creation replaced every local group creation failure with one conflict error.
- **Error class:** Incomplete propagation of a display-label contract and lossy error translation.
- **Guard:** Accounts CLI tests cover exact label lookup, identifier precedence, UUID lookup and ambiguous labels across pages. Person-record and people integration tests cover label ordering, identifier ties and inherited labels. POSIX integration tests distinguish validation failures from real normalized-name collisions in both plain and POSIX creation and assert their original status, code and message. Invalid POSIX names return HTTP 400 for both creation and conversion; Accounts route tests check the HTTP status and code.
