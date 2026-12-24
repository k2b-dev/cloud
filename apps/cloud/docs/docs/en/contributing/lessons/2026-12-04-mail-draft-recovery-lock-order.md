### Take the reply slot before locking a draft during recovery

- **What happened:** Recovering a device's refused input while another person created a reply could fail with a recovery conflict or a failed reply creation, even though neither operation changed the other's content.
- **Root cause:** Rest recovery locked the source draft row before the conversation's reply slot. Reply creation locked the slot before its holder row. A scheduled reply holding that slot formed a database deadlock between the two transactions.
- **Error class:** A second writer acquires shared transaction locks in the opposite order.
- **Guard:** A concurrent integration test pauses real reply creation after its advisory lock, starts Rest recovery, then releases both against Postgres. It fails on the original code and requires both operations to succeed while preserving the device's whole text. Recovery now takes the slot before the source row, rechecks the source's conversation and intent after waiting, and retains the access recheck.
