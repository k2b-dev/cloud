### Retained history needs separate admission and completion evidence

- **What happened:** Protecting published backups exhausted the old working-copy limit after repeated schema changes. An uncertain content step could also appear failed after a later refusal.
- **Root cause:** Disposable working copies and published history shared one object count, while worker checkpoints did not consult the external destruction ledger.
- **Error class:** A lifecycle transition substitutes a local progress signal for durable domain evidence.
- **Guard:** Keep published history outside working-copy admission and remove automatically only copies proven unpublished under the base lock. Bound inventory and metadata pages. Integration tests repeat field removal, interrupt copy removal, revoke the original actor, add a Hold between start and effect, and require archive and storage evidence before reporting completion. Unknown external outcomes remain visible until evidence resolves them.
