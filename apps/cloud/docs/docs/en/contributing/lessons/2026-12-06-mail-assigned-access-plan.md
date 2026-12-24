### Check query-plan constraints instead of a particular join strategy

- **What happened:** The Mail assigned-access integration test intermittently failed on unrelated changes when PostgreSQL chose a hash semi join without the expected mailbox-access index name.
- **Root cause:** Disabling sequential scans does not force a nested-loop join or a particular index; table statistics can make another indexed plan cheaper.
- **Error class:** A performance test pins an incidental planner choice instead of the access constraint it intends to protect.
- **Guard:** The managed-owner batch test in `packages/mail/src/service/assigned-access.integration.test.ts` rejects sequential scans on `mail.mailboxes` and `mail.mailbox_access`, allows alternate indexed join plans, and retains the two-statement pin for fifty owners.
