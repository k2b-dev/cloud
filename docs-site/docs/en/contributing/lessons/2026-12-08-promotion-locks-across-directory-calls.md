### A transaction must not wait for a remote service

- **What happened:** A FreeIPA account creation or promotion held the address's lock and the account's row lock open while it waited for FreeIPA. A slow answer made other changes of the same account or address wait until their lock timeout.
- **Root cause:** `addIpa` ran its checks, every FreeIPA request and the local commit in one database transaction.
- **Error class:** A database transaction that spans calls to a remote service.
- **Guard:** `addIpa` and `promoteIpa` are directory operations. They check and claim the account, its address and its name in a short transaction, then call FreeIPA without a lock. The commit checks the account again. The `directory-operations` check now allows no FreeIPA write outside a directory operation; its baseline is gone. `operations.integration.test.ts` locks the account's row and address while a promotion waits for FreeIPA, and changes the account during the calls so that the commit refuses.
