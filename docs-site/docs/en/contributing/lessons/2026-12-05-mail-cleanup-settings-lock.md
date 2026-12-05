### Mail startup cleanup must not hold Core settings locks during DDL

- **What happened:** Review caught a retired-setting deletion inside Mail's metadata transaction, where schema lock waits could block Core settings writes during a rolling update.
- **Root cause:** A small cleanup shared a transaction with unrelated DDL and retained its settings table lock until that DDL committed.
- **Error class:** Lock lifetime crosses application ownership.
- **Guard:** A migration integration test holds a Mail schema lock and verifies that Core's settings SHARE lock remains available. Retired settings are deleted in a separate short transaction after metadata commits.
