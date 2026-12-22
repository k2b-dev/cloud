### A failed filter change fetched the previous list again

- **What happened:** A failed filter change in the mail log or Linux identities sent an extra request before the person could retry.
- **Root cause:** Navigation restored the previous address and list state on failure. The query interpreted the restored state as a new request.
- **Error class:** A rollback repeats a read.
- **Guard:** Pause the query while navigation reports a failed change. The browser tests for outgoing mail and sign-in check the address and the requests up to a successful retry.
