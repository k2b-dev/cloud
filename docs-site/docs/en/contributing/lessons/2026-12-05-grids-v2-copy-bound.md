### A table Hold allowed full-base copies to grow without a bound

- **What happened:** Destructive changes to unrelated tables kept creating full-base backups while a table Hold deferred cleanup (#5643).
- **Root cause:** Cleanup correctly preserved batches containing a held incarnation, but schema changes did not reserve backup capacity before creating another copy, and warnings omitted copy count and size.
- **Error class:** Deferred cleanup without admission control or capacity visibility.
- **Guard:** The retention integration suite holds one table, changes unrelated tables up to the existing three-object budget, verifies retained-byte accounting and repeated refusal without growth, then releases the Hold and verifies cleanup permits a change. It checks administrator access, incomplete measurements, deadline cancellation, count-only deferred cleanup and a non-locking inspection. Field and rule store tests verify that capacity errors show administrator guidance in both locales instead of a reload instruction. Schema admission runs under the same base lock as Hold changes.
