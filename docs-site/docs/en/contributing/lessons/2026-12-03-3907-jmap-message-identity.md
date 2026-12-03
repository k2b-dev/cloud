### Equal source bytes do not establish JMAP message identity

- **What happened:** JMAP body hydration could not use the shared parser safely while its duplicate merge treated equal sources as one message.
- **Root cause:** IMAP source-hash deduplication does not express JMAP identity: distinct Email IDs may have identical sources.
- **Error class:** Applying one provider’s identity heuristic to another provider.
- **Guard:** `jmap-hydration.integration.test.ts` checks both hydration orders, stale references, mixed IMAP/JMAP copies and unchanged IMAP deduplication. The merge checks JMAP references in both directions inside the transaction and again after locking. Candidate-plan and SQL-count tests bound the batch work.
