### A mailbox lost its last administrator who could sign in

- **What happened:** Mail let people remove or lower the last working administrator of a mailbox when the only other Manage grant belonged to an expired or locked person, a disabled service account, or a group without an active member.
- **Root cause:** Mail had its own last-administrator check, which counted stored grants and not whether anyone could use them.
- **Error class:** A safeguard that counts records instead of the people who can still act through them.
- **Guard:** Mail calls the shared `ensureManagerRemains()` with only the grants that have an active account behind them. `mailbox-administrators.integration.test.ts` tries each kind of unusable grant on every way to remove or lower a grant.
