### Earlier Mail runs were listed in a random order

- **What happened:** The earlier runs of a mailbox's retired rules, on the Code page and through `GET /mailboxes/:mailboxId/retired-runs`, stood in no time order: a run from the morning could follow one from the evening, and "More runs" continued in the same mixed order.
- **Root cause:** `readRetiredRuleRuns` in `packages/mail/src/service/retired-rule-runs.ts` ordered and paged by `run.id`. Run IDs are random UUIDs (`gen_random_uuid()`), so the order of the IDs says nothing about time.
- **Error class:** A list that orders or pages by a random identifier instead of by the time a person reads it by.
- **Guard:** `rule-retirement.integration.test.ts` lists two runs of different times newest first and pages on from the last run shown. `MailboxCodeV2.render.test.tsx` checks the order on the Code page. Convention: lists of events order by their time with the ID only as a tie-breaker (`created_at DESC, id DESC`).
