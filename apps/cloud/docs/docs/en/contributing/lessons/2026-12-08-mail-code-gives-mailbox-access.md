### A mailbox's Code page could not give its Code account access

- **What happened:** When a run of a mailbox's Code was refused at a mailbox, the Rights tab of the Mail Code page showed "Access missing" with only a link to who manages the mailbox. Grids already offered "Give access" there; Mail did not, although its mailboxes have the same shared access dialog.
- **Root cause:** The shared Code page offers "Give access" only for the resource types the host app names in its `access` prop. The Mail page on UI v2 was ported without that prop, so the platform fell back to the link.
- **Error class:** A host of a shared page leaves out an optional contract prop, and the shared page silently shows its weaker fallback.
- **Guard:** `packages/mail/src/frontend/MailboxCodeV2.render.test.tsx` renders a run refused at the mailbox and needs "Give access" in the refused right's row. `packages/mail/src/frontend/_components/v2/mail-code-access.test.ts` keeps the proposed level equal to the manifest: View for every Query at a mailbox except the draft's send review, which checks Edit, and for reminders and comments; Edit for every other Action.
