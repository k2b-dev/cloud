### Earlier Mail runs needed less access than the export of the same data

- **What happened:** The retired runs of a mailbox, with their rule source and run, event and step data, opened for any whole-mailbox reader through `GET /mailboxes/:mailboxId/retired-runs` and the Code page. The mailbox automation export, which carries the same source, needs whole-mailbox administrator access.
- **Root cause:** `readRetiredRuleRuns` and `readRetiredRunSteps` in `packages/mail/src/service/retired-rule-runs.ts` checked `requireMailboxPermission(…, "read")`, while `exportMailAutomation` checks `"admin"`. The two reads were written as history views, apart from their export twin.
- **Error class:** A read path that returns what an export returns, but checks a lower permission than that export.
- **Guard:** `rule-retirement.integration.test.ts` refuses a read-only member on the service and the HTTP route and lets a mailbox manager read. `rule-history.integration.test.ts` proves the Code page shows no runs without the permission. Convention: a read that returns export data uses the export's permission in the same service.
