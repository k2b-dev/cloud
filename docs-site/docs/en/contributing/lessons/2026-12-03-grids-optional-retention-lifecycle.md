### Preserve existing operations around an optional module

- **What happened:** Adding a mandatory retention guard to backup restore and cleanup disabled both operations when the retention module was absent. The base integration suite installed an unconditional allow guard and hid that production state. Record purge also removed storage before attempting its PostgreSQL audit.
- **Root cause:** Permanent deletion and existing backup maintenance shared the same missing-module behavior. A storage refusal was converted to a result inside the transaction, which could commit an audit for a failed purge after moving the audit first.
- **Error class:** Optional-module installation changes unrelated lifecycle behavior; error conversion commits a failed operation's transaction.
- **Guard:** Base integration tests run without an installed guard. Service tests prove backup maintenance works before installation, respects installed Holds and keeps permanent deletion closed without a guard. Failure injection proves an unavailable audit preserves the trash record and a failed storage purge rolls its audit transaction back.
