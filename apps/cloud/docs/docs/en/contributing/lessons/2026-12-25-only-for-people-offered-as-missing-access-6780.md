### Code offered access for something no grant can give

- **What happened:** A mailbox's Code that used a personal reminder was refused, and its Code page said "Access missing" and offered **Give access**. Saving access changed nothing.
- **Root cause:** Mail answered "this is only for people" with a 403, the same answer as a missing grant. Cloud reads a 403 or 404 from an operation as a missing right.
- **Error class:** A refusal that no grant can change uses the status of a missing grant.
- **Guard:** `apps/cloud/services/mail/src/service/people-only.integration.test.ts` calls each Mail operation made for people with a service account that has Edit on the mailbox and requires 400 `ONLY_FOR_PEOPLE`. The capability guide and the `cloud-dev` skill state the rule for other applications.
