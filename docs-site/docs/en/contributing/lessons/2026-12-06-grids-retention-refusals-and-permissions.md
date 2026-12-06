### Reload permissions together with a refused retention period

- **What happened:** Reloading after a permission refusal could enable the period selector with obsolete Manage permission. Invalid, missing-table and unavailable-identity refusals kept the attempted value as though the save might have committed.
- **Root cause:** The reload returned the policy without permission, and the client classified only 403 and 409 as definite refusals.
- **Error class:** A recovery read refreshes data but retains obsolete authorization hints; definite refusals are treated as unknown write outcomes.
- **Guard:** `retention.integration.test.ts` checks Manage loss and the unchanged three-statement read budget. `retention.browser.test.ts` checks all five definite refusal statuses and a lost committed response, including a disabled selector after reloading lost Manage permission. `retention-api.test.ts` distinguishes definite refusals from lost or unexpected answers; `rules-api.test.ts` checks both conflict messages name the period and table.
