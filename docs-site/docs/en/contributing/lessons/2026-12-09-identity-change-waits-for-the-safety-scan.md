### An identity change reaches open live channels only with Core's next safety scan

- **What happened:** A live channel test expected a signed-out session to close its channel within five seconds. Under
  CI load it sometimes took longer, and the test failed.
- **Root cause:** Database triggers write every identity change (sessions, accounts, groups) into Core's live outbox in
  the same transaction. Nothing woke Core's dispatcher after those commits, so the rows waited for its safety scan,
  which runs every five seconds. The test's limit had no margin over that interval.
- **Error class:** A writer that adds outbox rows through a trigger does not see them, so it also does not wake the
  dispatcher. The delivery time then equals the safety scan interval instead of the commit time.
- **Guard:** The owners of identity changes wake Core's live delivery after their commit: both account transactions
  in `services/accounts/admin-guard.ts` (account changes, deactivation, signing out everywhere), signing out one
  session, removing or replacing a phone in `services/pwa-devices.ts`, and the group membership and management
  changes in `services/accounts/groups.ts`. A rolled-back or refused change wakes nothing.
  `packages/cloud/src/events/identity-wake.integration.test.ts` counts the wakes for each owner and fails without them.
  Directory synchronization keeps the safety scan, because it is not immediate by nature.
