### A service account change reaches open live channels only with Core's next safety scan

- **What happened:** After the account, session and group owners started to wake Core's live delivery, a review of
  the remaining writers of identity rows found more owners without the wake: service accounts and their API keys,
  group changes made by a managing service account, and the signing key list.
- **Root cause:** These writers change tables whose triggers write into Core's live outbox, but they call the
  database directly instead of going through the owners that wake. Their changes waited for the five-second safety
  scan.
- **Error class:** A second entry point to the same identity tables skips the owner that wakes, so a change by that
  path takes the safety scan interval instead of the commit time.
- **Guard:** The writers wake after their own commit: disabling or deleting a service account and deleting the
  accounts of a resource in `services/service-accounts.ts`, ending an API key in
  `services/service-account-credentials.ts`, a group change by a managing service account in
  `services/accounts/machine-group-management.ts`, and withdrawing a signing key in `services/identity/key-ring.ts`.
  An API key ended inside a caller's transaction does not wake: those are app workload keys and an unused key, and
  workload keys work only at Core's own authority routes, which hold no live channel.
  `packages/cloud/src/events/identity-wake.integration.test.ts` counts the wakes for each of these writers and fails
  without them.
